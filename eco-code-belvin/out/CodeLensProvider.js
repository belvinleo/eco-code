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
exports.EcoCodeLensProvider = void 0;
const vscode = __importStar(require("vscode"));
class EcoCodeLensProvider {
    codeLenses = [];
    regex;
    _onDidChangeCodeLenses = new vscode.EventEmitter();
    onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;
    // Store latest metric per file/function (simplified mapping for now)
    latestJoules = null;
    constructor() {
        this.regex = /def\s+[\w]+\s*\(/g; // Matches python function definitions
        // Listen for configuration or manual triggers to refresh lenses
        vscode.workspace.onDidChangeConfiguration((_) => {
            this._onDidChangeCodeLenses.fire();
        });
    }
    updateMetrics(energyJ) {
        this.latestJoules = energyJ.toFixed(2);
        this._onDidChangeCodeLenses.fire(); // Refresh UI
    }
    provideCodeLenses(document, token) {
        this.codeLenses = [];
        const text = document.getText();
        let matches;
        while ((matches = this.regex.exec(text)) !== null) {
            const line = document.positionAt(matches.index).line;
            const range = new vscode.Range(new vscode.Position(line, 0), new vscode.Position(line, matches[0].length));
            const command = {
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
exports.EcoCodeLensProvider = EcoCodeLensProvider;
//# sourceMappingURL=CodeLensProvider.js.map