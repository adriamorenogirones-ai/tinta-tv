/**
 * Marca de Tinta TV: una gota de tinta naranja con el símbolo de reproducir recortado.
 * SVG creado por DOM (sin innerHTML ni atributo style: la CSP no los permite); el color sale de CSS (.brand-mark).
 * La geometría es la misma que genera scripts/gen-icons.mjs para los iconos.
 */
import { h } from './dom';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Nombre de la app tal como se muestra. */
export const APP_NAME = 'Tinta TV';

const MARK = 'M261.7 78.3C261.7 78.3 390 206.7 390 304C390 378 330 438 256 438C182 438 122 378 122 304C122 206.7 250.3 78.3 250.3 78.3Q256 72.6 261.7 78.3ZM214 252L214 356Q214 377.2 232.2 366.3L318.2 314.3Q335.2 304 318.2 293.7L232.2 241.7Q214 230.8 214 252Z';

/** La gota sola: lienzo ajustado a su contorno (276 x 372). */
export function brandMark(height: number): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '118 70 276 372');
  svg.setAttribute('width', String(Math.round((height * 276) / 372)));
  svg.setAttribute('height', String(height));
  svg.setAttribute('class', 'brand-mark');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const drop = document.createElementNS(SVG_NS, 'path');
  drop.setAttribute('fill-rule', 'evenodd');
  drop.setAttribute('d', MARK);
  svg.appendChild(drop);
  return svg;
}

/** Marca + "Tinta TV" (Figtree seminegrita). `height` es la altura de la marca en px. */
export function brandWordmark(height: number, cls?: string): HTMLSpanElement {
  return h('span', { class: 'brand' + (cls ? ' ' + cls : '') }, brandMark(height), h('span', { class: 'brand-name', text: APP_NAME }));
}
