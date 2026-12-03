import type { Relation } from '../shared/schema';
import { BADGE_W, Box, formatRows, HEADER_H, NodeView, PAD_X, ROW_H, shortType } from './layout';

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export interface Highlight {
  /** lower-cased search term */
  term: string;
  selected: string | null;
}

export function renderNode(n: NodeView, hl: Highlight): string {
  const { table, columns, box } = n;
  const term = hl.term;
  const tableMatch = term !== '' && table.name.toLowerCase().includes(term);
  const cls = ['node', table.kind === 'view' ? 'view' : '', tableMatch ? 'match' : '', hl.selected === table.name ? 'selected' : '']
    .filter(Boolean)
    .join(' ');
  const rows = formatRows(table.rowEstimate, table.engine);
  let out = `<g class="${cls}" data-table="${esc(table.name)}" transform="translate(${box.x},${box.y})">`;
  out += `<rect class="node-bg" width="${box.w}" height="${box.h}" rx="6"/>`;
  out += `<path class="node-head" d="M0,6 a6,6 0 0 1 6,-6 h${box.w - 12} a6,6 0 0 1 6,6 v${HEADER_H - 6} h-${box.w} z"/>`;
  out += `<text class="node-title" x="${PAD_X}" y="19.5">${esc(table.name)}</text>`;
  if (rows) out += `<text class="node-count" x="${box.w - PAD_X}" y="19.5" text-anchor="end">${esc(rows)}</text>`;
  if (!columns.length) {
    out += `<text class="col-null" x="${PAD_X}" y="${HEADER_H + 14}">no key columns</text>`;
  }
  columns.forEach((c, i) => {
    const y = HEADER_H + i * ROW_H;
    const isFk = n.fkColumns.has(c.name);
    const colMatch = term !== '' && c.name.toLowerCase().includes(term);
    const ccls = ['col', c.isPrimaryKey ? 'pk' : '', isFk ? 'fk' : '', colMatch ? 'match' : ''].filter(Boolean).join(' ');
    out += `<g class="${ccls}"><rect class="col-bg" x="1" y="${y}" width="${box.w - 2}" height="${ROW_H}"/>`;
    // One badge per row: PK wins over FK (the edge still shows the FK), UQ only for plain columns.
    const badge = c.isPrimaryKey ? ['pk', 'PK'] : isFk ? ['fk', 'FK'] : c.isUnique ? ['uq', 'UQ'] : null;
    if (badge) out += `<text class="col-badge ${badge[0]}" x="${PAD_X - 2}" y="${y + 13.5}">${badge[1]}</text>`;
    out += `<text class="col-name" x="${PAD_X + BADGE_W}" y="${y + 14}">${esc(c.name)}</text>`;
    out += `<text class="col-type" x="${box.w - PAD_X}" y="${y + 14}" text-anchor="end">${esc(shortType(c.type))}${
      c.nullable ? '<tspan class="col-null">  null</tspan>' : ''
    }</text>`;
    out += `<title>${esc(`${c.name} ${c.type}${c.nullable ? ' NULL' : ' NOT NULL'}${c.defaultValue !== null ? ` DEFAULT ${c.defaultValue}` : ''}${c.extra ? ' ' + c.extra : ''}${c.comment ? `\n${c.comment}` : ''}`)}</title>`;
    out += `</g>`;
  });
  out += `</g>`;
  return out;
}

function rowY(n: NodeView, columns: string[]): number {
  const idx = n.columns.findIndex((c) => columns.includes(c.name));
  return idx === -1 ? n.box.y + HEADER_H / 2 : n.box.y + HEADER_H + idx * ROW_H + ROW_H / 2;
}

interface End {
  x: number;
  y: number;
  /** +1 when the line leaves to the right, -1 to the left. */
  dir: 1 | -1;
}

function pickSides(a: Box, b: Box): [1 | -1, 1 | -1] {
  if (a.x + a.w + 24 <= b.x) return [1, -1];
  if (b.x + b.w + 24 <= a.x) return [-1, 1];
  // Overlapping horizontally: loop out on the side with more room.
  return a.x + a.w / 2 <= b.x + b.w / 2 ? [1, 1] : [-1, -1];
}

/** "Many" end: crow's foot (or a single bar for 1:1). */
function childDeco(e: End, oneToOne: boolean): string {
  const { x, y, dir } = e;
  if (oneToOne) return `M${x + dir * 10},${y - 6} v12`;
  return `M${x + dir * 12},${y} L${x},${y - 6} M${x + dir * 12},${y} L${x},${y + 6} M${x + dir * 16},${y - 6} v12`;
}

/** "One" end: two bars (mandatory) or bar + circle (optional). */
function parentDeco(e: End, optional: boolean): { path: string; circle?: { cx: number; cy: number } } {
  const { x, y, dir } = e;
  if (optional) return { path: `M${x + dir * 6},${y - 6} v12`, circle: { cx: x + dir * 15, cy: y } };
  return { path: `M${x + dir * 6},${y - 6} v12 M${x + dir * 11},${y - 6} v12` };
}

export function renderEdge(r: Relation, from: NodeView, to: NodeView): string {
  let a: End;
  let b: End;
  let d: string;
  if (from === to) {
    const x = from.box.x + from.box.w;
    a = { x, y: rowY(from, r.fromColumns), dir: 1 };
    b = { x, y: rowY(to, r.toColumns), dir: 1 };
    const c = 50 + Math.abs(a.y - b.y) / 6;
    d = `M${a.x},${a.y} C${a.x + c},${a.y} ${b.x + c},${b.y} ${b.x},${b.y}`;
  } else {
    const [sa, sb] = pickSides(from.box, to.box);
    a = { x: sa === 1 ? from.box.x + from.box.w : from.box.x, y: rowY(from, r.fromColumns), dir: sa };
    b = { x: sb === 1 ? to.box.x + to.box.w : to.box.x, y: rowY(to, r.toColumns), dir: sb };
    const c = sa === sb ? 40 + Math.abs(a.y - b.y) / 8 : Math.max(40, Math.abs(b.x - a.x) / 2);
    d = `M${a.x},${a.y} C${a.x + sa * c},${a.y} ${b.x + sb * c},${b.y} ${b.x},${b.y}`;
  }
  const pd = parentDeco(b, r.optional);
  const cls = `edge${r.inferred ? ' inferred' : ''}`;
  const title = `${r.fromTable}(${r.fromColumns.join(', ')}) -> ${r.toTable}(${r.toColumns.join(', ')})${r.inferred ? ' - inferred from column name' : ''}${
    r.oneToOne ? ' - 1:1' : ' - many:1'
  }${r.optional ? ', optional' : ''}`;
  return (
    `<g class="${cls}" data-from="${esc(r.fromTable)}" data-to="${esc(r.toTable)}">` +
    `<path class="line" d="${d}"/>` +
    `<path class="deco" d="${childDeco(a, r.oneToOne)}"/>` +
    `<path class="deco" d="${pd.path}"/>` +
    (pd.circle ? `<circle class="deco deco-circle" cx="${pd.circle.cx}" cy="${pd.circle.cy}" r="4"/>` : '') +
    `<title>${esc(title)}</title></g>`
  );
}
