/**
 * Control de orden visible (Nombre / Grupo / Último visto) para TV y móvil. Tres botones tipo radio; el orden se
 * guarda en ajustes (settings.sort) a través de `set`. Se repinta con update() cuando cambia el estado.
 */
import type { SortSetting } from '../types';
import { h } from './dom';

export interface SortBarOptions {
  get(): SortSetting;
  set(mode: SortSetting): void;
  /** Prefijo de data-focus-key de los botones (para restaurar el foco). */
  keyPrefix: string;
}

export interface SortBar {
  readonly el: HTMLElement;
  update(): void;
}

const MODES: Array<{ id: SortSetting; label: string }> = [
  { id: 'name', label: 'Nombre' },
  { id: 'group', label: 'Grupo' },
  { id: 'recent', label: 'Último visto' },
];

export function createSortBar(opts: SortBarOptions): SortBar {
  const btns: { [id: string]: HTMLButtonElement } = {};
  const el = h('div', { class: 'sortbar hidden', attrs: { role: 'radiogroup', 'aria-label': 'Ordenar canales por' } }, h('span', { class: 'sortbar-label', text: 'Orden' }));
  for (let i = 0; i < MODES.length; i++) {
    const m = MODES[i];
    const b = h('button', {
      class: 'sortbar-btn',
      text: m.label,
      attrs: { type: 'button', role: 'radio', 'aria-checked': 'false', 'data-focus-key': opts.keyPrefix + ':' + m.id },
      on: { click: () => opts.set(m.id) },
    });
    btns[m.id] = b;
    el.appendChild(b);
  }
  function update(): void {
    const cur = opts.get();
    for (const id in btns) {
      const on = id === cur;
      btns[id].classList.toggle('is-active', on);
      btns[id].setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }
  update();
  return { el, update };
}
