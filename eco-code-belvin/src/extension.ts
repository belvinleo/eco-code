import * as vscode from 'vscode';
import { SidebarProvider } from './SidebarProvider';
import { EcoCodeLensProvider } from './CodeLensProvider';

export function activate(context: vscode.ExtensionContext) {
    const codeLensProvider = new EcoCodeLensProvider();

    // Register the CodeLens Provider
    const docSelector: vscode.DocumentSelector = { language: 'python', scheme: 'file' };
    context.subscriptions.push(vscode.languages.registerCodeLensProvider(docSelector, codeLensProvider));

    const sidebarProvider = new SidebarProvider(context.extensionUri, codeLensProvider);
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider("eco-code.sidebarView", sidebarProvider)
    );

    // Register the showSidebar command referenced by CodeLensProvider
    // This focuses the Eco-Code sidebar panel when the CodeLens badge is clicked
    context.subscriptions.push(
        vscode.commands.registerCommand('eco-code-belvin.showSidebar', () => {
            vscode.commands.executeCommand('eco-code.sidebarView.focus');
        })
    );
}