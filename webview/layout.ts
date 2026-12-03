import ELK from 'elkjs/lib/elk.bundled.js';
import type { Column, Relation, Table } from '../shared/schema';

export const HEADER_H = 30;
export const ROW_H = 20;
export const PAD_X = 10;
export const BADGE_W = 22;
const MIN_W = 170;
const MAX_TYPE_CHARS = 26;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface NodeView {
  table: Table;
  columns: Column[];
  /** column name -> FK badge? */
  fkColumns: Set<string>;
  box: Box;
}

const elk = new ELK();
const canvas = document.createElement('canvas');
const ctx2d = canvas.getContext('2d')!;

export function fonts() {
  const body = getComputedStyle(document.body);
  return {
    sans: body.getPropertyValue('--erd-font').trim() || body.fontFamily || 'sans-serif',
    mono: body.getPropertyValue('--erd-mono').trim() || 'monospace',
  };
}

function textWidth(text: string, font: string): number {
  ctx2d.font = font;
  return ctx2d.measureText(text).width;
}

export function shortType(type: string): string {
  return type.length > MAX_TYPE_CHARS ? type.slice(0, MAX_TYPE_CHARS - 1) + '…' : type;
}

export function formatRows(n: number | null, engine: string | null): string {
  if (n === null) return '';
  const approx = engine && engine.toLowerCase() === 'innodb' ? '~' : '';
  if (n < 1000) return `${approx}${n} rows`;
  if (n < 1_000_000) return `${approx}${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k rows`;
  return `${approx}${(n / 1_000_000).toFixed(1)}M rows`;
}

/** Sizes each table node from its visible columns. */
export function measureNodes(tables: Table[], relations: Relation[], keysOnly: boolean): NodeView[] {
  const { sans, mono } = fonts();
  const fk = new Map<string, Set<string>>();
  const touched = new Map<string, Set<string>>();
  const mark = (m: Map<string, Set<string>>, t: string, c: string) => {
    if (!m.has(t)) m.set(t, new Set());
    m.get(t)!.add(c);
  };
  for (const r of relations) {
    for (const c of r.fromColumns) {
      mark(fk, r.fromTable, c);
      mark(touched, r.fromTable, c);
    }
    for (const c of r.toColumns) mark(touched, r.toTable, c);
  }

  return tables.map((table) => {
    const fkColumns = fk.get(table.name) ?? new Set<string>();
    const keyCols = touched.get(table.name) ?? new Set<string>();
    const columns = keysOnly ? table.columns.filter((c) => c.isPrimaryKey || keyCols.has(c.name)) : table.columns;
    const title = textWidth(table.name, `600 12.5px ${sans}`);
    const count = textWidth(formatRows(table.rowEstimate, table.engine), `10.5px ${sans}`);
    let w = Math.max(MIN_W, PAD_X * 2 + title + (count ? count + 16 : 0));
    for (const c of columns) {
      const name = textWidth(c.name, `${c.isPrimaryKey ? '600 ' : ''}12px ${sans}`);
      const type = textWidth(shortType(c.type) + (c.nullable ? '  null' : ''), `11px ${mono}`);
      w = Math.max(w, PAD_X + BADGE_W + name + 18 + type + PAD_X);
    }
    const h = HEADER_H + Math.max(1, columns.length) * ROW_H + 4;
    return { table, columns, fkColumns, box: { x: 0, y: 0, w: Math.ceil(w), h } };
  });
}

/** Places nodes with ELK's layered algorithm (parents to the left of children). */
export async function layoutNodes(nodes: NodeView[], relations: Relation[]): Promise<void> {
  if (!nodes.length) return;
  const ids = new Set(nodes.map((n) => n.table.name));
  const graph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.edgeRouting': 'SPLINES',
      'elk.spacing.nodeNode': '36',
      'elk.layered.spacing.nodeNodeBetweenLayers': '90',
      'elk.spacing.componentComponent': '60',
      'elk.separateConnectedComponents': 'true',
      'elk.aspectRatio': '1.8',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
    },
    children: nodes.map((n) => ({ id: 'n:' + n.table.name, width: n.box.w, height: n.box.h })),
    edges: relations
      .filter((r) => r.fromTable !== r.toTable && ids.has(r.fromTable) && ids.has(r.toTable))
      .map((r, i) => ({ id: `e:${i}`, sources: ['n:' + r.toTable], targets: ['n:' + r.fromTable] })),
  };
  const result = await elk.layout(graph);
  const pos = new Map((result.children ?? []).map((c) => [c.id.slice(2), c]));
  for (const n of nodes) {
    const p = pos.get(n.table.name);
    n.box.x = p?.x ?? 0;
    n.box.y = p?.y ?? 0;
  }
}

export function bounds(nodes: NodeView[]): Box {
  if (!nodes.length) return { x: 0, y: 0, w: 0, h: 0 };
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const { box } of nodes) {
    x1 = Math.min(x1, box.x);
    y1 = Math.min(y1, box.y);
    x2 = Math.max(x2, box.x + box.w);
    y2 = Math.max(y2, box.y + box.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
