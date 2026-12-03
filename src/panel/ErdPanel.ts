import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import type { HostMessage, ViewSettings, WebviewMessage } from '../../shared/schema';
import { driverFor } from '../db/driver';
import { friendlyError } from '../db/mysqlDriver';
import type { Selection } from '../discovery/picker';
import { inferRelations } from '../model/inferRelations';

/** One diagram panel; switching databases reuses it. */
export class ErdPanel {
  private static current: ErdPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private ready = false;
  private queued: HostMessage[] = [];
  private loadSeq = 0;

  static get active(): ErdPanel | undefined {
    return ErdPanel.current;
  }

  static show(ctx: vscode.ExtensionContext, selection: Selection, onSwitch: () => void, onChange: (s?: Selection) => void): ErdPanel {
    if (ErdPanel.current) {
      ErdPanel.current.panel.reveal();
    } else {
      ErdPanel.current = new ErdPanel(ctx, onSwitch, onChange);
    }
    void ErdPanel.current.load(selection);
    return ErdPanel.current;
  }

  private selection: Selection | undefined;

  private constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly onSwitch: () => void,
    private readonly onChange: (s?: Selection) => void,
  ) {
    const dist = vscode.Uri.joinPath(ctx.extensionUri, 'dist');
    const media = vscode.Uri.joinPath(ctx.extensionUri, 'media');
    this.panel = vscode.window.createWebviewPanel('dbErd', 'DB ERD', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [dist, media],
    });
    this.panel.iconPath = vscode.Uri.joinPath(media, 'icon.svg');
    this.panel.webview.html = this.html(dist, media);
    this.panel.webview.onDidReceiveMessage((m: unknown) => this.onMessage(m), undefined, ctx.subscriptions);
    this.panel.onDidDispose(() => {
      ErdPanel.current = undefined;
      void vscode.commands.executeCommand('setContext', 'dbErd.panelOpen', false);
      this.onChange(undefined);
    });
    void vscode.commands.executeCommand('setContext', 'dbErd.panelOpen', true);
  }

  private post(m: HostMessage) {
    if (this.ready) void this.panel.webview.postMessage(m);
    else this.queued.push(m);
  }

  requestExport(format: 'svg' | 'png') {
    this.panel.reveal();
    this.post({ type: 'export', format });
  }

  async refresh() {
    if (this.selection) await this.load(this.selection);
  }

  async load(selection: Selection) {
    this.selection = selection;
    this.onChange(selection);
    const seq = ++this.loadSeq;
    const { target } = selection;
    this.panel.title = `ERD: ${target.database}`;
    this.post({ type: 'loading', label: `Reading ${target.database} on ${target.host}:${target.port}...` });

    const cfg = vscode.workspace.getConfiguration('dbErd');
    const driver = driverFor(target.engine, cfg.get<number>('connectTimeoutMs', 5000));
    if (!driver) {
      this.post({ type: 'error', message: `The ${target.engine} engine is not supported yet.` });
      return;
    }
    try {
      const schema = await driver.introspect(target);
      if (seq !== this.loadSeq) return;
      schema.relations.push(...inferRelations(schema.tables, schema.relations));
      const settings: ViewSettings = {
        inferRelations: cfg.get<boolean>('inferRelations', true),
        includeViews: cfg.get<boolean>('includeViews', false),
        largeSchemaThreshold: cfg.get<number>('largeSchemaThreshold', 150),
      };
      this.post({ type: 'schema', schema, settings });
    } catch (err) {
      if (seq !== this.loadSeq) return;
      const message = friendlyError(err, target);
      this.post({ type: 'error', message });
      const choice = await vscode.window.showErrorMessage(`DB ERD: ${message}`, 'Retry', 'Pick another');
      if (choice === 'Retry') void this.load(selection);
      if (choice === 'Pick another') this.onSwitch();
    }
  }

  private async onMessage(raw: unknown) {
    const m = validMessage(raw);
    if (!m) return;
    switch (m.type) {
      case 'ready':
        this.ready = true;
        for (const q of this.queued.splice(0)) void this.panel.webview.postMessage(q);
        break;
      case 'refresh':
        await this.refresh();
        break;
      case 'switch':
        this.onSwitch();
        break;
      case 'notify': {
        const fn =
          m.level === 'error' ? vscode.window.showErrorMessage : m.level === 'warn' ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
        void fn(`DB ERD: ${m.message}`);
        break;
      }
      case 'saveFile':
        await this.save(m.format, m.data);
        break;
    }
  }

  private async save(format: 'svg' | 'png', data: string) {
    const name = `${this.selection?.target.database ?? 'database'}-erd.${format}`;
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const uri = await vscode.window.showSaveDialog({
      defaultUri: folder ? vscode.Uri.joinPath(folder, name) : undefined,
      filters: format === 'svg' ? { 'SVG image': ['svg'] } : { 'PNG image': ['png'] },
      title: `Export ER diagram as ${format.toUpperCase()}`,
    });
    if (!uri) return;
    const bytes = format === 'svg' ? Buffer.from(data, 'utf8') : Buffer.from(data.slice(PNG_PREFIX.length), 'base64');
    await vscode.workspace.fs.writeFile(uri, bytes);
    const open = await vscode.window.showInformationMessage(`DB ERD: Saved ${vscode.workspace.asRelativePath(uri)}`, 'Open');
    if (open) void vscode.commands.executeCommand('vscode.open', uri);
  }

  private html(dist: vscode.Uri, media: vscode.Uri): string {
    const w = this.panel.webview;
    const nonce = randomBytes(24).toString('base64url');
    const script = w.asWebviewUri(vscode.Uri.joinPath(dist, 'webview.js'));
    const css = w.asWebviewUri(vscode.Uri.joinPath(media, 'webview.css'));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${w.cspSource} data: blob:; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
<title>DB ERD</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}

const MAX_EXPORT_CHARS = 200 * 1024 * 1024;
const MAX_NOTIFY_CHARS = 500;
const PNG_PREFIX = 'data:image/png;base64,';

/** The webview is treated as untrusted input: only well-formed, size-limited messages get through. */
function validMessage(raw: unknown): WebviewMessage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Record<string, unknown>;
  switch (m.type) {
    case 'ready':
    case 'refresh':
    case 'switch':
      return { type: m.type };
    case 'notify':
      if (typeof m.message !== 'string' || !['info', 'warn', 'error'].includes(m.level as string)) return undefined;
      return { type: 'notify', level: m.level as 'info' | 'warn' | 'error', message: m.message.slice(0, MAX_NOTIFY_CHARS) };
    case 'saveFile': {
      if (typeof m.data !== 'string' || m.data.length > MAX_EXPORT_CHARS) return undefined;
      if (m.format === 'svg' && m.data.startsWith('<?xml')) return { type: 'saveFile', format: 'svg', data: m.data };
      if (m.format === 'png' && m.data.startsWith(PNG_PREFIX) && /^[A-Za-z0-9+/=]*$/.test(m.data.slice(PNG_PREFIX.length, PNG_PREFIX.length + 64))) {
        return { type: 'saveFile', format: 'png', data: m.data };
      }
      return undefined;
    }
    default:
      return undefined;
  }
}
