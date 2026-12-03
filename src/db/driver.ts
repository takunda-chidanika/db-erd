import type { Schema } from '../../shared/schema';
import type { Engine } from '../discovery/envParser';
import { MysqlDriver } from './mysqlDriver';

export interface ConnectionTarget {
  engine: Engine;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export interface SchemaDriver {
  /** Lists user databases on the server (system schemas hidden). */
  listDatabases(target: Omit<ConnectionTarget, 'database'>): Promise<string[]>;
  /** Reads tables, columns, indexes and foreign keys. Must never write. */
  introspect(target: ConnectionTarget): Promise<Schema>;
}

const drivers: Partial<Record<Engine, () => SchemaDriver>> = {
  mysql: () => new MysqlDriver(),
};

export function driverFor(engine: Engine, connectTimeoutMs: number): SchemaDriver | undefined {
  const make = drivers[engine];
  if (!make) return undefined;
  const d = make();
  if (d instanceof MysqlDriver) d.connectTimeoutMs = connectTimeoutMs;
  return d;
}

export function engineLabel(engine: Engine): string {
  return (
    { mysql: 'MySQL/MariaDB', postgres: 'PostgreSQL', mssql: 'SQL Server', oracle: 'Oracle', sqlite: 'SQLite', unknown: 'Unknown engine' } as const
  )[engine];
}
