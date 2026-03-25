import * as vscode from "vscode";
import { EcoCodeLensProvider } from "./CodeLensProvider";

interface AuditConfig {
    vCpu: number;
    memory: number;
    gridIntensity: number;
}

export class SidebarProvider implements vscode.WebviewViewProvider {
    private _view: vscode.WebviewView | undefined;
    private _auditInProgress = false;
    private _lastPointSent = 0;
    private _predictDebounce: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly _extensionUri: vscode.Uri,
        private readonly _codeLensProvider: EcoCodeLensProvider
    ) {}

    // ── Throttle onPoint messages to max 1 per 100ms ──────────────────────
    private _throttledPostPoint(point: unknown) {
        const now = Date.now();
        if (now - this._lastPointSent >= 100) {
            this._view?.webview.postMessage({ type: "onPoint", payload: point });
            this._lastPointSent = now;
        }
    }

    // ── Core audit stream reader ───────────────────────────────────────────
    private async resolveAudit(code: string, filename: string, config: AuditConfig) {
        const controller = new AbortController();
        const hardTimeout = setTimeout(() => controller.abort(), 60000);

        // Wrap every reader.read() in a 500ms race so the event loop is never
        // held by a stalled read — on timeout we yield and retry.
        const readWithTimeout = (
            r: ReadableStreamDefaultReader<Uint8Array>
        ): Promise<ReadableStreamReadResult<Uint8Array>> =>
            Promise.race([
                r.read(),
                new Promise<never>((_, reject) =>
                    setTimeout(() => reject(new Error("read timeout")), 500)
                ),
            ]);

        try {
            const response = await fetch("http://localhost:8000/audit", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Connection": "keep-alive",
                },
                body: JSON.stringify({
                    code,
                    filename,
                    vCpu: config.vCpu,
                    memory: config.memory,
                    gridIntensity: config.gridIntensity,
                    use_live_grid: true,
                }),
                signal: controller.signal,
            });

            if (!response.ok) { throw new Error(`Backend error: ${response.status}`); }
            if (!response.body) { throw new Error("No response body"); }

            const reader = (response.body as ReadableStream<Uint8Array>).getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            let resultReceived = false;

            try {
                while (true) {
                    let chunk: ReadableStreamReadResult<Uint8Array>;
                    try {
                        chunk = await readWithTimeout(reader);
                    } catch {
                        // Timed out waiting for next chunk — yield to event loop and retry.
                        await new Promise<void>(resolve => setImmediate(resolve));
                        continue;
                    }

                    const { done, value } = chunk;
                    if (done) { break; }

                    // Yield to the VS Code event loop before CPU-bound parsing.
                    await new Promise<void>(resolve => setImmediate(resolve));

                    buffer += decoder.decode(value, { stream: true });

                    // Split on SSE double-newline boundary; keep incomplete tail.
                    const events = buffer.split("\n\n");
                    buffer = events.pop() ?? "";

                    for (const event of events) {
                        if (!event.trim()) { continue; }
                        const dataLine = event.split("\n").find(l => l.startsWith("data: "));
                        if (!dataLine) { continue; }

                        let parsed: Record<string, unknown>;
                        try {
                            parsed = JSON.parse(dataLine.slice(6));
                        } catch {
                            continue; // malformed JSON — skip silently
                        }

                        if (parsed.type === "point") {
                            this._throttledPostPoint(parsed);
                        } else if (parsed.type === "result") {
                            resultReceived = true;
                            this._view?.webview.postMessage({
                                type: "onReport",
                                payload: { ...parsed, filename },
                            });
                            if (typeof parsed.energy_j === "number") {
                                this._codeLensProvider.updateMetrics(parsed.energy_j);
                            }
                            reader.cancel();
                            break;
                        }
                    }

                    if (resultReceived) { break; }
                }
            } finally {
                reader.releaseLock();
            }

            if (!resultReceived) {
                this._view?.webview.postMessage({
                    type: "onError",
                    payload: "Audit completed but no result was received.",
                });
            }

        } catch (err: unknown) {
            const e = err as Error;
            const msg = e.name === "AbortError"
                ? "Audit timed out after 60 seconds."
                : `Audit failed: ${e.message}`;
            vscode.window.showErrorMessage(msg);
            this._view?.webview.postMessage({ type: "onError", payload: msg });
        } finally {
            clearTimeout(hardTimeout);
        }
    }

    // ── Webview lifecycle ──────────────────────────────────────────────────
    public resolveWebviewView(webviewView: vscode.WebviewView) {
        this._view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._extensionUri],
        };
        webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

        // Debounce + guard predict triggers so rapid tab switches don't stack up.
        const sendCodeChange = (code: string) => {
            if (this._auditInProgress) { return; }
            clearTimeout(this._predictDebounce);
            this._predictDebounce = setTimeout(() => {
                this._view?.webview.postMessage({ type: "onCodeChange", value: { code } });
            }, 800);
        };

        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (editor && editor.document.languageId === "python") {
                sendCodeChange(editor.document.getText());
            }
        });

        vscode.workspace.onDidSaveTextDocument(document => {
            if (document.languageId === "python") {
                sendCodeChange(document.getText());
            }
        });

        webviewView.webview.onDidReceiveMessage(async (data) => {
            if (data.type === "requestCode") {
                const editor = vscode.window.activeTextEditor;
                if (editor && editor.document.languageId === "python") {
                    this._view?.webview.postMessage({
                        type: "onCodeChange",
                        value: { code: editor.document.getText() },
                    });
                }
                return;
            }

            if (data.type === "onAudit") {
                if (this._auditInProgress) {
                    vscode.window.showWarningMessage("An audit is already in progress.");
                    return;
                }

                const editor = vscode.window.activeTextEditor;
                if (!editor) {
                    vscode.window.showErrorMessage("No active editor found to audit.");
                    return;
                }

                const code = editor.document.getText();
                const filename = editor.document.uri.fsPath.split("/").pop() ?? "unknown.py";

                this._auditInProgress = true;
                this._view?.webview.postMessage({ type: "onLoading" });

                try {
                    await this.resolveAudit(code, filename, {
                        vCpu: data.vCpu || 0.1,
                        memory: data.memory || 256,
                        gridIntensity: data.gridIntensity || 0,
                    });
                } finally {
                    this._auditInProgress = false;
                }
            }
        });
    }

    private _getHtmlForWebview(webview: vscode.Webview) {
        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, "webview-dist", "assets", "index.js")
        );
        const styleUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, "webview-dist", "assets", "index.css")
        );
        const nonce = getNonce();

        return `<!DOCTYPE html>
            <html lang="en">
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline' https:; script-src 'nonce-${nonce}' 'unsafe-eval'; img-src ${webview.cspSource} https: data:; font-src https:; connect-src ${webview.cspSource} https: http://localhost:8000;">
                <link href="${styleUri}" rel="stylesheet">
                <link href="https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.36/dist/codicon.css" rel="stylesheet" />
                <script nonce="${nonce}">
                    const vscode = acquireVsCodeApi();
                    window.vscode = vscode;
                </script>
            </head>
            <body>
                <div id="root"></div>
                <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
            </body>
            </html>`;
    }
}

function getNonce() {
    let text = "";
    const possible = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}
