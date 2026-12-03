/**
 * Styles for the SVG diagram itself. Embedded in the SVG (not the page) so an exported
 * SVG renders identically; the --erd-* variables are resolved to literal values on export.
 */
export const ERD_VARS = [
  '--erd-bg',
  '--erd-node-bg',
  '--erd-node-border',
  '--erd-head-bg',
  '--erd-head-fg',
  '--erd-fg',
  '--erd-muted',
  '--erd-pk',
  '--erd-fk',
  '--erd-edge',
  '--erd-edge-inferred',
  '--erd-accent',
  '--erd-match',
  '--erd-font',
  '--erd-mono',
] as const;

export const DIAGRAM_CSS = `
.erd-root { font-family: var(--erd-font); font-size: 12px; }
.node-bg { fill: var(--erd-node-bg); stroke: var(--erd-node-border); stroke-width: 1; }
.node-head { fill: var(--erd-head-bg); }
.node.view .node-head { fill: var(--erd-muted); }
.node.view .node-bg { stroke-dasharray: 4 3; }
.node-title { fill: var(--erd-head-fg); font-weight: 600; font-size: 12.5px; }
.node-count { fill: var(--erd-head-fg); opacity: .8; font-size: 10.5px; }
.col-bg { fill: transparent; }
.col:hover .col-bg { fill: var(--erd-accent); fill-opacity: .12; }
.col-name { fill: var(--erd-fg); }
.col.pk .col-name { font-weight: 600; }
.col-type { fill: var(--erd-muted); font-family: var(--erd-mono); font-size: 11px; }
.col-null { fill: var(--erd-muted); font-size: 10px; }
.col-badge { font-size: 8.5px; font-weight: 700; letter-spacing: .3px; }
.col-badge.pk { fill: var(--erd-pk); }
.col-badge.fk { fill: var(--erd-fk); }
.col-badge.uq { fill: var(--erd-muted); }
.col.match .col-bg { fill: var(--erd-match); fill-opacity: .25; }
.node.match .node-bg { stroke: var(--erd-match); stroke-width: 2.5; }
.node.selected .node-bg { stroke: var(--erd-accent); stroke-width: 2.5; }
.edge path, .edge circle { fill: none; stroke: var(--erd-edge); stroke-width: 1.4; }
.edge .deco-circle { fill: var(--erd-node-bg); }
.edge.inferred path, .edge.inferred circle { stroke: var(--erd-edge-inferred); }
.edge.inferred path.line { stroke-dasharray: 5 4; }
.edge.hi path, .edge.hi circle { stroke: var(--erd-accent); stroke-width: 2.2; }
.focus .node:not(.hi) { opacity: .3; }
.focus .edge:not(.hi) { opacity: .1; }
.node { cursor: grab; }
`;
