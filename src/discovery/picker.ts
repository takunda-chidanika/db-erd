import * as vscode from 'vscode';
import { ConnectionTarget, driverFor, engineLabel } from '../db/driver';
import { friendlyError } from '../db/mysqlDriver';
import { candidateId, ConnectionCandidate } from './envParser';
import { ScanResult } from './envScanner';

/** What the panel needs to (re)load: the target plus a human label. */
export interface Selection {
  id: string;
  target: ConnectionTarget;
  label: string;
  /** Where the credentials came from, for the panel header. */
  origin: string;
  /** .env environment ('local', 'staging', ...) or 'manual' when the user typed the connection. */
  environment: string;
}

export interface ManualConnection {
  id: string;
  host: string;
  port: number;
  user: string;
  database: string;
}

const LAST_KEY = 'dbErd.lastSelection';
const MANUAL_KEY = 'dbErd.manualConnections';
const secretKey = (id: string) => `dbErd.password.${id}`;

type Item = vscode.QuickPickItem & { run?: () => Promise<Selection | undefined> };

function timeoutMs(): number {
  return vscode.workspace.getConfiguration('dbErd').get<number>('connectTimeoutMs', 5000);
}

export function fromCandidate(c: ConnectionCandidate): Selection {
  return {
    id: c.id,
    target: { engine: c.engine, host: c.host, port: c.port, user: c.user, password: c.password, database: c.database },
    label: c.database,
    origin: c.sources.map((s) => `${s.file} (${s.keys})`).join(', '),
    environment: c.environment,
  };
}

function candidateItem(c: ConnectionCandidate, recent = false): Item {
  const remote = c.environment !== 'local' && c.environment !== 'development';
  const icon = !c.supported ? '$(circle-slash)' : recent ? '$(history)' : remote ? '$(cloud)' : '$(database)';
  const files = c.sources.map((s) => `${s.file} · ${s.keys}`).join('   ');
  const notes: string[] = [];
  if (!c.supported) notes.push(`${engineLabel(c.engine)} is not supported yet`);
  if (c.defaultedCredentials) notes.push('no user in file - trying root with empty password');
  return {
    label: `${icon} ${c.database}`,
    description: `${c.user}@${c.host}:${c.port}${c.environment !== 'local' ? `  [${c.environment}]` : ''}`,
    detail: notes.length ? `${files}   -   ${notes.join('; ')}` : files,
    run: async () => {
      if (!c.supported) {
        void vscode.window.showWarningMessage(`DB ERD: ${engineLabel(c.engine)} databases are not supported yet (MySQL/MariaDB only).`);
        return undefined;
      }
      return fromCandidate(c);
    },
  };
}

export class ConnectionPicker {
  constructor(private readonly ctx: vscode.ExtensionContext) {}

  remember(sel: Selection) {
    void this.ctx.workspaceState.update(LAST_KEY, sel.id);
  }

  async forgetManual() {
    const list = this.ctx.globalState.get<ManualConnection[]>(MANUAL_KEY, []);
    for (const m of list) await this.ctx.secrets.delete(secretKey(m.id));
    await this.ctx.globalState.update(MANUAL_KEY, []);
  }

  manualConnections(): ManualConnection[] {
    return this.ctx.globalState.get<ManualConnection[]>(MANUAL_KEY, []);
  }

  async resolveManual(m: ManualConnection): Promise<Selection | undefined> {
    const password = (await this.ctx.secrets.get(secretKey(m.id))) ?? '';
    const base = { engine: 'mysql' as const, host: m.host, port: m.port, user: m.user, password };
    if (!m.database) return this.browse(base, 'manual connection');
    return { id: m.id, target: { ...base, database: m.database }, label: m.database, origin: 'manual connection', environment: 'manual' };
  }

  async removeManual(id: string) {
    await this.ctx.globalState.update(MANUAL_KEY, this.manualConnections().filter((m) => m.id !== id));
    await this.ctx.secrets.delete(secretKey(id));
  }

  /** "Browse all databases on a server" for the given .env candidates (asks which server if several). */
  async browseServers(candidates: ConnectionCandidate[]): Promise<Selection | undefined> {
    const servers = uniqueServers(candidates.filter((c) => c.supported));
    if (!servers.length) {
      void vscode.window.showInformationMessage('DB ERD: No server credentials found in .env files - use Add Connection instead.');
      return undefined;
    }
    return this.pickServerThenBrowse(servers);
  }

  /** Shows the picker. Resolves undefined when the user cancels. */
  async pick(scan: ScanResult, title = 'DB ERD: Pick a database to visualise'): Promise<Selection | undefined> {
    const last = this.ctx.workspaceState.get<string>(LAST_KEY);
    const manual = this.manualConnections();
    const items: Item[] = [];

    const recent = scan.candidates.find((c) => c.id === last);
    if (recent) {
      items.push({ label: 'Recent', kind: vscode.QuickPickItemKind.Separator });
      items.push(candidateItem(recent, true));
    }

    const byEnv = new Map<string, ConnectionCandidate[]>();
    for (const c of scan.candidates) byEnv.set(c.environment, [...(byEnv.get(c.environment) ?? []), c]);
    for (const [env, list] of byEnv) {
      const remote = env !== 'local' && env !== 'development';
      items.push({ label: remote ? `${env} - may be remote` : `${env} .env files`, kind: vscode.QuickPickItemKind.Separator });
      for (const c of list) items.push(candidateItem(c));
    }

    if (manual.length) {
      items.push({ label: 'Saved connections', kind: vscode.QuickPickItemKind.Separator });
      for (const m of manual) {
        items.push({
          label: `$(key) ${m.database || '(browse)'}`,
          description: `${m.user}@${m.host}:${m.port}`,
          detail: 'Entered manually - password in VS Code secret storage',
          run: () => this.resolveManual(m),
        });
      }
    }

    items.push({ label: 'More', kind: vscode.QuickPickItemKind.Separator });
    const servers = uniqueServers(scan.candidates.filter((c) => c.supported));
    if (servers.length) {
      items.push({
        label: '$(server) Browse all databases on a server...',
        detail: 'Use credentials from a .env file to list every database on that server',
        run: () => this.pickServerThenBrowse(servers),
      });
    }
    items.push({
      label: '$(edit) Enter connection manually...',
      detail: 'Host, port, user and password - the password is kept in VS Code secret storage',
      run: () => this.manualEntry(),
    });

    const qp = vscode.window.createQuickPick<Item>();
    qp.title = title;
    qp.placeholder = scan.restricted
      ? 'Restricted Mode: .env files are not read until you trust this workspace - you can still add a connection manually'
      : scan.candidates.length
      ? `${scan.candidates.length} database(s) found in ${scan.filesScanned} .env file(s) - type to filter`
      : `No database credentials found in ${scan.filesScanned} .env file(s) - browse or enter one manually`;
    qp.items = items;
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;

    const chosen = await new Promise<Item | undefined>((resolve) => {
      qp.onDidAccept(() => resolve(qp.selectedItems[0]));
      qp.onDidHide(() => resolve(undefined));
      qp.show();
    });
    qp.dispose();
    return chosen?.run ? chosen.run() : undefined;
  }

  private async pickServerThenBrowse(servers: ConnectionCandidate[]): Promise<Selection | undefined> {
    const chosen =
      servers.length === 1
        ? servers[0]
        : (
            await vscode.window.showQuickPick(
              servers.map((s) => ({
                label: `$(server) ${s.user}@${s.host}:${s.port}`,
                description: s.sources[0]?.file,
                s,
              })),
              { title: 'DB ERD: Which server?' },
            )
          )?.s;
    if (!chosen) return undefined;
    const { host, port, user, password, engine } = chosen;
    return this.browse({ engine, host, port, user, password }, `${chosen.sources[0]?.file ?? '.env'} (server credentials)`, chosen.environment);
  }

  private async browse(server: Omit<ConnectionTarget, 'database'>, origin: string, environment = 'manual'): Promise<Selection | undefined> {
    const driver = driverFor(server.engine, timeoutMs());
    if (!driver) return undefined;
    let databases: string[];
    try {
      databases = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `DB ERD: Listing databases on ${server.host}:${server.port}...` },
        () => driver.listDatabases(server),
      );
    } catch (err) {
      void vscode.window.showErrorMessage(`DB ERD: ${friendlyError(err, { ...server, database: '' })}`);
      return undefined;
    }
    if (!databases.length) {
      void vscode.window.showInformationMessage(`DB ERD: No user databases visible to '${server.user}' on ${server.host}.`);
      return undefined;
    }
    const db = await vscode.window.showQuickPick(databases, {
      title: `DB ERD: Databases on ${server.host}:${server.port}`,
      placeHolder: `${databases.length} database(s)`,
    });
    if (!db) return undefined;
    return {
      id: candidateId(server.engine, server.host, server.port, db, server.user),
      target: { ...server, database: db },
      label: db,
      origin,
      environment,
    };
  }

  async manualEntry(): Promise<Selection | undefined> {
    const host = await vscode.window.showInputBox({ title: 'DB ERD: Host (1/5)', value: 'localhost', ignoreFocusOut: true });
    if (host === undefined) return undefined;
    const portRaw = await vscode.window.showInputBox({
      title: 'DB ERD: Port (2/5)',
      value: '3306',
      ignoreFocusOut: true,
      validateInput: (v) => (/^\d+$/.test(v) ? undefined : 'Port must be a number'),
    });
    if (portRaw === undefined) return undefined;
    const user = await vscode.window.showInputBox({ title: 'DB ERD: User (3/5)', value: 'root', ignoreFocusOut: true });
    if (user === undefined) return undefined;
    const password = await vscode.window.showInputBox({ title: 'DB ERD: Password (4/5)', password: true, ignoreFocusOut: true });
    if (password === undefined) return undefined;
    const database = await vscode.window.showInputBox({
      title: 'DB ERD: Database (5/5)',
      prompt: 'Leave empty to pick from the databases on this server',
      ignoreFocusOut: true,
    });
    if (database === undefined) return undefined;

    const port = Number(portRaw);
    const id = `manual:${candidateId('mysql', host, port, database, user)}`;
    const list = this.ctx.globalState.get<ManualConnection[]>(MANUAL_KEY, []).filter((m) => m.id !== id);
    list.unshift({ id, host, port, user, database });
    await this.ctx.globalState.update(MANUAL_KEY, list.slice(0, 20));
    await this.ctx.secrets.store(secretKey(id), password);

    const base = { engine: 'mysql' as const, host, port, user, password };
    if (!database) return this.browse(base, 'manual connection');
    return { id, target: { ...base, database }, label: database, origin: 'manual connection', environment: 'manual' };
  }
}

function uniqueServers(list: ConnectionCandidate[]): ConnectionCandidate[] {
  const seen = new Map<string, ConnectionCandidate>();
  for (const c of list) {
    const k = `${c.engine}|${c.host}|${c.port}|${c.user}`;
    if (!seen.has(k)) seen.set(k, c);
  }
  return [...seen.values()];
}
