import * as mysql from 'mysql2/promise';
import type { Column, Index, Relation, Schema, Table } from '../../shared/schema';
import type { ConnectionTarget, SchemaDriver } from './driver';

/** Every statement is a small information_schema read; anything slower is a stuck server. */
const QUERY_TIMEOUT_MS = 30_000;

function q(conn: mysql.Connection, sql: string, values?: unknown[]) {
  return conn.query<mysql.RowDataPacket[]>({ sql, values, timeout: QUERY_TIMEOUT_MS });
}

const SYSTEM_SCHEMAS = new Set(['information_schema', 'mysql', 'performance_schema', 'sys', 'phpmyadmin']);

/** Read-only MySQL / MariaDB introspection: four information_schema SELECTs per database. */
export class MysqlDriver implements SchemaDriver {
  connectTimeoutMs = 5000;

  private async connect(t: Omit<ConnectionTarget, 'database'>): Promise<mysql.Connection> {
    const conn = await mysql.createConnection({
      host: t.host,
      port: t.port,
      user: t.user,
      password: t.password,
      connectTimeout: this.connectTimeoutMs,
      multipleStatements: false,
      // A malicious server could ask the client to upload a local file (LOAD DATA LOCAL INFILE).
      // mysql2 already refuses without a stream factory; drop the capability flag as well.
      flags: ['-LOCAL_FILES'],
      infileStreamFactory: undefined,
      supportBigNumbers: true,
      dateStrings: true,
    });
    try {
      await q(conn, 'SET SESSION TRANSACTION READ ONLY');
    } catch {
      // Very old servers lack the syntax; we only ever SELECT anyway.
    }
    return conn;
  }

  async listDatabases(t: Omit<ConnectionTarget, 'database'>): Promise<string[]> {
    const conn = await this.connect(t);
    try {
      const [rows] = await q(
        conn,
        'SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME',
      );
      return rows.map((r) => String(r.name)).filter((n) => !SYSTEM_SCHEMAS.has(n.toLowerCase()));
    } finally {
      await conn.end().catch(() => undefined);
    }
  }

  async introspect(t: ConnectionTarget): Promise<Schema> {
    const conn = await this.connect(t);
    try {
      const [[exists]] = await q(
        conn,
        'SELECT COUNT(*) AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?',
        [t.database],
      );
      if (!Number(exists.n)) {
        const err = new Error(`Unknown database '${t.database}'`) as Error & { code: string };
        err.code = 'ER_BAD_DB_ERROR';
        throw err;
      }

      const [tableRows] = await q(
        conn,
        `SELECT TABLE_NAME AS name, TABLE_TYPE AS type, ENGINE AS engine,
                TABLE_ROWS AS rowCount, TABLE_COMMENT AS comment
           FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = ?
          ORDER BY TABLE_NAME`,
        [t.database],
      );
      const [colRows] = await q(
        conn,
        `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS name, COLUMN_TYPE AS type,
                IS_NULLABLE AS nullable, COLUMN_DEFAULT AS dflt, COLUMN_KEY AS colKey,
                EXTRA AS extra, COLUMN_COMMENT AS comment
           FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = ?
          ORDER BY TABLE_NAME, ORDINAL_POSITION`,
        [t.database],
      );
      const [fkRows] = await q(
        conn,
        `SELECT CONSTRAINT_NAME AS constraintName, TABLE_NAME AS tableName, COLUMN_NAME AS columnName,
                REFERENCED_TABLE_NAME AS refTable, REFERENCED_COLUMN_NAME AS refColumn
           FROM information_schema.KEY_COLUMN_USAGE
          WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL
          ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
        [t.database, t.database],
      );
      const [idxRows] = await q(
        conn,
        `SELECT TABLE_NAME AS tableName, INDEX_NAME AS indexName, NON_UNIQUE AS nonUnique,
                COLUMN_NAME AS columnName
           FROM information_schema.STATISTICS
          WHERE TABLE_SCHEMA = ?
          ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
        [t.database],
      );

      return buildSchema(t, tableRows, colRows, fkRows, idxRows);
    } finally {
      await conn.end().catch(() => undefined);
    }
  }
}

type Row = Record<string, unknown>;

export function buildSchema(t: ConnectionTarget, tableRows: Row[], colRows: Row[], fkRows: Row[], idxRows: Row[]): Schema {
  const tables = new Map<string, Table>();
  for (const r of tableRows) {
    const name = String(r.name);
    tables.set(name, {
      name,
      kind: String(r.type).toUpperCase().includes('VIEW') ? 'view' : 'table',
      engine: r.engine ? String(r.engine) : null,
      rowEstimate: r.rowCount === null || r.rowCount === undefined ? null : Number(r.rowCount),
      comment: String(r.comment ?? ''),
      columns: [],
      indexes: [],
    });
  }

  for (const r of idxRows) {
    const table = tables.get(String(r.tableName));
    if (!table) continue;
    const name = String(r.indexName);
    let idx = table.indexes.find((i) => i.name === name);
    if (!idx) {
      idx = { name, unique: Number(r.nonUnique) === 0, columns: [] } satisfies Index;
      table.indexes.push(idx);
    }
    if (r.columnName) idx.columns.push(String(r.columnName));
  }

  for (const r of colRows) {
    const table = tables.get(String(r.tableName));
    if (!table) continue;
    const name = String(r.name);
    const isPrimaryKey = r.colKey === 'PRI';
    const isUnique = table.indexes.some((i) => i.unique && i.columns.length === 1 && i.columns[0] === name);
    table.columns.push({
      name,
      type: String(r.type),
      nullable: r.nullable === 'YES',
      defaultValue: r.dflt === null || r.dflt === undefined ? null : String(r.dflt),
      isPrimaryKey,
      isUnique,
      extra: String(r.extra ?? ''),
      comment: String(r.comment ?? ''),
    } satisfies Column);
  }

  const relations = new Map<string, Relation>();
  for (const r of fkRows) {
    const from = String(r.tableName);
    const to = String(r.refTable);
    if (!tables.has(from) || !tables.has(to)) continue;
    const id = `${from}.${String(r.constraintName)}`;
    let rel = relations.get(id);
    if (!rel) {
      rel = { id, fromTable: from, fromColumns: [], toTable: to, toColumns: [], inferred: false, oneToOne: false, optional: false };
      relations.set(id, rel);
    }
    rel.fromColumns.push(String(r.columnName));
    rel.toColumns.push(String(r.refColumn));
  }

  for (const rel of relations.values()) {
    const table = tables.get(rel.fromTable)!;
    const cols = rel.fromColumns;
    const sameSet = (a: string[]) => a.length === cols.length && a.every((c) => cols.includes(c));
    rel.oneToOne = table.indexes.some((i) => i.unique && sameSet(i.columns));
    rel.optional = cols.some((c) => table.columns.find((col) => col.name === c)?.nullable);
  }

  return {
    database: t.database,
    server: `${t.host}:${t.port}`,
    tables: [...tables.values()],
    relations: [...relations.values()],
  };
}

/** Maps driver errors to a sentence a person can act on. */
export function friendlyError(err: unknown, t: Omit<ConnectionTarget, 'password'>): string {
  const e = err as { code?: string; message?: string };
  switch (e?.code) {
    case 'ER_ACCESS_DENIED_ERROR':
    case 'ER_DBACCESS_DENIED_ERROR':
      return `Access denied for '${t.user}' on ${t.host}:${t.port}. Check the user/password keys in the .env file.`;
    case 'ER_BAD_DB_ERROR':
      return `Database '${t.database}' does not exist on ${t.host}:${t.port}.`;
    case 'ECONNREFUSED':
      return `Nothing is listening on ${t.host}:${t.port}. Is the MySQL/MariaDB server running?`;
    case 'ETIMEDOUT':
    case 'PROTOCOL_SEQUENCE_TIMEOUT':
      return `Timed out connecting to ${t.host}:${t.port}. The server may be remote, firewalled or need a VPN/SSH tunnel.`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Host '${t.host}' could not be resolved.`;
    case 'ER_NOT_SUPPORTED_AUTH_MODE':
      return `The server uses an authentication plugin this client does not support for '${t.user}'.`;
    default:
      return e?.message ? `${e.message}` : String(err);
  }
}
