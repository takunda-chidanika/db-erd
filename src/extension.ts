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

  const approved = new Set<string>();
  const show = async (selection: Selection | undefined) => {
    if (!selection) return;
    if (!(await confirmConnection(selection, approved))) return;
    picker.remember(selection);
    ErdPanel.show(ctx, selection, () => void vscode.commands.executeCommand('dbErd.switchDatabase'), onChange);
  };

  const pickFrom = async (scan: () => Promise<ScanResult>, title?: string) => {
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'DB ERD: scanning .env files' }, scan);
    await show(await picker.pick(result, title));
  };

  ctx.subscriptions.push(
    vscode.commands.registerCommand('dbErd.visualise', () => pickFrom(() => tree.candidates())),
    vscode.commands.registerCommand('dbErd.switchDatabase', () => pickFrom(() => tree.candidates(), 'DB ERD: Switch database')),
    vscode.commands.registerCommand('dbErd.visualiseFromEnv', (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target) return pickFrom(() => tree.candidates());
      return pickFrom(() => scanFile(target), `DB ERD: Databases in ${vscode.workspace.asRelativePath(target)}`);
    }),
    // Called with the candidate id from a row click, or with the tree node from the inline button.
    vscode.commands.registerCommand('dbErd.openDatabase', async (arg: string | { candidate?: ConnectionCandidate }) => {
      const id = typeof arg === 'string' ? arg : arg?.candidate?.id;
      const c = id ? tree.find(id) : undefined;
      if (!c) {
        void vscode.window.showWarningMessage('DB ERD: That database is no longer in the .env files - rescanning.');
        void tree.refresh();
        return;
      }
      await show(fromCandidate(c));
    }),
    vscode.commands.registerCommand('dbErd.openManual', async (m: ManualConnection) => {
      const saved = picker.manualConnections().find((x) => x.id === m?.id);
      if (saved) await show(await picker.resolveManual(saved));
    }),
    vscode.commands.registerCommand('dbErd.removeManual', async (node?: { item?: ManualConnection }) => {
      if (!node?.item) return;
      await picker.removeManual(node.item.id);
      void tree.refresh();
    }),
    vscode.commands.registerCommand('dbErd.refreshDatabases', () =>
      vscode.window.withProgress({ location: { viewId: 'dbErd.databases' } }, () => tree.refresh()),
    ),
    vscode.commands.registerCommand('dbErd.browseServer', async () => {
      const scan = await tree.candidates();
      if (scan.restricted) {
        void vscode.window.showInformationMessage('DB ERD: Trust this workspace to use the server credentials in its .env files.', 'Manage Workspace Trust')
          .then((c) => c && vscode.commands.executeCommand('workbench.trust.manage'));
        return;
      }
      await show(await picker.browseServers(scan.candidates));
    }),
    vscode.commands.registerCommand('dbErd.enterManually', async () => {
      const sel = await picker.manualEntry();
      void tree.refresh();
      await show(sel);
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

function isLocalHost(host: string): boolean {
  return ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(host.toLowerCase()) || host.toLowerCase().endsWith('.localhost');
}

/**
 * Credentials from a staging/production .env, or for a server that is not this machine, are only
 * used after the user says so (once per database per session). Manual connections were typed by
 * the user, so they need no extra prompt.
 */
async function confirmConnection(sel: Selection, approved: Set<string>): Promise<boolean> {
  if (!vscode.workspace.getConfiguration('dbErd').get<boolean>('confirmNonLocal', true)) return true;
  if (sel.environment === 'manual' || approved.has(sel.id)) return true;
  const local = isLocalHost(sel.target.host);
  const devEnv = sel.environment === 'local' || sel.environment === 'development';
  if (local && devEnv) return true;
  const { user, host, port, database } = sel.target;
  const why = [!local ? `the server ${host}:${port} is not this machine` : '', !devEnv ? `the credentials come from a ${sel.environment} .env file` : '']
    .filter(Boolean)
    .join(' and ');
  const choice = await vscode.window.showWarningMessage(
    `Connect to ${database} as ${user}@${host}:${port}?`,
    {
      modal: true,
      detail: `DB ERD asks because ${why}.\n\nFrom: ${sel.origin}\n\nIt only reads the table structure (information_schema) over a read-only session - never row data, never writes.`,
    },
    'Connect (read-only)',
  );
  if (choice !== 'Connect (read-only)') return false;
  approved.add(sel.id);
  return true;
}
