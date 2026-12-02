/**
 * Marca de Tinta TV: una pantalla (marco de esquinas casi rectas) con una gota de tinta ocre en la esquina inferior derecha.
 * SVG creado por DOM (sin innerHTML ni atributo style: la CSP no los permite); los colores salen de CSS (.brand-frame, .brand-dot).
 * La geometría es la misma que genera scripts/gen-icons.mjs para los iconos.
 */
import { h } from './dom';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Nombre de la app tal como se muestra. */
export const APP_NAME = 'Tinta TV';

/** Lienzo 42 x 32: marco exterior completo, trazo de 4,25, gota de radio 5,25 en el cuadrante inferior derecho. */
export function brandMark(height: number, cls?: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 42 32');
  svg.setAttribute('width', String(Math.round((height * 42) / 32)));
  svg.setAttribute('height', String(height));
  svg.setAttribute('class', 'brand-mark' + (cls ? ' ' + cls : ''));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const frame = document.createElementNS(SVG_NS, 'rect');
  frame.setAttribute('class', 'brand-frame');
  frame.setAttribute('x', '2.125');
  frame.setAttribute('y', '2.125');
  frame.setAttribute('width', '37.75');
  frame.setAttribute('height', '27.75');
  frame.setAttribute('rx', '0.5');
  frame.setAttribute('fill', 'none');
  frame.setAttribute('stroke-width', '4.25');
  const dot = document.createElementNS(SVG_NS, 'circle');
  dot.setAttribute('class', 'brand-dot');
  dot.setAttribute('cx', '27');
  dot.setAttribute('cy', '19');
  dot.setAttribute('r', '5.25');
  svg.appendChild(frame);
  svg.appendChild(dot);
  return svg;
}

/** Marca + "Tinta TV" (system-ui, seminegrita). `height` es la altura de la marca en px. */
export function brandWordmark(height: number, cls?: string): HTMLSpanElement {
  return h('span', { class: 'brand' + (cls ? ' ' + cls : '') }, brandMark(height), h('span', { class: 'brand-name', text: APP_NAME }));
}
