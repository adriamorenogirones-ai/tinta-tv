/**
 * Pantalla de inicio de TV, pensada para llegar a algo que ver en una o dos pulsaciones:
 *   - Mosaicos: TV en directo, Seguir viendo (último canal y lo que dan ahora) y Guía.
 *   - Deportes para ti: solo las competiciones elegidas, en directo o por venir.
 *   - Tus canales: favoritos y, detrás, los últimos vistos.
 * Listas y Ajustes están en la cabecera. Sin scroll; todo en rem. Atrás aquí no hace nada propio: main.ts pide la
 * confirmación de salida.
 */
import { ensureDevice, getDeviceNow, subscribeDevice } from '../device';
import { getAutoGuideState, getEpgInfo, getNowNext, loadEpg, subscribeEpg } from '../epg';
import { progressFraction } from '../epgLogic';
import { loadEvents } from '../guideData';
import type { HomeEvent } from '../guideData';
import { expiryNotice, listProblem, subscribeListAuto } from '../listAuto';
import { getSettings, subscribe as subscribeSettings } from '../settings';
import { getActiveList, getAllChannels, getFavoriteChannels, getLastChannel, getRecentChannels, subscribeState } from '../state';
import { formatHomeDate } from '../tvLogic';
import type { Channel } from '../types';
import { versionKey } from '../versions';
import { brandWordmark } from './brand';
import { clear, h, icon } from './dom';
import type { IconName } from './dom';
import { createLogo, updateLogo } from './logo';
import { channelsLabel, countLabel, hasPage } from './shared';
import type { AppContext } from './shared';
import { eventCard } from './sportsView';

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

const CLOCK_MS = 15000;
const EVENTS_MS = 5 * 60000;
const MAX_CARDS = 4;
const MAX_CHANNELS = 7;

export function createTvHome(app: AppContext, hooks: HomeHooks): HomeView {
  let destroyed = false;
  let lastKey = 'home:live';
  let events: HomeEvent[] = [];
  let eventsAt = 0;
  let eventsTimer = 0;
  let eventsToken = 0;
  let lastToken = 0;

  /* ---------------- cabecera ---------------- */
  const stamp = h('div', { class: 'tv-home-stamp' });
  const tools = h('div', { class: 'tv-headtools' });
  const toolDefs: Array<{ id: string; label: string; ic: IconName; run: () => void }> = [{ id: 'search', label: 'Buscar', ic: 'search', run: () => hooks.openLive('search') }];
  toolDefs.push({ id: 'lists', label: 'Listas', ic: 'list', run: () => app.openPage('lists') });
  if (hasPage('settings')) toolDefs.push({ id: 'settings', label: 'Ajustes', ic: 'settings', run: () => app.openPage('settings') });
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
  function tile(id: string, lead: Element, title: HTMLElement, sub: HTMLElement, run: () => void, extra?: HTMLElement): HTMLButtonElement {
    const key = 'home:' + id;
    return h(
      'button',
      { class: 'tv-tile', attrs: { type: 'button', 'data-focus-key': key }, on: { click: () => { lastKey = key; run(); } } },
      h('span', { class: 'tv-tile-ic' }, lead),
      h('span', { class: 'tv-tile-text' }, title, sub, extra || null),
    );
  }
  const liveSub = h('span', { class: 'tv-tile-sub' });
  const liveTile = tile('live', icon('tv', { size: 40 }), h('span', { class: 'tv-tile-title', text: 'TV en directo' }), liveSub, () => hooks.openLive('all'));
  const lastLogo = createLogo('tv-tile-logo');
  const lastTitle = h('span', { class: 'tv-tile-title' });
  const lastSub = h('span', { class: 'tv-tile-sub' });
  const lastFill = h('span', { class: 'tv-tile-fill' });
  const lastBar = h('span', { class: 'tv-tile-bar hidden' }, lastFill);
  const lastTile = tile('last', lastLogo, lastTitle, lastSub, () => {
    const ch = getLastChannel();
    if (ch) app.openChannel(ch, getAllChannels());
  }, lastBar);
  const guideSub = h('span', { class: 'tv-tile-sub' });
  const guideTile = tile('guide', icon('calendar', { size: 40 }), h('span', { class: 'tv-tile-title', text: 'Guía' }), guideSub, () => app.openPage('guide'));
  const tiles = h('div', { class: 'tv-home-tiles' }, h('div', { class: 'tv-cell' }, liveTile), h('div', { class: 'tv-cell tv-cell-last' }, lastTile), h('div', { class: 'tv-cell' }, guideTile));

  /* ---------------- deportes ---------------- */
  const small = (id: string, label: string, run: () => void): HTMLButtonElement =>
    h('button', { class: 'tv-hbtn', attrs: { type: 'button', 'data-focus-key': 'home:' + id }, on: { click: () => { lastKey = 'home:' + id; run(); } } }, h('span', { class: 'tv-hbtn-label', text: label }));
  const allSports = small('sports', 'Ver todos', () => app.openPage('sports'));
  const pickSports = small('pick', 'Elegir deportes', () => app.openPage('sports-pick'));
  const cards = h('div', { class: 'tv-home-cards' });
  const sports = h('section', { class: 'tv-home-sec', attrs: { 'aria-label': 'Deportes para ti' } }, h('div', { class: 'tv-home-sechead' }, h('h2', { text: 'Deportes para ti' }), allSports, pickSports), cards);

  /* ---------------- tus canales ---------------- */
  const strip = h('div', { class: 'tv-home-strip' });
  const mine = h('section', { class: 'tv-home-sec tv-home-mine', attrs: { 'aria-label': 'Tus canales' } }, h('div', { class: 'tv-home-sechead' }, h('h2', { text: 'Tus canales' })), strip);

  /* ---------------- aviso y pie ---------------- */
  const notice = h('div', { class: 'tv-home-notice hidden', attrs: { role: 'status' } });
  const footList = h('span', { class: 'tv-home-footlist' });
  const footCode = h('span', { class: 'tv-home-footcode' });
  const foot = h('footer', { class: 'tv-home-foot', attrs: { role: 'note' } }, footList, footCode);
  const el = h('div', { class: 'tv-home' }, head, notice, tiles, sports, mine, foot);

  /* ---------------- datos ---------------- */
  function setText(node: HTMLElement, t: string): void {
    if (node.textContent !== t) node.textContent = t;
  }

  function renderDevice(): void {
    const d = getDeviceNow();
    setText(footCode, d ? 'Código del aparato: ' + d.id : '');
  }

  function renderLast(): void {
    const ch = getLastChannel();
    const hadFocus = document.activeElement === lastTile;
    (lastTile.parentNode as HTMLElement).classList.toggle('hidden', !ch);
    if (!ch) {
      if (hadFocus) liveTile.focus();
      return;
    }
    updateLogo(lastLogo, ch.name, ch.logo);
    setText(lastTitle, 'Seguir viendo');
    const tok = ++lastToken;
    getNowNext(ch).then(
      (nn) => {
        if (destroyed || tok !== lastToken) return;
        setText(lastSub, ch.name + (nn.now ? ' · ' + nn.now.title : ''));
        lastBar.classList.toggle('hidden', !nn.now);
        if (nn.now) lastFill.style.width = Math.round(progressFraction(nn.now, Date.now()) * 100) + '%';
      },
      () => setText(lastSub, ch.name),
    );
  }

  /** Favoritos y después los últimos vistos, una sola vez cada canal aunque tenga varias versiones. */
  function myChannels(): Channel[] {
    const src = getFavoriteChannels().concat(getRecentChannels());
    const seen: { [k: string]: true } = Object.create(null);
    const out: Channel[] = [];
    for (let i = 0; i < src.length && out.length < MAX_CHANNELS; i++) {
      const k = versionKey(src[i].name) || src[i].url;
      if (seen[k]) continue;
      seen[k] = true;
      out.push(src[i]);
    }
    return out;
  }

  let stripSig = '';
  function renderStrip(): void {
    const list = myChannels();
    mine.classList.toggle('hidden', list.length === 0);
    const sig = list.map((c) => c.url + c.name + c.logo).join('|');
    if (sig === stripSig) return;
    stripSig = sig;
    keepFocus(strip, () => {
      clear(strip);
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        const key = 'home:ch:' + c.url;
        const logo = createLogo();
        updateLogo(logo, c.name, c.logo);
        const b = h(
          'button',
          { class: 'tv-chtile', attrs: { type: 'button', 'data-focus-key': key }, on: { click: () => { lastKey = key; app.openChannel(c, getAllChannels()); } } },
          logo,
          h('span', { class: 'tv-chtile-name', text: c.name.replace(/^ES\s*[-|:]\s*/, '') }),
        );
        strip.appendChild(h('div', { class: 'tv-chcell' }, b));
      }
    });
  }

  function keepFocus(box: HTMLElement, fn: () => void): void {
    const ae = document.activeElement as HTMLElement | null;
    const key = ae && box.contains(ae) ? ae.getAttribute('data-focus-key') : null;
    fn();
    if (key && !focusKey(key)) {
      const b = box.querySelector('button') as HTMLElement | null;
      (b || liveTile).focus();
    }
  }

  let cardSig = '';
  function renderEvents(): void {
    const now = Date.now();
    const evs = events.filter((e) => e.stop > now);
    const chosen = getSettings().sports.length > 0;
    allSports.classList.toggle('hidden', evs.length <= MAX_CARDS);
    setText(allSports.firstChild as HTMLElement, 'Ver todos (' + evs.length + ')');
    const sig = (chosen ? '1' : '0') + (eventsAt > 0 ? '1' : '0') + new Date(now).getDate() + evs.slice(0, MAX_CARDS).map((e) => e.title + e.start + (e.start <= now) + e.channel.url).join('|');
    if (sig === cardSig) return;
    cardSig = sig;
    keepFocus(cards, () => {
      clear(cards);
      if (evs.length === 0) {
        cards.appendChild(
          h('p', {
            class: 'tv-home-hint muted',
            text: !chosen
              ? 'Marca tus competiciones en «Elegir deportes» y aquí verás sus partidos en directo y los próximos.'
              : eventsAt === 0
                ? 'Buscando partidos…'
                : 'No hay directos de lo que has elegido en los próximos días.',
          }),
        );
        return;
      }
      for (let i = 0; i < evs.length && i < MAX_CARDS; i++) {
        const key = 'home:ev:' + evs[i].start + evs[i].title;
        cards.appendChild(h('div', { class: 'tv-evcell' }, eventCard(app, evs[i], key, () => { lastKey = key; })));
      }
    });
  }

  function loadSports(): void {
    window.clearTimeout(eventsTimer);
    eventsTimer = window.setTimeout(() => {
      const tok = ++eventsToken;
      loadEvents().then(
        (evs) => {
          if (destroyed || tok !== eventsToken) return;
          events = evs;
          eventsAt = Date.now();
          renderEvents();
        },
        () => undefined,
      );
    }, 300);
  }

  function render(): void {
    if (destroyed) return;
    const active = getActiveList();
    const total = getAllChannels().length;
    setText(stamp, formatHomeDate(new Date()));
    setText(liveSub, channelsLabel(total));
    const info = getEpgInfo();
    setText(guideSub, info.loaded ? 'Qué dan ahora y luego' : getAutoGuideState().running ? 'Descargando…' : 'Sin guía todavía');
    const favs = getFavoriteChannels().length;
    setText(footList, active ? 'Lista: ' + active.name + ' · ' + channelsLabel(total) + (favs ? ' · ' + countLabel(favs, 'favorito', 'favoritos') : '') : 'Sin lista activa');
    const problem = active ? listProblem(active.id) : '';
    const warn = expiryNotice(active, Date.now()) || (/caducad|desactivad|contraseña/.test(problem) ? problem : '');
    setText(notice, warn);
    notice.classList.toggle('hidden', warn === '');
    renderDevice();
    renderLast();
    renderStrip();
    renderEvents();
    if (eventsAt === 0 || Date.now() - eventsAt > EVENTS_MS) {
      if (eventsAt > 0) eventsAt = Date.now();
      loadSports();
    }
  }

  const offs = [
    subscribeState((ev) => {
      if (ev === 'active') eventsAt = 0;
      render();
    }),
    subscribeEpg(() => {
      loadSports();
      render();
    }),
    subscribeSettings((s, prev) => {
      if (s.sports.join() === prev.sports.join() && s.sportsReplays === prev.sportsReplays) return;
      events = [];
      eventsAt = 0;
      loadSports();
      renderEvents();
    }),
    subscribeDevice(() => renderDevice()),
    subscribeListAuto(() => render()),
  ];
  loadEpg().then(
    () => render(),
    () => undefined,
  );
  ensureDevice().then(
    () => renderDevice(),
    () => undefined,
  );
  const timer = window.setInterval(() => {
    if (!app.isPlayerOpen() && el.getClientRects().length > 0) render();
  }, CLOCK_MS);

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
      window.clearTimeout(eventsTimer);
      offs.forEach((f) => f());
    },
  };
}
