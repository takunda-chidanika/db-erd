import * as dotenv from 'dotenv';

/**
 * Turns the raw key/values of one .env file into database connection candidates.
 *
 * Recognised shapes (case-insensitive, any mix in one file):
 *   DB_HOST / DB_DATABASE / DB_USERNAME / DB_PASSWORD          (Laravel style)
 *   DB_NAME / DB_USER / DB_PASS / DB_PWD / DB_SERVER           (vanilla PHP style)
 *   DATABASE_HOST / DATABASE_NAME / MYSQL_USER / MYSQL_PASSWORD
 *   <PREFIX>_DB_HOST / <PREFIX>_DB_NAME ...                    (second DB, prefix form)
 *   DB_<NAME>_HOST / DB_<NAME>_DATABASE ...                    (second DB, infix form)
 *   <PREFIX>_DATABASE=name                                     (bare form, e.g. ANALYTICS_DATABASE)
 *   DATABASE_URL / <PREFIX>_DATABASE_URL = mysql://USER:PASSWORD@HOST:3306/DB
 *   DB_CONNECTION / DB_DRIVER = mysql | mariadb | pgsql | sqlsrv | sqlite
 *
 * A prefixed group that only names a database inherits host/port/user/password/engine
 * from the un-prefixed group of the same file - the usual "second schema on the same
 * server" pattern.
 */

export type Engine = 'mysql' | 'postgres' | 'mssql' | 'sqlite' | 'oracle' | 'unknown';

export interface CandidateSource {
  /** Workspace-relative path of the .env file. */
  file: string;
  /** Key group label, e.g. "DB_*" or "ANALYTICS_*". */
  keys: string;
  environment: string;
}

export interface ConnectionCandidate {
  /** Stable id without the password: engine|host|port|database|user. */
  id: string;
  engine: Engine;
  supported: boolean;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  /** True when user/password were not in the file and defaults (root, empty) were used. */
  defaultedCredentials: boolean;
  environment: string;
  sources: CandidateSource[];
}

type Field = 'host' | 'port' | 'database' | 'user' | 'password' | 'engine' | 'url';

const FIELD_ALIASES: Record<string, Field> = {
  HOST: 'host',
  HOSTNAME: 'host',
  SERVER: 'host',
  PORT: 'port',
  DATABASE: 'database',
  NAME: 'database',
  DB: 'database',
  DBNAME: 'database',
  SCHEMA: 'database',
  USERNAME: 'user',
  USER: 'user',
  UID: 'user',
  PASSWORD: 'password',
  PASS: 'password',
  PWD: 'password',
  CONNECTION: 'engine',
  DRIVER: 'engine',
  DIALECT: 'engine',
  URL: 'url',
  URI: 'url',
  DSN: 'url',
};

const FIELD_ALT = Object.keys(FIELD_ALIASES).join('|');
const KIND_ALT = 'DB|DATABASE|MYSQL|MARIADB';

/** <PREFIX>_DB_HOST or DB_HOST */
const PREFIX_FORM = new RegExp(`^(?:([A-Z0-9_]+?)_)?(?:${KIND_ALT})_(${FIELD_ALT})$`);
/** DB_SECOND_HOST */
const INFIX_FORM = new RegExp(`^(?:${KIND_ALT})_([A-Z0-9_]+?)_(${FIELD_ALT})$`);
/** ANALYTICS_DATABASE / ANALYTICS_DB (database name only) */
const BARE_FORM = /^([A-Z0-9_]+?)_(?:DATABASE|DB)$/;

/** Prefixes that look like DB keys but belong to other stores. */
const NON_SQL_PREFIXES = new Set([
  'REDIS', 'MONGO', 'MONGODB', 'CACHE', 'QUEUE', 'SESSION', 'ELASTIC', 'ELASTICSEARCH',
  'MEMCACHED', 'INFLUX', 'INFLUXDB', 'CLICKHOUSE', 'TELESCOPE', 'BROADCAST', 'LOG',
]);

const DEFAULT_PORTS: Record<Engine, number> = {
  mysql: 3306,
  postgres: 5432,
  mssql: 1433,
  oracle: 1521,
  sqlite: 0,
  unknown: 0,
};

export function normaliseEngine(raw: string | undefined): Engine | undefined {
  if (!raw) return undefined;
  const v = raw.trim().toLowerCase().replace(/:$/, '');
  if (['mysql', 'mysqli', 'mysql2', 'mariadb', 'pdo_mysql', 'mysqlx'].includes(v)) return 'mysql';
  if (['pgsql', 'postgres', 'postgresql', 'pdo_pgsql', 'pg'].includes(v)) return 'postgres';
  if (['sqlsrv', 'mssql', 'sqlserver', 'pdo_sqlsrv', 'dblib'].includes(v)) return 'mssql';
  if (['sqlite', 'sqlite3', 'pdo_sqlite', 'file'].includes(v)) return 'sqlite';
  if (['oci', 'oracle', 'oci8'].includes(v)) return 'oracle';
  return 'unknown';
}

/** ".env" -> local, ".env.staging" -> staging, ".env.prod" -> production. */
export function environmentOf(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const m = /^\.env(?:\.(.+))?$/i.exec(base);
  const suffix = (m?.[1] ?? '').toLowerCase();
  if (suffix === '' || suffix === 'local') return 'local';
  if (['dev', 'development', 'development.local', 'dev.local'].includes(suffix)) return 'development';
  if (['prod', 'production', 'live', 'production.local'].includes(suffix)) return 'production';
  if (['stage', 'staging', 'uat', 'qa', 'test', 'testing', 'preprod'].includes(suffix)) return suffix === 'stage' ? 'staging' : suffix;
  return suffix;
}

export function isSkippedEnvFile(fileName: string, skipSuffixes: string[]): boolean {
  const base = (fileName.split(/[\\/]/).pop() ?? fileName).toLowerCase();
  if (!/^\.env(\..+)?$/.test(base)) return true;
  const suffix = base.slice(5);
  return skipSuffixes.some((s) => suffix === s.toLowerCase() || suffix.endsWith('.' + s.toLowerCase()));
}

/** Expands ${VAR} and $VAR references against the same file (dotenv-expand style, one pass). */
function expand(vars: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(vars)) {
    out[k] = v.replace(/\$\{([A-Za-z0-9_]+)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (whole, a, b) => {
      const ref = (a ?? b) as string;
      return ref in vars ? vars[ref] : whole;
    });
  }
  return out;
}

interface Group {
  label: string;
  fields: Partial<Record<Field, string>>;
}

function classify(key: string): { group: string; label: string; field: Field } | undefined {
  const k = key.toUpperCase();
  let m = PREFIX_FORM.exec(k);
  if (m) {
    const prefix = m[1] ?? '';
    if (NON_SQL_PREFIXES.has(prefix)) return undefined;
    const kind = k.slice(prefix ? prefix.length + 1 : 0).split('_')[0];
    return { group: prefix, label: prefix ? `${prefix}_${kind}_*` : `${kind}_*`, field: FIELD_ALIASES[m[2]] };
  }
  m = INFIX_FORM.exec(k);
  if (m) {
    const kind = k.split('_')[0];
    return { group: m[1], label: `${kind}_${m[1]}_*`, field: FIELD_ALIASES[m[2]] };
  }
  m = BARE_FORM.exec(k);
  if (m && !NON_SQL_PREFIXES.has(m[1])) {
    return { group: m[1], label: `${m[1]}_*`, field: 'database' };
  }
  return undefined;
}

interface ParsedUrl {
  engine?: Engine;
  host?: string;
  port?: string;
  database?: string;
  user?: string;
  password?: string;
}

function parseUrl(raw: string): ParsedUrl | undefined {
  const scheme = /^([a-z0-9+_.-]+):\/\//i.exec(raw.trim());
  if (!scheme) return undefined;
  try {
    // URL() only understands special schemes well enough for host parsing; swap to http.
    const u = new URL('http://' + raw.trim().slice(scheme[0].length));
    return {
      engine: normaliseEngine(scheme[1].split('+')[0]),
      host: u.hostname || undefined,
      port: u.port || undefined,
      database: decodeURIComponent(u.pathname.replace(/^\//, '')) || undefined,
      user: u.username ? decodeURIComponent(u.username) : undefined,
      password: u.password ? decodeURIComponent(u.password) : undefined,
    };
  } catch {
    return undefined;
  }
}

/** Template values such as CHANGE_ME, your_database, <db_name>, xxx. */
export function isPlaceholder(v: string | undefined): boolean {
  if (v === undefined) return false;
  return /^(change[_-]?me|changeme|your[_-].*|my[_-]?database|database[_-]?name|db[_-]?name|placeholder|todo|x{3,}|<.*>|\[.*\]|\$\{.*\})$/i.test(v.trim());
}

function looksLikeDatabaseName(v: string): boolean {
  const s = v.trim();
  if (!s || isPlaceholder(s)) return false;
  if (/^\d+$/.test(s)) return false; // REDIS_DB=0 style
  if (/^(true|false|null|none)$/i.test(s)) return false;
  return true;
}

export function parseEnv(content: string, file: string): ConnectionCandidate[] {
  const vars = expand(dotenv.parse(content));
  const environment = environmentOf(file);
  const groups = new Map<string, Group>();

  for (const [key, value] of Object.entries(vars)) {
    const c = classify(key);
    if (!c) continue;
    const g = groups.get(c.group) ?? { label: c.label, fields: {} };
    // Prefer the first spelling we meet; DB_DATABASE and DB_NAME rarely coexist.
    if (g.fields[c.field] === undefined || g.fields[c.field] === '') g.fields[c.field] = value;
    if (c.label.length < g.label.length || !groups.has(c.group)) g.label = c.label;
    groups.set(c.group, g);
  }

  // Fold URLs into their group fields (explicit fields win over URL parts).
  for (const g of groups.values()) {
    if (!g.fields.url) continue;
    const u = parseUrl(g.fields.url);
    if (!u) continue;
    g.fields.engine ??= u.engine;
    g.fields.host ??= u.host;
    g.fields.port ??= u.port;
    g.fields.database ??= u.database;
    g.fields.user ??= u.user;
    g.fields.password ??= u.password;
  }

  const root = groups.get('');
  const out: ConnectionCandidate[] = [];

  for (const [name, g] of groups) {
    const f = { ...g.fields };
    if (name !== '' && root) {
      for (const k of ['host', 'port', 'user', 'password', 'engine'] as const) {
        if (f[k] === undefined) f[k] = root.fields[k];
      }
    }
    if (!f.database || !looksLikeDatabaseName(f.database)) continue;
    if (isPlaceholder(f.user) || isPlaceholder(f.host)) continue;

    const engine = normaliseEngine(f.engine) ?? 'mysql';
    if (engine === 'sqlite') continue; // file databases are not a server connection
    const defaultedCredentials = f.user === undefined;
    const host = (f.host || 'localhost').trim();
    const port = Number.parseInt(f.port ?? '', 10) || DEFAULT_PORTS[engine] || 3306;
    const user = (f.user ?? 'root').trim();
    const database = f.database.trim();

    out.push({
      id: candidateId(engine, host, port, database, user),
      engine,
      supported: engine === 'mysql',
      host,
      port,
      database,
      user,
      password: f.password ?? '',
      defaultedCredentials,
      environment,
      sources: [{ file, keys: g.label, environment }],
    });
  }
  return out;
}

export function candidateId(engine: string, host: string, port: number, database: string, user: string): string {
  const h = host === '127.0.0.1' || host === '::1' ? 'localhost' : host.toLowerCase();
  return [engine, h, port, database, user].join('|');
}

const ENV_ORDER = ['local', 'development'];

/** Merges duplicates (same server/db/user) found in several files, local files first. */
export function mergeCandidates(list: ConnectionCandidate[]): ConnectionCandidate[] {
  const rank = (e: string) => {
    const i = ENV_ORDER.indexOf(e);
    return i === -1 ? ENV_ORDER.length : i;
  };
  const sorted = [...list].sort((a, b) => rank(a.environment) - rank(b.environment));
  const byId = new Map<string, ConnectionCandidate>();
  for (const c of sorted) {
    const existing = byId.get(c.id);
    if (!existing) {
      byId.set(c.id, { ...c, sources: [...c.sources] });
      continue;
    }
    for (const s of c.sources) {
      if (!existing.sources.some((e) => e.file === s.file && e.keys === s.keys)) existing.sources.push(s);
    }
    if (!existing.password && c.password) existing.password = c.password;
  }
  return [...byId.values()].sort(
    (a, b) =>
      rank(a.environment) - rank(b.environment) ||
      a.environment.localeCompare(b.environment) ||
      a.database.localeCompare(b.database),
  );
}
