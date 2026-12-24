/**
 * Pantalla de inicio (en la tele y, recolocada por CSS, en la pestaña Inicio del móvil): menú a la izquierda, los partidos de las competiciones elegidas en grande a la derecha y,
 * abajo, la lista en uso y lo que se estaba viendo. Sin scroll vertical; todo en rem. Atrás aquí no hace nada propio:
 * main.ts pide la confirmación de salida.
 */
import { getNowNext, loadEpg, subscribeEpg } from '../epg';
import { loadEvents } from '../guideData';
import type { HomeEvent } from '../guideData';
import { expiryNotice, listProblem, shortDate, subscribeListAuto } from '../listAuto';
import { getSettings, subscribe as subscribeSettings } from '../settings';
import { getActiveList, getAllChannels, getFavoriteChannels, getLastChannel, getRecentChannels, subscribeState } from '../state';
import type { Channel } from '../types';
import { versionKey } from '../versions';
import { continueList, hasVod, posterUrl, subscribeVod } from '../vod';
import { brandWordmark } from './brand';
import { clear, h, icon } from './dom';
import type { IconName } from './dom';
import { createLogo, updateLogo } from './logo';
import { channelsLabel, formatClock } from './shared';
import type { AppContext } from './shared';
import { dayStart, todayEvents } from '../sports';
import { eventCard } from './sportsCard';
import { openVod } from './vodView';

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
/** En la tele no hay que desplazarse: lo que no cabe está en Deportes. En el móvil sale todo lo de hoy. */
const MAX_TV = 4;
const MAX_MOBILE = 30;
const MAX_CONT = 3;
const DAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export function createTvHome(app: AppContext, hooks: HomeHooks): HomeView {
  let destroyed = false;
  let lastKey = 'home:live';
  let events: HomeEvent[] = [];
  let eventsAt = 0;
  let eventsTimer = 0;
  let eventsToken = 0;

  /* ---------------- cabecera ---------------- */
  const weekday = h('span');
  const date = h('span');
  const clock = h('div', { class: 'home-clock' });
  const head = h('header', { class: 'home-head' }, h('h2', { class: 'home-h', text: 'Deportes de hoy' }), h('div', { class: 'home-date' }, weekday, date), clock);

  /* ---------------- menú ---------------- */
  function item(id: string, label: string, ic: IconName, run: () => void): HTMLButtonElement {
    const key = 'home:' + id;
    return h('button', { class: 'home-item', attrs: { type: 'button', 'data-focus-key': key }, on: { click: () => { lastKey = key; run(); } } }, icon(ic), h('span', { text: label }));
  }
  const liveBtn = item('live', 'TV en directo', 'tv', () => hooks.openLive('all'));
  const moviesBtn = item('movies', 'Películas', 'film', () => app.openPage('movies'));
  const seriesBtn = item('series', 'Series', 'series', () => app.openPage('series'));
  const menu = h(
    'nav',
    { class: 'home-menu', attrs: { 'aria-label': 'Menú' } },
    liveBtn,
    moviesBtn,
    seriesBtn,
    item('guide', 'Guía', 'calendar', () => app.openPage('guide')),
    item('lists', 'Listas', 'list', () => app.openPage('lists')),
    item('settings', 'Ajustes', 'settings', () => app.openPage('settings')),
  );

  /* ---------------- partidos ---------------- */
  const cards = h('div', { class: 'home-cards' });
  const panel = h('section', { class: 'home-panel', attrs: { 'aria-label': 'Partidos y pruebas de hoy' } }, cards);

  /* ---------------- pie: cuenta y «seguir viendo» ---------------- */
  const listText = h('span', { class: 'home-pill-text' });
  const statusText = h('span', { class: 'home-pill-text' });
  const status = h('div', { class: 'home-pill home-pill-ok', attrs: { role: 'status' } }, icon('check'), statusText);
  const conts = h('div', { class: 'home-conts', attrs: { role: 'group', 'aria-label': 'Seguir viendo' } });
  const contsTitle = h('h2', { class: 'home-h2', text: 'Seguir viendo' });
  const side = h('div', { class: 'home-side' }, brandWordmark(24), menu, h('div', { class: 'home-acc' }, h('div', { class: 'home-pill' }, icon('list'), listText), status));
  const el = h('div', { class: 'home' }, side, h('div', { class: 'home-body' }, head, panel, contsTitle, conts));

  /* ---------------- datos ---------------- */
  function setText(node: HTMLElement, t: string): void {
    if (node.textContent !== t) node.textContent = t;
  }

  function keepFocus(box: HTMLElement, fn: () => void): void {
    const ae = document.activeElement as HTMLElement | null;
    const key = ae && box.contains(ae) ? ae.getAttribute('data-focus-key') : null;
    fn();
    if (key && !focusKey(key)) {
      const b = box.querySelector('button') as HTMLElement | null;
      (b || liveBtn).focus();
    }
  }

  /** El último canal, las películas y series a medias y, si queda sitio, favoritos y recientes. */
  let contSig = '';
  function renderContinue(): void {
    const active = getActiveList();
    const vod = active ? continueList(active.id).slice(0, MAX_CONT - 1) : [];
    const last = getLastChannel();
    const src = (last ? [last] : []).concat(getFavoriteChannels(), getRecentChannels());
    const seen: { [k: string]: true } = Object.create(null);
    const chans: Channel[] = [];
    for (let i = 0; i < src.length && chans.length + vod.length < MAX_CONT; i++) {
      const k = versionKey(src[i].name) || src[i].url;
      if (seen[k]) continue;
      seen[k] = true;
      chans.push(src[i]);
    }
    const sig = chans.map((c) => c.url + c.name + c.logo).join('|') + '#' + vod.map((w) => w.id + w.at).join('|');
    if (sig !== contSig) {
      contSig = sig;
      keepFocus(conts, () => {
        clear(conts);
        const add = (key: string, lead: HTMLElement, title: string, sub: string, run: () => void): void => {
          conts.appendChild(
            h(
              'button',
              { class: 'home-cont', attrs: { type: 'button', 'data-focus-key': key, 'data-title': title }, on: { click: () => { lastKey = key; run(); } } },
              lead,
              h('span', { class: 'home-cont-text' }, h('span', { class: 'home-cont-t', text: title }), h('span', { class: 'home-cont-s', text: sub })),
            ),
          );
        };
        const channel = (c: Channel): void => {
          const logo = createLogo();
          updateLogo(logo, c.name, c.logo);
          add('home:ch:' + c.url, logo, c.name.replace(/^ES\s*[-|:]\s*/, ''), '', () => app.openChannel(c, getAllChannels()));
        };
        if (chans.length) channel(chans[0]);
        vod.forEach((w) => {
          const img = h('img', { class: 'home-cont-poster', attrs: { alt: '', referrerpolicy: 'no-referrer', src: w.poster ? posterUrl(w.poster, 'w342') : null } });
          const p = w.pos[w.kind === 'movie' ? w.id : w.last];
          const left = p ? Math.round((p[1] - p[0]) / 60) : 0;
          const sub = w.kind === 'series' ? w.lastLabel : left > 0 ? 'Quedan ' + left + ' min' : '';
          add('home:vod:' + w.kind + w.id, img, w.title, sub, () => openVod(app, w));
        });
        chans.slice(1).forEach(channel);
      });
    }
    // Qué dan ahora en cada canal.
    const nodes = conts.querySelectorAll('button');
    chans.forEach((c) => {
      getNowNext(c).then(
        (nn) => {
          if (destroyed) return;
          for (let i = 0; i < nodes.length; i++) {
            if (nodes[i].getAttribute('data-focus-key') !== 'home:ch:' + c.url) continue;
            setText(nodes[i].querySelector('.home-cont-s') as HTMLElement, nn.now ? nn.now.title : 'Canal');
          }
        },
        () => undefined,
      );
    });
  }

  let cardSig = '';
  function renderEvents(): void {
    const now = Date.now();
    const evs = todayEvents(events, now);
    const max = app.mode() === 'tv' ? MAX_TV : MAX_MOBILE;
    const chosen = getSettings().sports.length > 0;
    const sig = (chosen ? '1' : '0') + (eventsAt > 0 ? '1' : '0') + new Date(now).getDate() + '/' + evs.length + evs.slice(0, max).map((e) => e.title + e.start + (e.start <= now) + (e.stop <= now) + e.channel.url).join('|');
    if (sig === cardSig) return;
    cardSig = sig;
    keepFocus(cards, () => {
      clear(cards);
      cards.classList.toggle('is-empty', evs.length === 0);
      const more = (id: string, label: string, page: string): HTMLElement =>
        h('button', { class: 'btn home-more', text: label, attrs: { type: 'button', 'data-focus-key': 'home:' + id }, on: { click: () => { lastKey = 'home:' + id; app.openPage(page); } } });
      if (evs.length === 0) {
        const text = !chosen ? 'Elige tus competiciones y aquí verás sus partidos.' : eventsAt === 0 ? 'Buscando partidos…' : 'Hoy no hay nada de lo que has elegido.';
        cards.appendChild(h('div', { class: 'home-hint' }, h('p', { text }), !chosen ? more('pick', 'Elegir deportes', 'sports-pick') : eventsAt === 0 ? null : more('sports', 'Ver próximos días', 'sports')));
        return;
      }
      const lines = h('div', { class: 'home-lines' });
      for (let i = 0; i < evs.length && i < max; i++) {
        const key = 'home:ev:' + evs[i].start + evs[i].title;
        (i === 0 ? cards : lines).appendChild(eventCard(app, evs[i], key, () => { lastKey = key; }, i === 0 ? 'hero' : 'line'));
      }
      cards.appendChild(lines);
      lines.appendChild(more('sports', evs.length > max ? 'Ver los ' + evs.length + ' de hoy' : 'Ver deportes', 'sports'));
    });
  }

  function loadSports(): void {
    window.clearTimeout(eventsTimer);
    eventsTimer = window.setTimeout(() => {
      const tok = ++eventsToken;
      loadEvents(dayStart(Date.now())).then(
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
    const now = new Date();
    setText(weekday, DAYS[now.getDay()] + ', ');
    setText(date, now.getDate() + ' ' + MONTHS[now.getMonth()]);
    setText(clock, formatClock(now));
    const vod = hasVod(active);
    if (!vod && (document.activeElement === moviesBtn || document.activeElement === seriesBtn)) liveBtn.focus();
    moviesBtn.classList.toggle('hidden', !vod);
    seriesBtn.classList.toggle('hidden', !vod);
    setText(listText, active ? active.name : 'Sin lista');
    const problem = active ? listProblem(active.id) : '';
    const warn = expiryNotice(active, Date.now()) || (/caducad|desactivad|contraseña/.test(problem) ? problem : '');
    const until = active && active.account && active.account.expiresAt > 0 ? 'Activa hasta el ' + shortDate(active.account.expiresAt) : channelsLabel(getAllChannels().length);
    setText(statusText, warn || until);
    status.classList.toggle('home-pill-warn', warn !== '');
    renderContinue();
    contsTitle.classList.toggle('hidden', !conts.firstChild);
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
    subscribeListAuto(() => render()),
    subscribeVod(() => render()),
  ];
  loadEpg().then(
    () => render(),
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
