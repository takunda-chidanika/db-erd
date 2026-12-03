import * as vscode from 'vscode';
import { engineLabel } from '../db/driver';
import type { ConnectionCandidate } from '../discovery/envParser';
import { scanWorkspace, ScanResult } from '../discovery/envScanner';
import type { ConnectionPicker, ManualConnection } from '../discovery/picker';

type Node =
  | { kind: 'group'; label: string; folder: string; candidates: ConnectionCandidate[] }
  | { kind: 'db'; candidate: ConnectionCandidate; folder: string }
  | { kind: 'manualGroup'; items: ManualConnection[] }
  | { kind: 'manual'; item: ManualConnection };

const REMOTE = (env: string) => env !== 'local' && env !== 'development';

/** Activity Bar "Databases" view: every database found in the workspace's .env files, grouped by folder. */
export class DatabaseTree implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  private scan: ScanResult = { candidates: [], filesScanned: 0 };
  private scanning: Promise<ScanResult> | undefined;
  private currentId: string | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly picker: ConnectionPicker) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/.env*');
    let timer: NodeJS.Timeout | undefined;
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void this.refresh(), 500);
    };
    watcher.onDidCreate(later);
    watcher.onDidChange(later);
    watcher.onDidDelete(later);
    this.disposables.push(
      watcher,
      vscode.workspace.onDidChangeWorkspaceFolders(later),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('dbErd') && later()),
      vscode.workspace.onDidGrantWorkspaceTrust(() => void this.refresh()),
    );
  }

  dispose() {
    this.disposables.forEach((d) => d.dispose());
    this.emitter.dispose();
  }

  /** Latest scan, scanning first if nothing has been scanned yet. */
  async candidates(): Promise<ScanResult> {
    if (this.scanning) return this.scanning;
    if (!this.scan.filesScanned && !this.scan.candidates.length) return this.refresh();
    return this.scan;
  }

  async refresh(): Promise<ScanResult> {
    if (!this.scanning) {
      this.scanning = scanWorkspace()
        .then((r) => (this.scan = r))
        .finally(() => {
          this.scanning = undefined;
          void vscode.commands.executeCommand('setContext', 'dbErd.scanned', true);
          this.emitter.fire(undefined);
        });
    }
    return this.scanning;
  }

  find(id: string): ConnectionCandidate | undefined {
    return this.scan.candidates.find((c) => c.id === id);
  }

  /** Marks the database shown in the diagram panel. */
  setCurrent(id: string | undefined) {
    this.currentId = id;
    this.emitter.fire(undefined);
  }

  getTreeItem(n: Node): vscode.TreeItem {
    switch (n.kind) {
      case 'group': {
        const item = new vscode.TreeItem(n.label, this.groups().length <= 5 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        item.iconPath = new vscode.ThemeIcon('folder');
        item.description = `${n.candidates.length} database${n.candidates.length === 1 ? '' : 's'}`;
        item.tooltip = n.folder || 'Workspace root';
        item.id = `group:${n.folder}`;
        return item;
      }
      case 'db':
        return this.dbItem(n.candidate, n.folder);
      case 'manualGroup': {
        const item = new vscode.TreeItem('Saved connections', vscode.TreeItemCollapsibleState.Expanded);
        item.iconPath = new vscode.ThemeIcon('key');
        item.id = 'group:manual';
        return item;
      }
      case 'manual': {
        const m = n.item;
        const item = new vscode.TreeItem(m.database || `${m.host} (all databases)`, vscode.TreeItemCollapsibleState.None);
        item.description = `${m.user}@${m.host}:${m.port}`;
        item.iconPath = new vscode.ThemeIcon(this.currentId === m.id ? 'eye' : 'database');
        item.tooltip = 'Entered manually - the password is kept in VS Code secret storage.\nClick to open the diagram.';
        item.contextValue = 'manual';
        item.id = m.id;
        item.command = { command: 'dbErd.openManual', title: 'Open Diagram', arguments: [m] };
        return item;
      }
    }
  }

  private dbItem(c: ConnectionCandidate, folder: string): vscode.TreeItem {
    const item = new vscode.TreeItem(c.database, vscode.TreeItemCollapsibleState.None);
    const open = this.currentId === c.id;
    const where = `${c.user}@${c.host}${c.port === 3306 ? '' : ':' + c.port}`;
    item.description = `${open ? 'open - ' : ''}${c.environment === 'local' ? '' : c.environment + ' - '}${where}`;
    item.iconPath = new vscode.ThemeIcon(
      !c.supported ? 'circle-slash' : open ? 'eye' : REMOTE(c.environment) ? 'cloud' : 'database',
      !c.supported ? new vscode.ThemeColor('disabledForeground') : undefined,
    );
    const md = new vscode.MarkdownString(undefined, true);
    md.appendMarkdown(`**${c.database}**  \n`);
    md.appendMarkdown(`${engineLabel(c.engine)} - \`${c.user}@${c.host}:${c.port}\`  \n`);
    md.appendMarkdown(`Environment: ${c.environment}${REMOTE(c.environment) ? ' (may be a remote server)' : ''}  \n\n`);
    md.appendMarkdown(`Found in:  \n${c.sources.map((s) => `- \`${s.file}\` (${s.keys})`).join('\n')}\n\n`);
    if (c.defaultedCredentials) md.appendMarkdown('No user in the file - trying `root` with an empty password.  \n');
    md.appendMarkdown(c.supported ? '_Click to open the diagram._' : `_${engineLabel(c.engine)} is not supported yet._`);
    item.tooltip = md;
    item.contextValue = c.supported ? 'database' : 'unsupported';
    item.id = `db:${folder}:${c.id}`;
    // Only the id crosses to the UI process; the password stays in the extension host.
    if (c.supported) item.command = { command: 'dbErd.openDatabase', title: 'Open Diagram', arguments: [c.id] };
    return item;
  }

  /** Every folder whose .env files mention this database (a shared DB shows under each app). */
  private foldersOf(c: ConnectionCandidate): string[] {
    return [...new Set(c.sources.map((s) => {
      const i = s.file.lastIndexOf('/');
      return i === -1 ? '' : s.file.slice(0, i);
    }))];
  }

  private groups(): Extract<Node, { kind: 'group' }>[] {
    const by = new Map<string, ConnectionCandidate[]>();
    for (const c of this.scan.candidates) {
      for (const f of this.foldersOf(c)) by.set(f, [...(by.get(f) ?? []), c]);
    }
    const root = vscode.workspace.workspaceFolders?.[0]?.name ?? 'Workspace';
    return [...by.entries()]
      .sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)))
      .map(([folder, candidates]) => ({ kind: 'group' as const, folder, label: folder || root, candidates }));
  }

  async getChildren(n?: Node): Promise<Node[]> {
    if (!n) {
      if (!vscode.workspace.workspaceFolders?.length) return [];
      await this.candidates();
      const manual = this.picker.manualConnections();
      if (!this.scan.candidates.length && !manual.length) return []; // shows the welcome view
      const groups = this.groups();
      // A single folder: no need for a grouping level.
      const top: Node[] = groups.length === 1 ? groups[0].candidates.map((candidate) => ({ kind: 'db' as const, candidate, folder: groups[0].folder })) : groups;
      if (manual.length) top.push({ kind: 'manualGroup', items: manual });
      return top;
    }
    if (n.kind === 'group') return n.candidates.map((candidate) => ({ kind: 'db' as const, candidate, folder: n.folder }));
    if (n.kind === 'manualGroup') return n.items.map((item) => ({ kind: 'manual' as const, item }));
    return [];
  }
}
