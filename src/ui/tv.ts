/**
 * Shell de TV: dos pantallas dentro del mismo shell.
 *   - Inicio (tvHome.ts): cabecera, mosaicos grandes navegables con el mando y pie con la lista activa y el código.
 *   - «TV en directo» (tvLive.ts): categorías · canales · vista previa.
 * Atrás en «TV en directo» vuelve al inicio (y para la vista previa); Atrás en el inicio no se consume aquí: main.ts /
 * nativeBack.ts piden la confirmación de salida. La pantalla en directo se crea la primera vez que se entra y se
 * conserva (se oculta) al volver al inicio.
 */
import { h } from './dom';
import { registerShell } from './shared';
import type { AppContext, Shell } from './shared';
import { createTvHome } from './tvHome';
import type { LiveSection } from './tvHome';
import { createTvLive } from './tvLive';
import type { LiveView } from './tvLive';

export function createTvShell(app: AppContext): Shell {
  let destroyed = false;
  let live: LiveView | null = null;
  let inLive = false;

  const home = createTvHome(app, { openLive: (s) => showLive(s) });
  const el = h('div', { class: 'tv-root' }, home.el);

  function showLive(section: LiveSection): void {
    if (destroyed) return;
    if (!live) {
      live = createTvLive(app);
      el.appendChild(live.el);
    }
    inLive = true;
    home.el.classList.add('hidden');
    live.el.classList.remove('hidden');
    live.onShow();
    live.enter(section);
  }

  function showHome(): void {
    if (live) {
      live.leave();
      live.el.classList.add('hidden');
    }
    inLive = false;
    home.el.classList.remove('hidden');
    home.refresh();
    home.focusLast();
  }

  return {
    el,
    focusDefault(): boolean {
      if (inLive && live) return live.focusDefault();
      return home.focusDefault();
    },
    handleBack(): boolean {
      if (!inLive || !live) return false;
      if (live.handleBack()) return true;
      showHome();
      return true;
    },
    onShow(): void {
      if (inLive && live) live.onShow();
      else home.refresh();
    },
    destroy(): void {
      destroyed = true;
      if (live) live.destroy();
      live = null;
      home.destroy();
    },
  };
}

registerShell('tv', createTvShell);
