/** Types shared by the extension host and the webview. No runtime imports allowed here. */

export interface Column {
  name: string;
  type: string;
  nullable: boolean;
  defaultValue: string | null;
  isPrimaryKey: boolean;
  isUnique: boolean;
  extra: string;
  comment: string;
}

export interface Index {
  name: string;
  unique: boolean;
  columns: string[];
}

export interface Table {
  name: string;
  kind: 'table' | 'view';
  engine: string | null;
  rowEstimate: number | null;
  comment: string;
  columns: Column[];
  indexes: Index[];
}

export interface Relation {
  /** Constraint name for real FKs, synthetic id for inferred ones. */
  id: string;
  fromTable: string;
  fromColumns: string[];
  toTable: string;
  toColumns: string[];
  inferred: boolean;
  /** true when the FK columns are themselves unique -> 1:1, otherwise N:1. */
  oneToOne: boolean;
  /** Whether the FK columns accept NULL (optional relationship). */
  optional: boolean;
}

export interface Schema {
  database: string;
  server: string;
  tables: Table[];
  relations: Relation[];
}

export interface ViewSettings {
  inferRelations: boolean;
  includeViews: boolean;
  largeSchemaThreshold: number;
}

/** Messages from extension to webview. */
export type HostMessage =
  | { type: 'schema'; schema: Schema; settings: ViewSettings }
  | { type: 'loading'; label: string }
  | { type: 'error'; message: string }
  | { type: 'export'; format: 'svg' | 'png' };

/** Messages from webview to extension. */
export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'switch' }
  | { type: 'saveFile'; format: 'svg' | 'png'; data: string }
  | { type: 'notify'; level: 'info' | 'warn' | 'error'; message: string };
