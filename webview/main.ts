import type { HostMessage, Relation, Schema, Table, ViewSettings, WebviewMessage } from '../shared/schema';
import { DIAGRAM_CSS } from './diagramCss';
import { buildPng, buildSvg } from './export';
import { bounds, Box, formatRows, layoutNodes, measureNodes, NodeView } from './layout';
import { esc, renderEdge, renderNode } from './render';

declare function acquireVsCodeApi(): {
  postMessage(m: WebviewMessage): void;
  getState(): PersistedState | undefined;
  setState(s: PersistedState): void;
};

interface PersistedState {
  database: string;
  selected: string[];
  showViews: boolean;
  showInferred: boolean;
  keysOnly: boolean;
}

const vscode = acquireVsCodeApi();
const send = (m: WebviewMessage) => vscode.postMessage(m);

// ---------------------------------------------------------------- state
let schema: Schema | null = null;
let settings: ViewSettings = { inferRelations: true, includeViews: false, largeSchemaThreshold: 150 };
let selected = new Set<string>();
let showViews = false;
let showInferred = true;
let keysOnly = false;
let search = '';
let focusTable: string | null = null;
let banner = '';

let nodes: NodeView[] = [];
let nodeByName = new Map<string, NodeView>();
let edges: Relation[] = [];
const view = { k: 1, tx: 0, ty: 0 };
let layoutSeq = 0;

// ---------------------------------------------------------------- DOM
const app = document.getElementById('app')!;
app.innerHTML = `
<aside class="sidebar">
  <header class="db-head">
    <div class="db-name" id="db-name">DB ERD</div>
    <div class="db-meta" id="db-meta">Waiting for a database...</div>
    <div class="db-stats" id="db-stats"></div>
  </header>
  <div class="btn-row">
    <button class="btn btn-primary" id="btn-refresh" title="Read the schema again"><span class="ic">&#x21bb;</span> Refresh</button>
    <button class="btn btn-info" id="btn-switch" title="Pick another database"><span class="ic">&#x21c4;</span> Switch DB</button>
  </div>
  <div class="btn-row">
    <button class="btn btn-success" id="btn-svg" title="Export the visible diagram as SVG"><span class="ic">&#x2B07;</span> SVG</button>
    <button class="btn btn-warning" id="btn-png" title="Export the visible diagram as PNG"><span class="ic">&#x2B07;</span> PNG</button>
  </div>
  <input class="search" id="search" type="search" placeholder="Search tables and columns..." spellcheck="false">
  <div class="btn-row small">
    <button class="btn btn-info" id="btn-all" title="Show every table"><span class="ic">&#x2611;</span> All</button>
    <button class="btn btn-primary" id="btn-none" title="Hide every table"><span class="ic">&#x2610;</span> None</button>
    <button class="btn btn-info" id="btn-matches" title="Show only tables matching the search"><span class="ic">&#x2315;</span> Matches</button>
    <button class="btn btn-primary" id="btn-neighbours" title="Add tables related to the shown ones"><span class="ic">&#x2194;</span> +Related</button>
  </div>
  <div class="toggles">
    <label><input type="checkbox" id="opt-keys"> Key columns only</label>
    <label><input type="checkbox" id="opt-inferred"> Inferred relations <span class="legend dashed"></span></label>
    <label><input type="checkbox" id="opt-views"> Views</label>
  </div>
  <ul class="table-list" id="table-list"></ul>
  <section class="details" id="details" hidden></section>
</aside>
<main class="canvas" id="canvas">
  <svg id="svg" class="erd-root" xmlns="http://www.w3.org/2000/svg">
    <defs><style>${DIAGRAM_CSS}</style></defs>
    <g id="viewport"><g id="edges"></g><g id="nodes"></g></g>
  </svg>
  <div class="toolbar">
    <button class="btn btn-info" id="zoom-in" title="Zoom in"><span class="ic">+</span> Zoom</button>
    <button class="btn btn-primary" id="zoom-out" title="Zoom out"><span class="ic">&#x2212;</span> Zoom</button>
    <button class="btn btn-info" id="zoom-fit" title="Fit diagram to window"><span class="ic">&#x26F6;</span> Fit</button>
    <button class="btn btn-primary" id="relayout" title="Discard dragged positions and lay out again"><span class="ic">&#x2726;</span> Re-layout</button>
  </div>
  <div class="banner" id="banner" hidden></div>
  <div class="overlay" id="overlay"><div class="spinner"></div><div id="overlay-text">Waiting for a database...</div></div>
</main>`;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const svg = document.getElementById('svg') as unknown as SVGSVGElement;
const viewport = document.getElementById('viewport') as unknown as SVGGElement;
const nodesLayer = document.getElementById('nodes') as unknown as SVGGElement;
const edgesLayer = document.getElementById('edges') as unknown as SVGGElement;
const canvasEl = $('canvas');

// ---------------------------------------------------------------- overlay / banner
function overlay(text: string | null, kind: 'loading' | 'error' | 'empty' = 'loading') {
  const el = $('overlay');
  if (text === null) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.className = `overlay ${kind}`;
  $('overlay-text').textContent = text;
}

function showBanner() {
  const el = $('banner');
  el.hidden = !banner;
  el.textContent = banner;
}

// ---------------------------------------------------------------- derived data
function tableVisible(t: Table): boolean {
  return selected.has(t.name) && (showViews || t.kind === 'table');
}

function activeRelations(): Relation[] {
  return schema ? schema.relations.filter((r) => showInferred || !r.inferred) : [];
}

function matchesSearch(t: Table): boolean {
  if (!search) return true;
  return t.name.toLowerCase().includes(search) || t.columns.some((c) => c.name.toLowerCase().includes(search));
}

function persist() {
  if (!schema) return;
  vscode.setState({ database: `${schema.server}/${schema.database}`, selected: [...selected], showViews, showInferred, keysOnly });
}

// ---------------------------------------------------------------- layout + render
async function relayout(fit = true) {
  if (!schema) return;
  const seq = ++layoutSeq;
  const tables = schema.tables.filter(tableVisible);
  const ids = new Set(tables.map((t) => t.name));
  const rels = activeRelations().filter((r) => ids.has(r.fromTable) && ids.has(r.toTable));
  const measured = measureNodes(tables, rels, keysOnly);

  if (!tables.length) {
    nodes = [];
    nodeByName = new Map();
    edges = [];
    draw();
    overlay('No tables selected. Tick tables in the list, or use All / Matches.', 'empty');
    return;
  }
  overlay(`Laying out ${tables.length} table(s)...`);
  await new Promise((r) => setTimeout(r, 16));
  try {
    await layoutNodes(measured, rels);
  } catch (e) {
    overlay(`Layout failed: ${(e as Error).message}`, 'error');
    return;
  }
  if (seq !== layoutSeq) return;
  nodes = measured;
  nodeByName = new Map(nodes.map((n) => [n.table.name, n]));
  edges = rels;
  draw();
  overlay(null);
  if (fit) fitView();
}

/** Re-measures sizes without moving nodes (search highlight, keys-only toggle keeps positions). */
function draw() {
  const hl = { term: search, selected: focusTable };
  nodesLayer.innerHTML = nodes.map((n) => renderNode(n, hl)).join('');
  drawEdges();
}

function drawEdges() {
  edgesLayer.innerHTML = edges
    .map((r) => {
      const a = nodeByName.get(r.fromTable);
      const b = nodeByName.get(r.toTable);
      return a && b ? renderEdge(r, a, b) : '';
    })
    .join('');
  applyHover(hovered);
}

function applyTransform() {
  viewport.setAttribute('transform', `translate(${view.tx},${view.ty}) scale(${view.k})`);
}

function fitView() {
  const b = bounds(nodes);
  if (!b.w) return;
  const W = canvasEl.clientWidth;
  const H = canvasEl.clientHeight;
  // Leave room at the top for the zoom toolbar / banner.
  const top = banner ? 90 : 56;
  const k = Math.min(1.25, (W - 60) / b.w, (H - top - 30) / b.h);
  view.k = Math.max(0.05, k);
  view.tx = (W - b.w * view.k) / 2 - b.x * view.k;
  view.ty = top + (H - top - 30 - b.h * view.k) / 2 - b.y * view.k;
  applyTransform();
}

function centerOn(name: string) {
  const n = nodeByName.get(name);
  if (!n) return;
  const W = canvasEl.clientWidth;
  const H = canvasEl.clientHeight;
  view.k = Math.max(view.k, 0.8);
  view.tx = W / 2 - (n.box.x + n.box.w / 2) * view.k;
  view.ty = H / 2 - (n.box.y + n.box.h / 2) * view.k;
  applyTransform();
}

function zoomAt(factor: number, cx: number, cy: number) {
  const k = Math.min(4, Math.max(0.05, view.k * factor));
  const f = k / view.k;
  view.tx = cx - (cx - view.tx) * f;
  view.ty = cy - (cy - view.ty) * f;
  view.k = k;
  applyTransform();
}

// ---------------------------------------------------------------- hover focus
let hovered: string | null = null;
function applyHover(name: string | null) {
  hovered = name;
  svg.classList.toggle('focus', !!name);
  svg.querySelectorAll('.hi').forEach((el) => el.classList.remove('hi'));
  if (!name) return;
  const related = new Set([name]);
  edgesLayer.querySelectorAll<SVGGElement>('.edge').forEach((el) => {
    const f = el.dataset.from!;
    const t = el.dataset.to!;
    if (f === name || t === name) {
      el.classList.add('hi');
      related.add(f);
      related.add(t);
    }
  });
  nodesLayer.querySelectorAll<SVGGElement>('.node').forEach((el) => {
    if (related.has(el.dataset.table!)) el.classList.add('hi');
  });
}

// ---------------------------------------------------------------- sidebar
function renderHeader() {
  if (!schema) return;
  const tables = schema.tables.filter((t) => t.kind === 'table').length;
  const views = schema.tables.length - tables;
  const real = schema.relations.filter((r) => !r.inferred).length;
  const inferred = schema.relations.length - real;
  $('db-name').textContent = schema.database;
  $('db-meta').textContent = schema.server;
  $('db-stats').innerHTML =
    `<span>${tables} tables</span>${views ? `<span>${views} views</span>` : ''}` +
    `<span>${real} foreign keys</span><span>${inferred} inferred</span>`;
}

function renderList() {
  if (!schema) return;
  const list = schema.tables.filter((t) => (showViews || t.kind === 'table') && matchesSearch(t));
  $('table-list').innerHTML = list.length
    ? list
        .map(
          (t) => `<li class="${focusTable === t.name ? 'active' : ''}" data-table="${esc(t.name)}">
      <input type="checkbox" ${selected.has(t.name) ? 'checked' : ''} aria-label="Show ${esc(t.name)}">
      <span class="t-name${t.kind === 'view' ? ' view' : ''}" title="Click to locate">${esc(t.name)}</span>
      <span class="t-count">${t.columns.length}</span></li>`,
        )
        .join('')
    : `<li class="empty">No tables match "${esc(search)}"</li>`;
}

function renderDetails() {
  const el = $('details');
  const t = schema?.tables.find((x) => x.name === focusTable);
  if (!t || !schema) {
    el.hidden = true;
    return;
  }
  const outgoing = schema.relations.filter((r) => r.fromTable === t.name);
  const incoming = schema.relations.filter((r) => r.toTable === t.name && r.fromTable !== t.name);
  const rel = (r: Relation, dir: 'out' | 'in') =>
    `<li class="${r.inferred ? 'inferred' : ''}">${
      dir === 'out'
        ? `${esc(r.fromColumns.join(', '))} &rarr; <a data-goto="${esc(r.toTable)}">${esc(r.toTable)}</a>.${esc(r.toColumns.join(', '))}`
        : `<a data-goto="${esc(r.fromTable)}">${esc(r.fromTable)}</a>.${esc(r.fromColumns.join(', '))} &rarr; ${esc(r.toColumns.join(', '))}`
    }${r.inferred ? ' <em>inferred</em>' : ''}</li>`;
  el.hidden = false;
  el.innerHTML = `
    <div class="d-head"><strong>${esc(t.name)}</strong>
      <button class="btn btn-info btn-xs" id="d-close" title="Close details"><span class="ic">&#x2715;</span> Close</button></div>
    <div class="d-meta">${t.kind}${t.engine ? ` · ${esc(t.engine)}` : ''}${t.rowEstimate !== null ? ` · ${esc(formatRows(t.rowEstimate, t.engine))}` : ''}</div>
    ${t.comment ? `<p class="d-comment">${esc(t.comment)}</p>` : ''}
    <h4>References (${outgoing.length})</h4><ul>${outgoing.map((r) => rel(r, 'out')).join('') || '<li class="muted">none</li>'}</ul>
    <h4>Referenced by (${incoming.length})</h4><ul>${incoming.map((r) => rel(r, 'in')).join('') || '<li class="muted">none</li>'}</ul>
    <h4>Indexes (${t.indexes.length})</h4><ul>${
      t.indexes.map((i) => `<li>${esc(i.name)}${i.unique ? ' <em>unique</em>' : ''}: ${esc(i.columns.join(', '))}</li>`).join('') ||
      '<li class="muted">none</li>'
    }</ul>`;
}

function setFocus(name: string | null) {
  focusTable = name;
  draw();
  renderList();
  renderDetails();
}

function syncToggles() {
  $<HTMLInputElement>('opt-keys').checked = keysOnly;
  $<HTMLInputElement>('opt-inferred').checked = showInferred;
  $<HTMLInputElement>('opt-views').checked = showViews;
}

function changed(fit = true) {
  persist();
  renderList();
  renderDetails();
  void relayout(fit);
}

// ---------------------------------------------------------------- schema arrival
function onSchema(next: Schema, s: ViewSettings) {
  const key = `${next.server}/${next.database}`;
  const saved = vscode.getState();
  const sameDb = (schema && `${schema.server}/${schema.database}` === key) || saved?.database === key;
  const prevNames = new Set(schema?.tables.map((t) => t.name) ?? []);
  const hadSchema = schema !== null;
  settings = s;

  if (sameDb && (schema || saved)) {
    // Refresh: keep choices; newly created tables become visible.
    const keep = schema ? selected : new Set(saved!.selected);
    if (!schema && saved) {
      showViews = saved.showViews;
      showInferred = saved.showInferred;
      keysOnly = saved.keysOnly;
    }
    selected = new Set(next.tables.filter((t) => keep.has(t.name) || (prevNames.size && !prevNames.has(t.name))).map((t) => t.name));
    banner = '';
  } else {
    showViews = s.includeViews;
    showInferred = s.inferRelations;
    focusTable = null;
    search = '';
    $<HTMLInputElement>('search').value = '';
    const pool = next.tables.filter((t) => showViews || t.kind === 'table');
    if (pool.length > s.largeSchemaThreshold) {
      keysOnly = true;
      const related = new Set<string>();
      for (const r of next.relations) if (showInferred || !r.inferred) related.add(r.fromTable).add(r.toTable);
      const start = pool.filter((t) => related.has(t.name));
      if (start.length && start.length <= s.largeSchemaThreshold * 2) {
        selected = new Set(start.map((t) => t.name));
        banner = `Large schema (${pool.length} tables): showing the ${start.length} related tables, key columns only. Use search and the list to narrow it.`;
      } else {
        selected = new Set();
        banner = `Large schema (${pool.length} tables): pick tables from the list or search, then use Matches.`;
      }
    } else {
      keysOnly = false;
      selected = new Set(pool.map((t) => t.name));
      banner = '';
    }
  }
  schema = next;
  if (focusTable && !next.tables.some((t) => t.name === focusTable)) focusTable = null;
  syncToggles();
  renderHeader();
  showBanner();
  changed(!sameDb || !hadSchema);
}

// ---------------------------------------------------------------- export
async function doExport(format: 'svg' | 'png') {
  if (!nodes.length) {
    send({ type: 'notify', level: 'warn', message: 'Nothing to export - no tables are shown.' });
    return;
  }
  const area: Box = bounds(nodes);
  // Edge loops can stick out on the right; leave room.
  area.w += 60;
  const svgText = buildSvg(svg, area);
  if (format === 'svg') {
    send({ type: 'saveFile', format, data: svgText });
    return;
  }
  try {
    send({ type: 'saveFile', format, data: await buildPng(svgText, area) });
  } catch (e) {
    send({ type: 'notify', level: 'error', message: `PNG export failed: ${(e as Error).message}` });
  }
}

// ---------------------------------------------------------------- events
$('btn-refresh').onclick = () => send({ type: 'refresh' });
$('btn-switch').onclick = () => send({ type: 'switch' });
$('btn-svg').onclick = () => void doExport('svg');
$('btn-png').onclick = () => void doExport('png');
$('zoom-in').onclick = () => zoomAt(1.25, canvasEl.clientWidth / 2, canvasEl.clientHeight / 2);
$('zoom-out').onclick = () => zoomAt(0.8, canvasEl.clientWidth / 2, canvasEl.clientHeight / 2);
$('zoom-fit').onclick = () => fitView();
$('relayout').onclick = () => void relayout(true);

$('btn-all').onclick = () => {
  if (!schema) return;
  selected = new Set(schema.tables.map((t) => t.name));
  changed();
};
$('btn-none').onclick = () => {
  selected = new Set();
  changed();
};
$('btn-matches').onclick = () => {
  if (!schema) return;
  if (!search) {
    send({ type: 'notify', level: 'info', message: 'Type a search term first.' });
    return;
  }
  selected = new Set(schema.tables.filter(matchesSearch).map((t) => t.name));
  banner = '';
  showBanner();
  changed();
};
$('btn-neighbours').onclick = () => {
  if (!schema) return;
  const add = new Set(selected);
  for (const r of activeRelations()) {
    if (selected.has(r.fromTable)) add.add(r.toTable);
    if (selected.has(r.toTable)) add.add(r.fromTable);
  }
  selected = add;
  changed();
};

$('opt-keys').onchange = (e) => {
  keysOnly = (e.target as HTMLInputElement).checked;
  changed(false);
};
$('opt-inferred').onchange = (e) => {
  showInferred = (e.target as HTMLInputElement).checked;
  changed(false);
};
$('opt-views').onchange = (e) => {
  showViews = (e.target as HTMLInputElement).checked;
  if (showViews && schema) for (const t of schema.tables) if (t.kind === 'view') selected.add(t.name);
  changed(false);
};

let searchTimer: number | undefined;
$('search').oninput = (e) => {
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    search = (e.target as HTMLInputElement).value.trim().toLowerCase();
    renderList();
    draw();
  }, 120);
};
$('search').onkeydown = (e) => {
  if (e.key === 'Enter') $('btn-matches').click();
};

$('table-list').addEventListener('click', (e) => {
  const li = (e.target as HTMLElement).closest('li[data-table]') as HTMLElement | null;
  if (!li) return;
  const name = li.dataset.table!;
  if ((e.target as HTMLElement).matches('input[type=checkbox]')) {
    if ((e.target as HTMLInputElement).checked) selected.add(name);
    else selected.delete(name);
    changed(false);
    return;
  }
  if (!selected.has(name)) {
    selected.add(name);
    focusTable = name;
    persist();
    renderList();
    renderDetails();
    void relayout(false).then(() => centerOn(name));
    return;
  }
  setFocus(name);
  centerOn(name);
});

$('details').addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('#d-close')) {
    setFocus(null);
    return;
  }
  const go = t.closest('a[data-goto]') as HTMLElement | null;
  if (go) {
    const name = go.dataset.goto!;
    if (!selected.has(name)) {
      selected.add(name);
      focusTable = name;
      persist();
      renderList();
      renderDetails();
      void relayout(false).then(() => centerOn(name));
    } else {
      setFocus(name);
      centerOn(name);
    }
  }
});

// Pan, zoom, drag.
canvasEl.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const r = canvasEl.getBoundingClientRect();
    zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
  },
  { passive: false },
);

let drag: { mode: 'pan' | 'node'; x: number; y: number; moved: boolean; node?: NodeView; el?: SVGGElement } | null = null;

svg.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const el = (e.target as Element).closest('.node') as SVGGElement | null;
  const node = el ? nodeByName.get(el.dataset.table!) : undefined;
  drag = { mode: node ? 'node' : 'pan', x: e.clientX, y: e.clientY, moved: false, node, el: el ?? undefined };
  svg.setPointerCapture(e.pointerId);
  canvasEl.classList.add(node ? 'dragging-node' : 'panning');
});

svg.addEventListener('pointermove', (e) => {
  if (!drag) {
    const el = (e.target as Element).closest('.node') as SVGGElement | null;
    const name = el?.dataset.table ?? null;
    if (name !== hovered) applyHover(name);
    return;
  }
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
  drag.moved = true;
  drag.x = e.clientX;
  drag.y = e.clientY;
  if (drag.mode === 'pan') {
    view.tx += dx;
    view.ty += dy;
    applyTransform();
  } else if (drag.node && drag.el) {
    drag.node.box.x += dx / view.k;
    drag.node.box.y += dy / view.k;
    drag.el.setAttribute('transform', `translate(${drag.node.box.x},${drag.node.box.y})`);
    drawEdges();
  }
});

const endDrag = (e: PointerEvent) => {
  if (!drag) return;
  const d = drag;
  drag = null;
  canvasEl.classList.remove('dragging-node', 'panning');
  if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId);
  if (d.moved) return;
  if (d.node) setFocus(d.node.table.name === focusTable ? null : d.node.table.name);
  else if (focusTable) setFocus(null);
};
svg.addEventListener('pointerup', endDrag);
svg.addEventListener('pointercancel', endDrag);
svg.addEventListener('pointerleave', () => !drag && applyHover(null));

window.addEventListener('message', (e: MessageEvent<HostMessage>) => {
  const m = e.data;
  switch (m.type) {
    case 'loading':
      overlay(m.label);
      break;
    case 'error':
      overlay(m.message, 'error');
      break;
    case 'schema':
      onSchema(m.schema, m.settings);
      break;
    case 'export':
      void doExport(m.format);
      break;
  }
});

applyTransform();
send({ type: 'ready' });
