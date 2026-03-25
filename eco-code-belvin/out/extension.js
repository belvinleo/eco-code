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
exports.activate = activate;
const vscode = __importStar(require("vscode"));
const SidebarProvider_1 = require("./SidebarProvider");
const CodeLensProvider_1 = require("./CodeLensProvider");
function activate(context) {
    const codeLensProvider = new CodeLensProvider_1.EcoCodeLensProvider();
    // Register the CodeLens Provider
    const docSelector = { language: 'python', scheme: 'file' };
    context.subscriptions.push(vscode.languages.registerCodeLensProvider(docSelector, codeLensProvider));
    const sidebarProvider = new SidebarProvider_1.SidebarProvider(context.extensionUri, codeLensProvider);
    context.subscriptions.push(vscode.window.registerWebviewViewProvider("eco-code.sidebarView", sidebarProvider));
    // Register the showSidebar command referenced by CodeLensProvider
    // This focuses the Eco-Code sidebar panel when the CodeLens badge is clicked
    context.subscriptions.push(vscode.commands.registerCommand('eco-code-belvin.showSidebar', () => {
        vscode.commands.executeCommand('eco-code.sidebarView.focus');
    }));
}
//# sourceMappingURL=extension.js.map