import { DIAGRAM_CSS, ERD_VARS } from './diagramCss';
import type { Box } from './layout';

const PAD = 30;
const MAX_SIDE = 16000;
const MAX_AREA = 120_000_000;

/** Standalone SVG of the diagram with theme colours resolved to literal values. */
export function buildSvg(live: SVGSVGElement, area: Box): string {
  const root = getComputedStyle(document.body);
  const vars = ERD_VARS.map((v) => `${v}: ${root.getPropertyValue(v).trim() || 'initial'};`).join(' ');
  const w = Math.ceil(area.w + PAD * 2);
  const h = Math.ceil(area.h + PAD * 2);

  const clone = live.cloneNode(true) as SVGSVGElement;
  clone.removeAttribute('class');
  clone.classList.add('erd-root');
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(w));
  clone.setAttribute('height', String(h));
  clone.setAttribute('viewBox', `0 0 ${w} ${h}`);
  clone.querySelectorAll('.hi').forEach((el) => el.classList.remove('hi'));
  clone.querySelectorAll('.selected').forEach((el) => el.classList.remove('selected'));
  clone.querySelector('#viewport')?.setAttribute('transform', `translate(${PAD - area.x},${PAD - area.y})`);

  const style = clone.querySelector('style');
  if (style) style.textContent = `svg { ${vars} }\n${DIAGRAM_CSS}`;
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', root.getPropertyValue('--erd-bg').trim() || '#ffffff');
  clone.insertBefore(bg, clone.querySelector('#viewport'));

  return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone);
}

/** Rasterises the standalone SVG at up to 2x, shrinking the scale for very large diagrams. */
export function buildPng(svg: string, area: Box): Promise<string> {
  const w = area.w + PAD * 2;
  const h = area.h + PAD * 2;
  const scale = Math.max(0.25, Math.min(2, MAX_SIDE / w, MAX_SIDE / h, Math.sqrt(MAX_AREA / (w * h))));
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(w * scale);
        canvas.height = Math.ceil(h * scale);
        const ctx = canvas.getContext('2d')!;
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/png'));
      } catch (e) {
        reject(e);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not rasterise the diagram'));
    };
    img.src = url;
  });
}
