import * as vscode from 'vscode';

export class EcoCodeLensProvider implements vscode.CodeLensProvider {
    private codeLenses: vscode.CodeLens[] = [];
    private regex: RegExp;
    private _onDidChangeCodeLenses: vscode.EventEmitter<void> = new vscode.EventEmitter<void>();
    public readonly onDidChangeCodeLenses: vscode.Event<void> = this._onDidChangeCodeLenses.event;

    // Store latest metric per file/function (simplified mapping for now)
    private latestJoules: string | null = null;

    constructor() {
        this.regex = /def\s+[\w]+\s*\(/g; // Matches python function definitions

        // Listen for configuration or manual triggers to refresh lenses
        vscode.workspace.onDidChangeConfiguration((_) => {
            this._onDidChangeCodeLenses.fire();
        });
    }

    public updateMetrics(energyJ: number) {
        this.latestJoules = energyJ.toFixed(2);
        this._onDidChangeCodeLenses.fire(); // Refresh UI
    }

    public provideCodeLenses(document: vscode.TextDocument, token: vscode.CancellationToken): vscode.CodeLens[] | Thenable<vscode.CodeLens[]> {
        this.codeLenses = [];
        const text = document.getText();
        let matches;

        while ((matches = this.regex.exec(text)) !== null) {
            const line = document.positionAt(matches.index).line;
            const range = new vscode.Range(new vscode.Position(line, 0), new vscode.Position(line, matches[0].length));

            const command: vscode.Command = {
                title: this.latestJoules !== null ? `🌱 Last audit: ${this.latestJoules}J total · click to open panel` : `🌱 Eco-Code: Carbon Neutral`,
                tooltip: "Energy used by the last execution.",
                command: "eco-code-belvin.showSidebar", // Opens or focuses our sidebar
                arguments: [range]
            };

            this.codeLenses.push(new vscode.CodeLens(range, command));
        }

        return this.codeLenses;
    }
}
