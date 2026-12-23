/**
 * Pantalla de inicio de TV: cabecera (marca, hora y fecha, accesos a Buscar / Ajustes / Listas), mosaicos grandes
 * navegables con el mando (TV en directo, Favoritos, Recientes, Guía, Listas, Gestión a distancia) y pie con la lista
 * activa y el código del aparato. Sin scroll; todo en rem. Atrás aquí no hace nada propio: main.ts pide la confirmación
 * de salida.
 */
import { ensureDevice, getDeviceNow, subscribeDevice } from '../device';
import { getAutoGuideState, getEpgInfo, loadEpg, subscribeEpg } from '../epg';
import { getActiveList, getAllChannels, getFavoriteChannels, getLists, getRecentChannels, subscribeState } from '../state';
import { formatHomeDate, updatedAgoText } from '../tvLogic';
import { brandWordmark } from './brand';
import { h, icon } from './dom';
import type { IconName } from './dom';
import { channelsLabel, countLabel, hasPage } from './shared';
import type { AppContext } from './shared';

export type LiveSection = 'all' | 'favorites' | 'recents' | 'search';

export interface HomeHooks {
  openLive(section: LiveSection): void;
}

export interface HomeView {
  readonly el: HTMLElement;
  focusDefault(): boolean;
  /** Devuelve el foco al último mosaico o acceso usado. */
  focusLast(): boolean;
  refresh(): void;
  destroy(): void;
}

interface Tile {
  id: string;
  el: HTMLButtonElement;
  sub: HTMLElement;
}

const CLOCK_MS = 15000;

export function createTvHome(app: AppContext, hooks: HomeHooks): HomeView {
  let destroyed = false;
  let lastKey = 'home:live';
  const tiles: { [id: string]: Tile } = {};

  /* ---------------- cabecera ---------------- */
  const stamp = h('div', { class: 'tv-home-stamp' });
  const tools = h('div', { class: 'tv-headtools' });
  const toolDefs: Array<{ id: string; label: string; ic: IconName; run: () => void }> = [{ id: 'search', label: 'Buscar', ic: 'search', run: () => hooks.openLive('search') }];
  if (hasPage('settings')) toolDefs.push({ id: 'settings', label: 'Ajustes', ic: 'settings', run: () => app.openPage('settings') });
  toolDefs.push({ id: 'lists', label: 'Listas', ic: 'list', run: () => app.openPage('lists') });
  for (let i = 0; i < toolDefs.length; i++) {
    const d = toolDefs[i];
    tools.appendChild(
      h(
        'button',
        { class: 'tv-hbtn', attrs: { type: 'button', 'data-focus-key': 'home:' + d.id }, on: { click: () => { lastKey = 'home:' + d.id; d.run(); } } },
        icon(d.ic, { size: 16 }),
        h('span', { class: 'tv-hbtn-label', text: d.label }),
      ),
    );
  }
  const head = h('header', { class: 'tv-head tv-home-head' }, h('div', { class: 'tv-brand' }, brandWordmark(18)), stamp, tools);

  /* ---------------- mosaicos ---------------- */
  function makeTile(id: string, ic: IconName, title: string, big: boolean, run: () => void): Tile {
    const sub = h('span', { class: 'tv-tile-sub' });
    const key = 'home:' + id;
    const el = h(
      'button',
      {
        class: 'tv-tile' + (big ? ' tv-tile-big' : ''),
        attrs: { type: 'button', 'data-focus-key': key },
        on: {
          click: () => {
            lastKey = key;
            run();
          },
        },
      },
      h('span', { class: 'tv-tile-ic' }, icon(ic, { size: big ? 48 : 28 })),
      h('span', { class: 'tv-tile-title', text: title }),
      sub,
    );
    const t: Tile = { id, el, sub };
    tiles[id] = t;
    return t;
  }

  const live = makeTile('live', 'tv', 'TV en directo', true, () => hooks.openLive('all'));
  const favs = makeTile('favorites', 'star', 'Favoritos', false, () => hooks.openLive('favorites'));
  const recents = makeTile('recents', 'history', 'Recientes', false, () => hooks.openLive('recents'));
  const guide = makeTile('guide', 'calendar', 'Guía', false, () => {
    if (!app.openPage('epg')) app.openPage('settings');
  });
  const lists = makeTile('lists', 'list', 'Listas', false, () => app.openPage('lists'));
  const remote = makeTile('remote', 'phone', 'Gestión a distancia', false, () => app.openPage('remote'));

  const cell = (t: Tile, cls: string): HTMLElement => h('div', { class: 'tv-cell ' + cls }, t.el);
  const rowA = h('div', { class: 'tv-home-row' }, cell(favs, 'tv-cell-2'), cell(recents, 'tv-cell-2'));
  const rowB = h('div', { class: 'tv-home-row' }, cell(guide, 'tv-cell-3'), cell(lists, 'tv-cell-3'), cell(remote, 'tv-cell-3'));
  const side = h('div', { class: 'tv-home-side' }, rowA, rowB);
  const main = h('main', { class: 'tv-home-main' }, h('div', { class: 'tv-home-bigcell' }, live.el), side);

  /* ---------------- pie ---------------- */
  const footList = h('span', { class: 'tv-home-footlist' });
  const footCode = h('span', { class: 'tv-home-footcode' });
  const foot = h('footer', { class: 'tv-home-foot', attrs: { role: 'note' } }, footList, footCode);

  const el = h('div', { class: 'tv-home' }, head, main, foot);

  /* ---------------- datos ---------------- */
  function setText(node: HTMLElement, t: string): void {
    if (node.textContent !== t) node.textContent = t;
  }

  function renderStamp(): void {
    setText(stamp, formatHomeDate(new Date()));
  }

  function renderDevice(): void {
    const d = getDeviceNow();
    setText(footCode, d ? 'Código del aparato: ' + d.id : '');
  }

  function render(): void {
    if (destroyed) return;
    const active = getActiveList();
    const total = getAllChannels().length;
    const nLists = getLists().length;
    setText(live.sub, channelsLabel(total));
    setText(favs.sub, channelsLabel(getFavoriteChannels().length));
    setText(recents.sub, channelsLabel(getRecentChannels().length));
    const info = getEpgInfo();
    setText(guide.sub, info.loaded ? countLabel(info.matched, 'canal con guía', 'canales con guía') : getAutoGuideState().running ? 'Descargando…' : 'Sin guía todavía');
    const ago = active ? updatedAgoText(active.updatedAt, Date.now()) : '';
    setText(lists.sub, ago || countLabel(nLists, 'lista', 'listas'));
    setText(remote.sub, 'Añade listas desde el móvil');
    setText(footList, active ? 'Lista activa: ' + active.name + ' · ' + channelsLabel(total) : 'Sin lista activa');
    renderDevice();
    renderStamp();
  }

  const unsub = subscribeState(() => render());
  const unsubEpg = subscribeEpg(() => render());
  const unsubDev = subscribeDevice(() => renderDevice());
  loadEpg().then(
    () => render(),
    () => undefined,
  );
  ensureDevice().then(
    () => renderDevice(),
    () => undefined,
  );
  const timer = window.setInterval(render, CLOCK_MS);

  function focusKey(key: string): boolean {
    const nodes = el.querySelectorAll('[data-focus-key]');
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i] as HTMLElement;
      if (n.getAttribute('data-focus-key') === key) {
        n.focus();
        return document.activeElement === n;
      }
    }
    return false;
  }

  render();

  return {
    el,
    focusDefault(): boolean {
      return focusKey('home:live');
    },
    focusLast(): boolean {
      return focusKey(lastKey) || focusKey('home:live');
    },
    refresh: render,
    destroy(): void {
      destroyed = true;
      window.clearInterval(timer);
      unsub();
      unsubEpg();
      unsubDev();
    },
  };
}
