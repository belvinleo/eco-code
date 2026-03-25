"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.SidebarProvider = void 0;
const vscode = __importStar(require("vscode"));
class SidebarProvider {
    _extensionUri;
    _codeLensProvider;
    _view;
    _auditInProgress = false;
    _lastPointSent = 0;
    _predictDebounce;
    constructor(_extensionUri, _codeLensProvider) {
        this._extensionUri = _extensionUri;
        this._codeLensProvider = _codeLensProvider;
    }
    // ── Throttle onPoint messages to max 1 per 100ms ──────────────────────
    _throttledPostPoint(point) {
        const now = Date.now();
        if (now - this._lastPointSent >= 100) {
            this._view?.webview.postMessage({ type: "onPoint", payload: point });
            this._lastPointSent = now;
        }
    }
    // ── Core audit stream reader ───────────────────────────────────────────
    async resolveAudit(code, filename, config) {
        const controller = new AbortController();
        const hardTimeout = setTimeout(() => controller.abort(), 60000);
        // Wrap every reader.read() in a 500ms race so the event loop is never
        // held by a stalled read — on timeout we yield and retry.
        const readWithTimeout = (r) => Promise.race([
            r.read(),
            new Promise((_, reject) => setTimeout(() => reject(new Error("read timeout")), 500)),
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
            if (!response.ok) {
                throw new Error(`Backend error: ${response.status}`);
            }
            if (!response.body) {
                throw new Error("No response body");
            }
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            let resultReceived = false;
            try {
                while (true) {
                    let chunk;
                    try {
                        chunk = await readWithTimeout(reader);
                    }
                    catch {
                        // Timed out waiting for next chunk — yield to event loop and retry.
                        await new Promise(resolve => setImmediate(resolve));
                        continue;
                    }
                    const { done, value } = chunk;
                    if (done) {
                        break;
                    }
                    // Yield to the VS Code event loop before CPU-bound parsing.
                    await new Promise(resolve => setImmediate(resolve));
                    buffer += decoder.decode(value, { stream: true });
                    // Split on SSE double-newline boundary; keep incomplete tail.
                    const events = buffer.split("\n\n");
                    buffer = events.pop() ?? "";
                    for (const event of events) {
                        if (!event.trim()) {
                            continue;
                        }
                        const dataLine = event.split("\n").find(l => l.startsWith("data: "));
                        if (!dataLine) {
                            continue;
                        }
                        let parsed;
                        try {
                            parsed = JSON.parse(dataLine.slice(6));
                        }
                        catch {
                            continue; // malformed JSON — skip silently
                        }
                        if (parsed.type === "point") {
                            this._throttledPostPoint(parsed);
                        }
                        else if (parsed.type === "result") {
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
                    if (resultReceived) {
                        break;
                    }
                }
            }
            finally {
                reader.releaseLock();
            }
            if (!resultReceived) {
                this._view?.webview.postMessage({
                    type: "onError",
                    payload: "Audit completed but no result was received.",
                });
            }
        }
        catch (err) {
            const e = err;
            const msg = e.name === "AbortError"
                ? "Audit timed out after 60 seconds."
                : `Audit failed: ${e.message}`;
            vscode.window.showErrorMessage(msg);
            this._view?.webview.postMessage({ type: "onError", payload: msg });
        }
        finally {
            clearTimeout(hardTimeout);
        }
    }
    // ── Webview lifecycle ──────────────────────────────────────────────────
    resolveWebviewView(webviewView) {
        this._view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._extensionUri],
        };
        webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);
        // Debounce + guard predict triggers so rapid tab switches don't stack up.
        const sendCodeChange = (code) => {
            if (this._auditInProgress) {
                return;
            }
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
                }
                finally {
                    this._auditInProgress = false;
                }
            }
        });
    }
    _getHtmlForWebview(webview) {
        const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, "webview-dist", "assets", "index.js"));
        const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, "webview-dist", "assets", "index.css"));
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
exports.SidebarProvider = SidebarProvider;
function getNonce() {
    let text = "";
    const possible = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}
//# sourceMappingURL=SidebarProvider.js.map