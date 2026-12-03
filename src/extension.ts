import * as vscode from 'vscode';
import type { ConnectionCandidate } from './discovery/envParser';
import { scanFile, ScanResult } from './discovery/envScanner';
import { ConnectionPicker, fromCandidate, ManualConnection, Selection } from './discovery/picker';
import { ErdPanel } from './panel/ErdPanel';
import { DatabaseTree } from './views/DatabaseTree';

export function activate(ctx: vscode.ExtensionContext) {
  const picker = new ConnectionPicker(ctx);
  const tree = new DatabaseTree(picker);
  ctx.subscriptions.push(tree, vscode.window.createTreeView('dbErd.databases', { treeDataProvider: tree, showCollapseAll: true }));

  // Always-visible entry point; shows the open database once a diagram is up.
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  ctx.subscriptions.push(status);
  const showIdle = () => {
    status.text = '$(type-hierarchy) DB ERD';
    status.tooltip = 'DB ERD: visualise a database from this workspace';
    status.command = 'dbErd.visualise';
    if (vscode.workspace.workspaceFolders?.length) status.show();
    else status.hide();
  };
  showIdle();

  const onChange = (s?: Selection) => {
    tree.setCurrent(s?.id);
    if (!s) {
      showIdle();
      return;
    }
    status.text = `$(type-hierarchy) ${s.target.database}`;
    status.tooltip = `DB ERD: ${s.target.user}@${s.target.host}:${s.target.port}/${s.target.database}\nFrom ${s.origin}\nClick to switch database`;
    status.command = 'dbErd.switchDatabase';
    status.show();
  };

  const show = (selection: Selection | undefined) => {
    if (!selection) return;
    picker.remember(selection);
    ErdPanel.show(ctx, selection, () => void vscode.commands.executeCommand('dbErd.switchDatabase'), onChange);
  };

  const pickFrom = async (scan: () => Promise<ScanResult>, title?: string) => {
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'DB ERD: scanning .env files' }, scan);
    show(await picker.pick(result, title));
  };

  ctx.subscriptions.push(
    vscode.commands.registerCommand('dbErd.visualise', () => pickFrom(() => tree.candidates())),
    vscode.commands.registerCommand('dbErd.switchDatabase', () => pickFrom(() => tree.candidates(), 'DB ERD: Switch database')),
    vscode.commands.registerCommand('dbErd.visualiseFromEnv', (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target) return pickFrom(() => tree.candidates());
      return pickFrom(() => scanFile(target), `DB ERD: Databases in ${vscode.workspace.asRelativePath(target)}`);
    }),
    // Called with the candidate from a row click, or with the tree node from the inline button.
    vscode.commands.registerCommand('dbErd.openDatabase', (arg: ConnectionCandidate | { candidate: ConnectionCandidate }) =>
      show(fromCandidate('candidate' in arg ? arg.candidate : arg)),
    ),
    vscode.commands.registerCommand('dbErd.openManual', async (m: ManualConnection) => show(await picker.resolveManual(m))),
    vscode.commands.registerCommand('dbErd.removeManual', async (node?: { item?: ManualConnection }) => {
      if (!node?.item) return;
      await picker.removeManual(node.item.id);
      void tree.refresh();
    }),
    vscode.commands.registerCommand('dbErd.refreshDatabases', () =>
      vscode.window.withProgress({ location: { viewId: 'dbErd.databases' } }, () => tree.refresh()),
    ),
    vscode.commands.registerCommand('dbErd.browseServer', async () => show(await picker.browseServers((await tree.candidates()).candidates))),
    vscode.commands.registerCommand('dbErd.enterManually', async () => {
      const sel = await picker.manualEntry();
      void tree.refresh();
      show(sel);
    }),
    vscode.commands.registerCommand('dbErd.refresh', () => ErdPanel.active?.refresh()),
    vscode.commands.registerCommand('dbErd.exportSvg', () => ErdPanel.active?.requestExport('svg')),
    vscode.commands.registerCommand('dbErd.exportPng', () => ErdPanel.active?.requestExport('png')),
    vscode.commands.registerCommand('dbErd.forgetManualConnections', async () => {
      await picker.forgetManual();
      void tree.refresh();
      void vscode.window.showInformationMessage('DB ERD: Manually entered connections and their passwords were removed.');
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => !ErdPanel.active && showIdle()),
  );
}

export function deactivate() {}
