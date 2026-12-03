import * as vscode from 'vscode';
import { scanFile, scanWorkspace, ScanResult } from './discovery/envScanner';
import { ConnectionPicker, Selection } from './discovery/picker';
import { ErdPanel } from './panel/ErdPanel';

export function activate(ctx: vscode.ExtensionContext) {
  const picker = new ConnectionPicker(ctx);

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = 'dbErd.switchDatabase';
  ctx.subscriptions.push(status);

  const onChange = (s?: Selection) => {
    if (!s) {
      status.hide();
      return;
    }
    status.text = `$(type-hierarchy) ${s.target.database}`;
    status.tooltip = `DB ERD: ${s.target.user}@${s.target.host}:${s.target.port}/${s.target.database}\nFrom ${s.origin}\nClick to switch database`;
    status.show();
  };

  const open = async (scan: () => Promise<ScanResult>, title?: string) => {
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: 'DB ERD: scanning .env files' },
      scan,
    );
    const selection = await picker.pick(result, title);
    if (!selection) return;
    picker.remember(selection);
    ErdPanel.show(ctx, selection, () => void vscode.commands.executeCommand('dbErd.switchDatabase'), onChange);
  };

  ctx.subscriptions.push(
    vscode.commands.registerCommand('dbErd.visualise', () => open(scanWorkspace)),
    vscode.commands.registerCommand('dbErd.switchDatabase', () => open(scanWorkspace, 'DB ERD: Switch database')),
    vscode.commands.registerCommand('dbErd.visualiseFromEnv', (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target) return open(scanWorkspace);
      return open(() => scanFile(target), `DB ERD: Databases in ${vscode.workspace.asRelativePath(target)}`);
    }),
    vscode.commands.registerCommand('dbErd.refresh', () => ErdPanel.active?.refresh()),
    vscode.commands.registerCommand('dbErd.exportSvg', () => ErdPanel.active?.requestExport('svg')),
    vscode.commands.registerCommand('dbErd.exportPng', () => ErdPanel.active?.requestExport('png')),
    vscode.commands.registerCommand('dbErd.forgetManualConnections', async () => {
      await picker.forgetManual();
      void vscode.window.showInformationMessage('DB ERD: Manually entered connections and their passwords were removed.');
    }),
  );
}

export function deactivate() {}
