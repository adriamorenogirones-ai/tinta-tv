/**
 * «TV en directo»: pantalla de canales en tres columnas, sin scroll de página.
 *   1. Categorías: Todos, Favoritos, Recientes, Buscar y los grupos, cada una con su número de canales.
 *   2. Canales de la categoría elegida (lista virtual): número, logo, nombre y marca de favorito.
 *   3. Arriba, qué hace cada tecla en ese momento; debajo la vista previa, el canal enfocado con lo que da ahora y su
 *      programación, y a la derecha la fecha, la hora y los días de guía disponibles.
 *
 * Mando: ← → cambian de columna, ↑ ↓ se mueven dentro de ella. Al enfocar una categoría (parada de ~0,2 s) la columna
 * central se filtra sola; Intro o → en una categoría pasan a sus canales. Intro en un canal lo reproduce en la VISTA
 * PREVIA (un único motor de vídeo); Intro otra vez sobre el mismo canal, o Intro sobre la vista previa, lo pasa a pantalla
 * completa REUTILIZANDO el mismo <video> y el mismo motor (no vuelve a cargar la emisión). Al cerrar el reproductor
 * el motor vuelve a la vista previa y el foco a la fila del canal. ↑ ↓ en la lista solo mueven el foco: el vídeo no
 * cambia hasta pulsar Intro. Mantener OK (o Menú) marca/desmarca el favorito o abre las acciones de un grupo. Atrás vuelve al inicio
 * (y para la vista previa); antes cierra la vista de grupos ocultos o borra el texto de la casilla de categorías.
 */
import type { Channel, EpgProgramme, PlayerState } from '../types';
import { mapKey, pickNeighbor } from '../nav';
import { createPlayer } from '../player';
import { versionCount } from '../versionStore';
import { versionKey } from '../versions';
import { onSleep } from './sleepTimer';
import { createVersionGuard } from './versionGuard';
import type { VersionGuard } from './versionGuard';
import { openVersions } from './versionsView';
import type { Player } from '../player';
import { getSettings } from '../settings';
import { getChannelGuide, subscribeEpg } from '../epg';
import { findNowNext, formatHm, formatRange, guideDays, progressFraction } from '../epgLogic';
import type { GuideDay } from '../epgLogic';
import { filterCategories } from '../tvLogic';
import { AUTOPLAY_MESSAGE } from '../playerLogic';
import {
  getActiveList,
  getAllChannels,
  getFavoriteChannels,
  getGroupChannels,
  getGroups,
  getHiddenGroups,
  getLastChannel,
  getListOrderChannels,
  getRecentChannels,
  getSort,
  isCurrentChannel,
  isFavorite,
  isGroupHidden,
  loadHiddenGroupChannels,
  recordPlayed,
  searchChannels,
  subscribeState,
  toggleFavorite,
} from '../state';
import { clear, h, icon } from './dom';
import { createLogo, updateLogo } from './logo';
import { hasToastAction } from './toast';
import { createHold } from '../hold';
import { createVirtualList } from './virtualList';
import type { VirtualList, VirtualRenderer } from './virtualList';
import {
  channelOfRow,
  channelsLabel,
  createLiveRowRenderer,
  emptyState,
  formatClock,
  formatInt,
  groupLabel,
  registerKeyHook,
  remPitch,
} from './shared';
import type { AppContext, EngineLoan, Shell } from './shared';
import { openProgramme } from './programme';
import type { LiveSection } from './tvHome';
import { openImportPage } from './importView';
import { openGroupActions, openGroupsManager } from './groupsView';

type Section = 'all' | 'favorites' | 'recents' | 'group' | 'search';

/** Entrada de la columna de categorías. */
interface CatItem {
  kind: 'all' | 'favorites' | 'recents' | 'search' | 'group';
  /** Valor real de Channel.group para `kind === 'group'` ('' = sin grupo). */
  name: string;
  label: string;
  count: number;
}

/** Altura de paso (fila + aire para el foco) en rem: la interfaz escala con el viewport, no hay píxeles fijos. */
const CHAN_PITCH_REM = 2.95;
const CAT_PITCH_REM = 2.6;
/** Con más grupos que esto sale la casilla para filtrarlos. */
const MANY_GROUPS = 30;
const SEARCH_DEBOUNCE = 200;
const SELECT_DELAY = 200;
const DETAIL_DELAY = 70;
const CLOCK_MS = 15000;
const DAY_NAMES = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

function isMenuKey(ev: KeyboardEvent): boolean {
  return ev.key === 'ContextMenu' || ev.key === 'Menu' || (ev.keyCode === 82 && ev.key !== 'r' && ev.key !== 'R');
}

interface Preview {
  video: HTMLVideoElement;
  player: Player;
  channel: Channel | null;
  recorded: boolean;
  guard: VersionGuard;
  /** true mientras el reproductor a pantalla completa tiene el motor prestado. */
  loaned: boolean;
}

/** Pantalla «TV en directo»: un Shell más lo que necesita el router de tv.ts. */
export interface LiveView extends Shell {
  /** Se muestra la pantalla: abre la sección pedida y da el foco. */
  enter(section: LiveSection): void;
  /** Se sale de la pantalla (vuelta al inicio): para la vista previa. */
  leave(): void;
}

function sameChannel(a: Channel | null, b: Channel | null): boolean {
  return !!a && !!b && (a === b || (a.url === b.url && a.listId === b.listId));
}

export function createTvLive(app: AppContext): LiveView {
  let destroyed = false;
  let section: Section = 'all';
  let group = '';
  let query = '';
  let results: Channel[] = [];
  let searchTimer = 0;
  let selectTimer = 0;
  let detailTimer = 0;
  let resizeTimer = 0;
  let lastAll: Channel[] = [];
  /** Última categoría elegida antes de abrir la búsqueda (a ella se vuelve con ←). */
  let lastCat = 0;
  /** Vista "Grupos ocultos": lista los grupos ocultos y, al elegir uno, sus canales (leídos de la base solo entonces). */
  let hiddenView = false;
  let hiddenChannels: Channel[] = [];
  let hiddenToken = 0;
  let detailCh: Channel | null = null;
  let detailToken = 0;
  let lastChanIdx = 0;
  /** Texto de la casilla «Buscar en categorías». */
  let catQuery = '';
  let catSearchTimer = 0;
  /** Vista previa: el único motor de vídeo de esta pantalla (null = no se ha usado aún). */
  let pv: Preview | null = null;
  let pvList: Channel[] = [];
  let pvActiveId = (getActiveList() || { id: '' }).id;

  /* ---------------- columna 1: categorías ---------------- */
  const catEl = h('div', { class: 'tv-catlist', attrs: { 'aria-label': 'Categorías' } });
  const title = h('h1', { class: 'tv-h1' });
  const sub = h('p', { class: 'tv-sub muted' });
  const titleBox = h('div', { class: 'tv-title' }, icon('apps', { size: 24 }), h('div', { class: 'tv-titletext' }, title, sub));
  const catSearch = h('input', {
    class: 'input',
    attrs: { type: 'text', placeholder: 'Buscar en categorías', 'aria-label': 'Buscar en categorías', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', 'data-focus-key': 'cat-search' },
  });
  const catSearchBox = h('div', { class: 'tv-catsearch' }, catSearch);
  const catNone = h('p', { class: 'tv-catnone muted hidden', text: 'Ninguna categoría coincide.' });
  const catsCol = h('nav', { class: 'tv-cats', attrs: { 'data-focus-zone': 'cats', 'aria-label': 'Categorías' } }, titleBox, catSearchBox, catEl, catNone);

  /* ---------------- columna 2: canales ---------------- */
  const searchInput = h('input', {
    class: 'input',
    attrs: { type: 'text', placeholder: 'Buscar por nombre o grupo…', 'aria-label': 'Buscar canales', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', 'data-focus-key': 'search-input' },
  });
  const searchBox = h('div', { class: 'tv-search hidden' }, searchInput);
  const chEl = h('div', { class: 'tv-list hidden', attrs: { 'aria-label': 'Canales' } });
  const emptyHost = h('div', { class: 'tv-empty hidden' });
  const stage = h('div', { class: 'tv-stage' }, chEl, emptyHost);
  const chansCol = h('main', { class: 'tv-chans', attrs: { 'data-focus-zone': 'chans' } }, searchBox, stage);

  /* ---------------- columna 3: vista previa + detalle ---------------- */
  const pvStatus = h('div', { class: 'tv-pv-status hidden', attrs: { role: 'status' } });
  const pvLabel = h('div', { class: 'tv-pv-label hidden' });
  const pvHint = h('div', { class: 'tv-pv-empty', text: 'Vista previa: pulsa OK en un canal' });
  const pvBox = h(
    'div',
    { class: 'tv-pv', attrs: { role: 'button', tabindex: 0, 'aria-label': 'Vista previa del canal. OK: pantalla completa', 'data-focus-key': 'tv-pv', 'data-pv': '' }, on: { click: () => onPreviewOk() } },
    pvHint,
    pvStatus,
    pvLabel,
  );
  const dNum = h('span', { class: 'tv-d-num' });
  const dLogo = createLogo('tv-d-logo');
  const dName = h('h2', { class: 'tv-d-name' });
  const progLine = (): { el: HTMLElement; time: HTMLElement; title: HTMLElement } => {
    const time = h('span', { class: 'tv-d-time' });
    const t = h('span', { class: 'tv-d-ptitle' });
    return { el: h('div', { class: 'tv-d-prog' }, time, t), time, title: t };
  };
  const dNow = progLine();
  const dNext = progLine();
  const dBarFill = h('div', { class: 'tv-d-barfill' });
  const dBar = h('div', { class: 'tv-d-bar' }, dBarFill);
  const favBtn = h(
    'button',
    { class: 'tv-d-btn', attrs: { type: 'button', 'data-focus-key': 'tv-d-fav' }, on: { click: () => (detailCh ? toggleFavorite(detailCh) : undefined) } },
    icon('starOutline', { size: 20, class: 'fav-off' }),
    icon('star', { size: 20, class: 'fav-on-ic' }),
  );
  const verLabel = h('span');
  const verBtn = h('button', { class: 'tv-d-btn hidden', attrs: { type: 'button', 'data-focus-key': 'tv-d-ver' }, on: { click: () => showVersions() } }, icon('layers', { size: 20 }), verLabel);
  const dInfo = h('div', { class: 'tv-d-info hidden' }, dNum, dLogo, h('div', { class: 'tv-d-id' }, dName, dNow.el, dNext.el, dBar), h('div', { class: 'tv-d-btns' }, favBtn, verBtn));
  const dNoGuide = h('p', { class: 'tv-d-noguide muted hidden', text: 'Sin guía para este canal' });
  const progList = h('div', { class: 'tv-progs', attrs: { 'aria-label': 'Programación' } });
  const mainCol = h('div', { class: 'tv-d-main' }, pvBox, dInfo, dNoGuide, progList);

  const dateEl = h('div', { class: 'tv-date' });
  const clock = h('div', { class: 'tv-clock' });
  const daysEl = h('div', { class: 'tv-days', attrs: { 'aria-label': 'Días de guía' } });
  const sideCol = h('div', { class: 'tv-d-side' }, h('div', { class: 'tv-when' }, dateEl, clock), daysEl);

  const legend = h('div', { class: 'tv-legend', attrs: { role: 'note' } });
  const detailCol = h('aside', { class: 'tv-detail', attrs: { 'data-focus-zone': 'detail', 'aria-label': 'Vista previa y programación del canal' } }, legend, h('div', { class: 'tv-d-cols' }, mainCol, sideCol));
  const el = h('div', { class: 'tv-layout' }, catsCol, chansCol, detailCol);

  /* ---------------- listas virtuales ---------------- */
  const catRenderer: VirtualRenderer<CatItem> = {
    create(): HTMLElement {
      return h(
        'div',
        { class: 'row row-cat', attrs: { role: 'button' } },
        h('div', { class: 'row-body' }, h('div', { class: 'row-title' })),
        h('span', { class: 'row-count' }),
      );
    },
    update(row: HTMLElement, c: CatItem): void {
      row.setAttribute('data-kind', c.kind);
      const t = row.firstChild as HTMLElement;
      const label = t.firstChild as HTMLElement;
      if (label.textContent !== c.label) label.textContent = c.label;
      const n = formatInt(c.count);
      const cnt = row.lastChild as HTMLElement;
      if (cnt.textContent !== n) cnt.textContent = n;
      row.classList.toggle('is-active', isSelected(c));
      row.setAttribute('aria-label', c.label + ', ' + channelsLabel(c.count));
    },
  };
  const catVl: VirtualList<CatItem> = createVirtualList<CatItem>(catEl, {
    rowHeight: remPitch(CAT_PITCH_REM),
    renderer: catRenderer,
    onActivate: (_i, c) => {
      applyCat(c);
      enterChannels();
    },
  });
  const chVl: VirtualList<Channel> = createVirtualList<Channel>(chEl, {
    rowHeight: remPitch(CHAN_PITCH_REM),
    renderer: createLiveRowRenderer({ isFavorite, isCurrent: isCurrentChannel }),
    onActivate: (_i, ch) => onChannelOk(ch),
  });

  // OK corto pone el canal; mantenido, lo marca como favorito. Se atiende antes que la lista, que actuaría al apretar.
  const okHold = createHold<Channel>(
    (ch) => onChannelOk(ch),
    (ch) => void toggleFavorite(ch),
  );
  const isOk = (ev: KeyboardEvent): boolean => ev.key === 'Enter' || ev.keyCode === 13 || ev.keyCode === 23;
  chEl.addEventListener(
    'keydown',
    (ev) => {
      const ch = isOk(ev) ? channelOfRow(ev.target as HTMLElement) : null;
      if (!ch) {
        okHold.cancel();
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      okHold.down(ch, ev.repeat);
    },
    true,
  );
  const onOkUp = (ev: KeyboardEvent): void => {
    if (isOk(ev)) okHold.up();
  };
  window.addEventListener('keyup', onOkUp, true);

  function applyPitch(): void {
    catVl.setRowHeight(remPitch(CAT_PITCH_REM));
    chVl.setRowHeight(remPitch(CHAN_PITCH_REM));
    catVl.refresh();
    chVl.refresh();
  }

  /* ---------------- datos ---------------- */
  function currentList(): Channel[] {
    switch (section) {
      case 'group':
        return hiddenView ? hiddenChannels : getGroupChannels(group);
      case 'favorites':
        return getFavoriteChannels();
      case 'recents':
        return getRecentChannels();
      case 'search':
        return results;
      default:
        return getAllChannels();
    }
  }

  let orderOf: Channel[] | null = null;
  let groupPos: { [name: string]: number } = Object.create(null);
  /** Los grupos, en el orden en que los trae el proveedor. */
  function inListOrder<T extends { name: string }>(gs: T[]): T[] {
    const all = getListOrderChannels();
    if (all !== orderOf) {
      orderOf = all;
      groupPos = Object.create(null);
      for (let i = 0; i < all.length; i++) if (groupPos[all[i].group] === undefined) groupPos[all[i].group] = i;
    }
    const pos = (g: T): number => (groupPos[g.name] === undefined ? Infinity : groupPos[g.name]);
    return gs.slice().sort((a, b) => (pos(a) === pos(b) ? 0 : pos(a) - pos(b)));
  }

  function buildCats(): CatItem[] {
    const out: CatItem[] = [];
    if (!hiddenView) {
      out.push({ kind: 'all', name: '', label: 'Todos', count: getAllChannels().length });
      out.push({ kind: 'favorites', name: '', label: 'Favoritos', count: getFavoriteChannels().length });
      out.push({ kind: 'recents', name: '', label: 'Recientes', count: getRecentChannels().length });
      out.push({ kind: 'search', name: '', label: 'Buscar', count: results.length });
    }
    const gs = inListOrder(hiddenView ? getHiddenGroups() : getGroups());
    for (let i = 0; i < gs.length; i++) out.push({ kind: 'group', name: gs[i].name, label: groupLabel(gs[i].name), count: gs[i].count });
    return filterCategories(out, catQuery);
  }

  function isSelected(c: CatItem): boolean {
    if (c.kind === 'group') return section === 'group' && group === c.name;
    return section === c.kind;
  }

  function selectedCatIndex(): number {
    const items = catVl.getItems();
    for (let i = 0; i < items.length; i++) if (isSelected(items[i])) return i;
    return -1;
  }

  /* ---------------- foco ---------------- */
  function focusChannel(ch: Channel): boolean {
    if (!chEl.classList.contains('hidden')) {
      const idx = chVl.getItems().indexOf(ch);
      if (idx >= 0 && chVl.focusIndex(idx)) return true;
    }
    return focusCats();
  }

  /** Foco en la categoría activa (o, en la búsqueda, en la última que se eligió). */
  function focusCats(): boolean {
    const n = catVl.getItems().length;
    if (n === 0) return false;
    let i = selectedCatIndex();
    if (i < 0) i = Math.min(lastCat, n - 1);
    return catVl.focusIndex(Math.max(0, i));
  }

  function focusFirstEmptyButton(): boolean {
    const b = emptyHost.querySelector('button') as HTMLElement | null;
    if (!b) return false;
    b.focus();
    return document.activeElement === b;
  }

  /** Pasa de las categorías a sus canales (o al botón del estado vacío). */
  function enterChannels(): void {
    flushSelect();
    if (section === 'search') {
      searchInput.focus();
      return;
    }
    if (!chEl.classList.contains('hidden') && chVl.getItems().length) {
      const i = Math.min(Math.max(0, lastChanIdx), chVl.getItems().length - 1);
      chVl.focusIndex(i);
    } else focusFirstEmptyButton();
  }

  function focusFirstRow(): void {
    if (!chEl.classList.contains('hidden') && chVl.getItems().length) chVl.focusIndex(0);
    else if (!focusFirstEmptyButton()) focusCats();
  }

  /* ---------------- render ---------------- */
  function renderClock(): void {
    const d = new Date();
    const t = formatClock(d);
    if (clock.textContent === t) return;
    clock.textContent = t;
    const two = (n: number): string => (n < 10 ? '0' : '') + n;
    dateEl.textContent = two(d.getDate()) + '/' + two(d.getMonth() + 1) + '/' + d.getFullYear();
    paintNow();
  }

  function sectionTitle(): { t: string; s: string } {
    switch (section) {
      case 'group':
        return { t: groupLabel(group), s: hiddenView ? 'Grupos ocultos' : '' };
      case 'favorites':
        return { t: 'Favoritos', s: '' };
      case 'recents':
        return { t: 'Recientes', s: '' };
      case 'search':
        return { t: 'Buscar', s: '' };
      default:
        return { t: 'Todos', s: '' };
    }
  }

  function renderTitle(): void {
    const t = sectionTitle();
    title.textContent = t.t;
    sub.textContent = t.s;
    sub.classList.toggle('hidden', t.s === '');
  }

  function renderCats(keepScroll: boolean): void {
    catSearchBox.classList.toggle('hidden', catQuery === '' && (hiddenView ? getHiddenGroups() : getGroups()).length <= MANY_GROUPS);
    const cats = buildCats();
    catVl.setItems(cats, { keepScroll });
    catVl.refresh();
    catNone.classList.toggle('hidden', cats.length > 0 || catQuery.trim() === '');
  }

  function renderBody(keepScroll: boolean): void {
    let empty: HTMLElement | null = null;
    let showCh = false;
    const total = getAllChannels().length;
    const hid = getHiddenGroups().length;
    if (total === 0 && hid > 0 && section !== 'favorites' && section !== 'group') {
      empty = emptyAllHidden();
    } else if (total === 0 && !(section === 'group' && hiddenView) && section !== 'favorites') {
      empty = emptyAll();
    } else if (section === 'search' && query.trim() === '') {
      empty = emptySearch(false);
    } else if (section === 'search' && results.length === 0) {
      empty = emptySearch(true);
    } else {
      const items = currentList();
      if (items.length === 0 && section === 'group' && hiddenView) {
        empty = emptyState({ icon: 'folder', title: 'Cargando los canales del grupo…', actions: [{ label: 'Volver a las categorías', primary: true, onClick: () => focusCats() }] });
      } else if (items.length === 0) empty = section === 'favorites' ? emptyFav() : section === 'recents' ? emptyRecents() : emptyAll();
      else showCh = true;
    }
    chEl.classList.toggle('hidden', !showCh);
    emptyHost.classList.toggle('hidden', !empty);
    clear(emptyHost);
    if (empty) emptyHost.appendChild(empty);
    if (showCh) {
      chVl.setItems(currentList(), { keepScroll });
      chVl.refresh();
      syncDetailToList();
    } else {
      setDetail(null);
    }
  }

  function renderCenter(keepScroll: boolean): void {
    renderTitle();
    searchBox.classList.toggle('hidden', section !== 'search');
    renderBody(keepScroll);
  }

  function render(keepScroll: boolean): void {
    if (destroyed) return;
    renderCats(keepScroll);
    lastAll = getAllChannels();
    renderCenter(keepScroll);
  }

  /* ---------------- detalle ---------------- */
  function syncDetailToList(): void {
    const items = chVl.getItems();
    if (detailCh && items.indexOf(detailCh) >= 0) {
      setDetail(detailCh);
      return;
    }
    setDetail(items.length ? items[0] : null);
  }

  function paintFav(): void {
    const fav = !!detailCh && isFavorite(detailCh);
    favBtn.classList.toggle('is-fav', fav);
    favBtn.setAttribute('aria-pressed', fav ? 'true' : 'false');
    favBtn.setAttribute('aria-label', fav ? 'Quitar de favoritos' : 'Añadir a favoritos');
    refreshLegend();
  }

  function setDetail(ch: Channel | null): void {
    const same = ch === detailCh;
    detailCh = ch;
    dInfo.classList.toggle('hidden', !ch);
    updatePvLabel();
    if (!ch) {
      detailToken++;
      showGuide([], false);
      return;
    }
    const nv = versionCount(ch);
    verBtn.classList.toggle('hidden', nv < 2);
    verLabel.textContent = String(nv);
    verBtn.setAttribute('aria-label', 'Versiones de este canal: ' + nv);
    const i = chVl.getItems().indexOf(ch);
    dNum.textContent = i >= 0 ? String(i + 1) : '';
    paintFav();
    if (!same || dName.textContent !== ch.name) {
      updateLogo(dLogo, ch.name, ch.logo);
      dName.textContent = ch.name;
      showGuide([], false);
    }
    loadGuide(ch);
  }

  /* ---- guía del canal enfocado ---- */
  let programmes: EpgProgramme[] = [];
  let days: GuideDay[] = [];
  let day = 0;

  function loadGuide(ch: Channel): void {
    const tok = ++detailToken;
    getChannelGuide(ch).then(
      (list) => {
        if (destroyed || tok !== detailToken || detailCh !== ch) return;
        // Volver al mismo canal (favorito, actualización) no debe rehacer la lista ni quitar el foco.
        if (list.length > 0 && list.length === programmes.length && list[0].start === programmes[0].start && list[0].channelId === programmes[0].channelId) paintNow();
        else showGuide(list, true);
      },
      () => {
        if (!destroyed && tok === detailToken) showGuide([], true);
      },
    );
  }

  function showGuide(list: EpgProgramme[], loaded: boolean): void {
    programmes = list;
    days = guideDays(list, Date.now());
    day = days.length === 0 || days.some((d) => d.offset === 0) ? 0 : days[days.length - 1].offset;
    dNoGuide.classList.toggle('hidden', !loaded || !detailCh || list.length > 0);
    clear(daysEl);
    if (days.length > 0) daysEl.appendChild(h('div', { class: 'tv-days-title', text: 'Días de guía' }));
    days.forEach((d) => {
      const dt = new Date(d.start);
      const word = d.offset === 0 ? 'Hoy' : d.offset < 0 ? 'Ayer' : 'Mañana';
      daysEl.appendChild(
        h(
          'button',
          { class: 'tv-day', attrs: { type: 'button', 'data-day': String(d.offset), 'data-focus-key': 'tv-day:' + d.offset }, on: { focus: () => pickDay(d.offset), click: () => focusProgramme() } },
          h('b', { text: word }),
          h('span', { text: dt.getDate() + ' ' + DAY_NAMES[dt.getDay()] }),
        ),
      );
    });
    renderDay();
  }

  function pickDay(offset: number): void {
    if (offset === day) return;
    day = offset;
    renderDay();
  }

  function renderDay(): void {
    clear(progList);
    const cur = days.filter((d) => d.offset === day)[0];
    const all = daysEl.querySelectorAll('.tv-day');
    for (let i = 0; i < all.length; i++) all[i].classList.toggle('is-active', all[i].getAttribute('data-day') === String(day));
    if (cur) {
      cur.items.forEach((p) =>
        progList.appendChild(
          h(
            'button',
            { class: 'tv-prog', attrs: { type: 'button', 'data-start': String(p.start), 'data-stop': String(p.stop) }, on: { click: () => onProgramme(p) } },
            h('i', { class: 'tv-prog-dot' }),
            h('span', { class: 'tv-prog-title', text: p.title }),
            h('span', { class: 'tv-prog-time', text: formatRange(p.start, p.stop) }),
          ),
        ),
      );
    }
    paintNow();
    // El programa en emisión queda el segundo, con el anterior a la vista.
    const on = progList.querySelector('.is-now') as HTMLElement | null;
    const prev = on && (on.previousSibling as HTMLElement | null);
    progList.scrollTop = on ? (prev || on).offsetTop : 0;
  }

  /** Marca lo que se emite ahora (al cargar y cada minuto). */
  function paintNow(): void {
    const now = Date.now();
    const nn = findNowNext(programmes, now);
    const line = (l: { el: HTMLElement; time: HTMLElement; title: HTMLElement }, p: EpgProgramme | null): void => {
      l.el.classList.toggle('hidden', !p);
      if (!p) return;
      l.time.textContent = formatHm(p.start);
      l.title.textContent = p.title;
    };
    line(dNow, nn.now);
    line(dNext, nn.next);
    dBar.classList.toggle('hidden', !nn.now);
    if (nn.now) dBarFill.style.width = Math.round(progressFraction(nn.now, now) * 100) + '%';
    const rows = progList.children;
    for (let i = 0; i < rows.length; i++) {
      const stop = Number(rows[i].getAttribute('data-stop'));
      rows[i].classList.toggle('is-now', Number(rows[i].getAttribute('data-start')) <= now && now < stop);
      rows[i].classList.toggle('is-past', stop <= now);
    }
  }

  function focusProgramme(): boolean {
    const p = (progList.querySelector('.is-now') || progList.firstChild) as HTMLElement | null;
    if (!p) return false;
    p.focus();
    return true;
  }

  function onProgramme(p: EpgProgramme): void {
    const ch = detailCh;
    if (!ch) return;
    const now = Date.now();
    if (p.start <= now && now < p.stop) {
      onChannelOk(ch);
      return;
    }
    // Si desde la ficha se pone el canal, antes se para la vista previa: solo hay un motor de vídeo.
    const go: AppContext = {
      ...app,
      openChannel: (c, list, back, loan) => {
        stopPreview();
        app.openChannel(c, list, back, loan);
      },
    };
    openProgramme(go, { title: p.title, desc: p.desc, start: p.start, stop: p.stop, channel: ch });
  }

  const unsubEpg = subscribeEpg(() => {
    if (!destroyed && detailCh) loadGuide(detailCh);
  });

  /* ---------------- estados vacíos (siempre con salida) ---------------- */
  function showAll(): void {
    applyCat({ kind: 'all', name: '', label: 'Todos', count: 0 });
    focusFirstRow();
  }

  function emptyAll(): HTMLElement {
    return emptyState({
      icon: 'list',
      title: 'Esta lista no tiene canales',
      text: 'Actualízala desde Listas o añade otra lista.',
      actions: [
        { label: 'Gestionar listas', primary: true, autofocus: true, onClick: () => openPageStop('lists') },
        { label: 'Añadir lista', onClick: () => { stopPreview(); openImportPage(app); } },
      ],
    });
  }

  function emptyAllHidden(): HTMLElement {
    return emptyState({
      icon: 'folder',
      title: 'Todos los grupos están ocultos',
      text: 'Muestra alguno para ver sus canales.',
      actions: [
        { label: 'Gestionar grupos', primary: true, autofocus: true, onClick: () => openGroupsManager() },
        { label: 'Grupos ocultos', onClick: () => openHiddenView() },
      ],
    });
  }

  function emptyFav(): HTMLElement {
    return emptyState({
      icon: 'starOutline',
      title: 'Aún no tienes favoritos',
      text: 'Ponte encima de un canal y mantén pulsado OK un segundo: aparecerá aquí.',
      actions: [{ label: 'Ver todos los canales', primary: true, autofocus: true, onClick: showAll }],
    });
  }

  function emptyRecents(): HTMLElement {
    return emptyState({
      icon: 'history',
      title: 'Todavía no has visto ningún canal',
      text: 'Los últimos 20 canales que reproduzcas aparecerán aquí.',
      actions: [{ label: 'Ver todos los canales', primary: true, autofocus: true, onClick: showAll }],
    });
  }

  function emptySearch(noResults: boolean): HTMLElement {
    if (!noResults) {
      return emptyState({
        icon: 'search',
        title: 'Busca por nombre o grupo',
        text: 'Escribe arriba; se busca sin importar mayúsculas ni acentos.',
        actions: [{ label: 'Ver todos los canales', onClick: showAll }],
      });
    }
    return emptyState({
      icon: 'search',
      title: 'Sin resultados para «' + query.trim() + '»',
      text: 'Prueba con otra palabra o con el nombre del grupo.',
      actions: [
        {
          label: 'Borrar búsqueda',
          primary: true,
          autofocus: true,
          onClick: () => {
            searchInput.value = '';
            applyQuery('');
            searchInput.focus();
          },
        },
        { label: 'Ver todos los canales', onClick: showAll },
      ],
    });
  }

  /* ---------------- categorías y secciones ---------------- */
  function flushSelect(): void {
    if (!selectTimer) return;
    window.clearTimeout(selectTimer);
    selectTimer = 0;
    const i = catVl.getFocusedIndex();
    const items = catVl.getItems();
    if (i >= 0 && i < items.length) applyCat(items[i]);
  }

  function loadHidden(name: string): void {
    hiddenChannels = [];
    const tok = ++hiddenToken;
    loadHiddenGroupChannels(name).then((list) => {
      if (destroyed || tok !== hiddenToken || section !== 'group' || group !== name) return;
      hiddenChannels = list;
      renderCenter(false);
    });
  }

  /** Elige una categoría: filtra la columna central. No mueve el foco. */
  function applyCat(c: CatItem): void {
    if (destroyed) return;
    if (isSelected(c)) return;
    lastChanIdx = 0;
    if (c.kind === 'group') {
      section = 'group';
      group = c.name;
      if (hiddenView) loadHidden(c.name);
      else hiddenChannels = [];
    } else {
      section = c.kind;
      group = '';
      hiddenChannels = [];
    }
    const i = selectedCatIndex();
    if (i >= 0) lastCat = i;
    catVl.invalidate();
    renderCenter(false);
  }

  function openHiddenView(): void {
    const hs = getHiddenGroups();
    if (hs.length === 0) return;
    hiddenView = true;
    section = 'all';
    group = '';
    lastCat = 0;
    renderCats(false);
    applyCat({ kind: 'group', name: hs[0].name, label: groupLabel(hs[0].name), count: hs[0].count });
    catVl.focusIndex(0);
  }

  function leaveHiddenView(): void {
    hiddenView = false;
    hiddenChannels = [];
    hiddenToken++;
    section = 'all';
    group = '';
    lastCat = 0;
    render(false);
    focusCats();
  }

  function openActions(c: CatItem): void {
    openGroupActions(c.name, c.count, hiddenView, () => {
      if (!destroyed) focusCats();
    });
  }

  function openSearch(): void {
    applyCat({ kind: 'search', name: '', label: 'Buscar', count: 0 });
    searchInput.focus();
  }

  function applyQuery(q: string): void {
    query = q;
    results = q.trim() ? searchChannels(q) : [];
    if (section === 'search') {
      renderCats(true);
      renderBody(false);
    }
  }

  const onSearchInput = (): void => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      searchTimer = 0;
      applyQuery(searchInput.value);
    }, SEARCH_DEBOUNCE);
  };
  searchInput.addEventListener('input', onSearchInput);

  /* ---------------- foco: filtro por categoría, detalle y ayuda ---------------- */
  /** Qué hace cada tecla según dónde está el foco. */
  function keysFor(t: HTMLElement | null): Array<[string, string]> {
    const back: [string, string] = ['Atrás', 'Inicio'];
    if (t && catsCol.contains(t)) {
      const i = catVl.indexOfNode(t);
      const items = catVl.getItems();
      const isGroup = i >= 0 && i < items.length && items[i].kind === 'group';
      const ok: [string, string] = ['OK', t === catSearch ? 'Escribir' : 'Ver canales'];
      return isGroup ? [ok, ['Menú', 'Ocultar grupo'], back] : [ok, back];
    }
    if (t && chEl.contains(t)) {
      const ch = channelOfRow(t);
      return [
        ['OK', ch && previewShows(ch) ? 'Pantalla completa' : 'Ver'],
        ['Mantén OK', ch && isFavorite(ch) ? 'Quitar favorito' : 'Favorito'],
        back,
      ];
    }
    if (t === pvBox) return [['OK', 'Pantalla completa'], back];
    if (t === favBtn) return [['OK', detailCh && isFavorite(detailCh) ? 'Quitar favorito' : 'Favorito'], back];
    if (t === verBtn) return [['OK', 'Otras versiones'], back];
    if (t && progList.contains(t)) return [['OK', t.classList.contains('is-now') ? 'Ver' : 'Detalles'], back];
    if (t && daysEl.contains(t)) return [['OK', 'Ver programas'], back];
    return [['OK', 'Elegir'], back];
  }

  let legendText = '';
  function refreshLegend(): void {
    const keys = keysFor(document.activeElement as HTMLElement | null);
    const sig = keys.join('|');
    if (sig === legendText) return;
    legendText = sig;
    clear(legend);
    keys.forEach((k) => legend.appendChild(h('span', { class: 'tv-key' }, h('b', { text: k[0] }), k[1])));
  }

  /** Un nombre que no cabe se desliza mientras tiene el foco. */
  let sliding: HTMLElement | null = null;
  function slide(row: HTMLElement | null): void {
    if (sliding) {
      sliding.style.transition = '';
      sliding.style.transform = '';
      sliding.parentElement!.classList.remove('is-sliding');
      sliding = null;
    }
    const text = row ? (row.querySelector('.row-text') as HTMLElement | null) : null;
    if (!text) return;
    const box = text.parentElement!;
    const extra = box.scrollWidth - box.clientWidth;
    if (extra <= 1) return;
    sliding = text;
    box.classList.add('is-sliding');
    text.style.transition = 'transform ' + Math.max(0.8, extra / 45).toFixed(1) + 's linear 0.7s';
    text.style.transform = 'translateX(-' + extra + 'px)';
  }

  const onFocusIn = (ev: FocusEvent): void => {
    if (destroyed) return;
    const t = ev.target as HTMLElement | null;
    if (!t) return;
    refreshLegend();
    slide(chEl.contains(t) ? t : null);
    if (catEl.contains(t)) {
      const i = catVl.indexOfNode(t);
      const items = catVl.getItems();
      if (i >= 0 && i < items.length && !isSelected(items[i])) {
        window.clearTimeout(selectTimer);
        selectTimer = window.setTimeout(() => {
          selectTimer = 0;
          const j = catVl.getFocusedIndex();
          const now = catVl.getItems();
          if (j >= 0 && j < now.length) applyCat(now[j]);
        }, SELECT_DELAY);
      } else if (i >= 0 && selectTimer) {
        window.clearTimeout(selectTimer);
        selectTimer = 0;
      }
    } else if (chEl.contains(t)) {
      const i = chVl.indexOfNode(t);
      if (i >= 0) lastChanIdx = i;
      const ch = channelOfRow(t);
      if (ch) {
        window.clearTimeout(detailTimer);
        detailTimer = window.setTimeout(() => {
          detailTimer = 0;
          if (!destroyed) setDetail(ch);
        }, DETAIL_DELAY);
      }
    }
  };
  el.addEventListener('focusin', onFocusIn);

  /* ---------------- vista previa (único motor de vídeo) ---------------- */
  function setPvStatus(text: string): void {
    if (pvStatus.textContent !== text) pvStatus.textContent = text;
    pvStatus.classList.toggle('hidden', text === '');
  }

  function onPreviewState(st: PlayerState): void {
    const p = pv;
    if (destroyed || !p || p.loaned) return;
    if (p.guard.onState(st)) return;
    if (st.status === 'loading') setPvStatus(st.attempt > 0 ? 'Reintentando…' : 'Cargando…');
    else if (st.status === 'retrying') setPvStatus('Reintentando…');
    else if (st.status === 'error') setPvStatus('No se puede reproducir este canal');
    else if (st.status === 'paused' && st.error === AUTOPLAY_MESSAGE) setPvStatus('Pulsa OK para reproducir');
    else setPvStatus('');
    if (st.status === 'playing' && !p.recorded && p.channel && st.channel === p.channel) {
      p.recorded = true;
      recordPlayed(p.channel);
    }
  }

  function updatePreviewUi(): void {
    const p = pv;
    const on = !!p && !!p.channel && !p.loaned;
    pvHint.classList.toggle('hidden', on);
    pvBox.classList.toggle('is-live', on);
    updatePvLabel();
    refreshLegend();
  }

  /** El nombre sobre el vídeo solo hace falta si se está mirando otro canal en la lista. */
  function updatePvLabel(): void {
    const ch = pv && !pv.loaned ? pv.channel : null;
    pvLabel.classList.toggle('hidden', !ch || !detailCh || previewShows(detailCh));
    if (ch && pvLabel.textContent !== ch.name) pvLabel.textContent = ch.name;
  }

  function ensurePreview(): Preview {
    if (pv) return pv;
    const video = h('video', { class: 'player-video', attrs: { playsinline: '', 'webkit-playsinline': '', preload: 'auto' } });
    video.controls = false;
    pvBox.insertBefore(video, pvBox.firstChild);
    const player = createPlayer(video, { getSettings, onState: (st) => onPreviewState(st) });
    player.setAspect('fit');
    pv = { video, player, channel: null, recorded: false, loaned: false, guard: previewGuard(player) };
    return pv;
  }

  /** Versiones rotas que se han dejado atrás: su fila sigue representando lo que se ve ahora. */
  let jumpedFrom: Channel[] = [];
  function previewShows(ch: Channel): boolean {
    if (!pv || pv.loaned) return false;
    return sameChannel(pv.channel, ch) || jumpedFrom.some((c) => sameChannel(c, ch));
  }

  function previewGuard(player: Player): VersionGuard {
    return createVersionGuard({
      player,
      onSwitch: (ch) => {
        if (!pv || pv.player !== player) return;
        if (pv.channel) jumpedFrom.push(pv.channel);
        pv.channel = ch;
        pv.recorded = false;
        updatePreviewUi();
      },
    });
  }

  function showVersions(): void {
    const ch = detailCh;
    if (!ch) return;
    openVersions({
      channel: ch,
      release: () => stopPreview(),
      onPick: (v) => {
        if (!destroyed) previewPlay(v);
      },
      onCancel: () => undefined,
    });
  }

  function previewPlay(ch: Channel): void {
    jumpedFrom = [];
    const p = ensurePreview();
    p.channel = ch;
    p.recorded = false;
    pvList = currentList();
    p.guard.begin(ch);
    p.player.load(ch);
    updatePreviewUi();
    setDetail(ch);
  }

  /** Para y libera la vista previa (salir de la pantalla, abrir otra página, cambiar de lista). */
  function stopPreview(): void {
    const p = pv;
    if (!p) return;
    pv = null;
    p.guard.destroy();
    if (!p.loaned) {
      try {
        p.player.destroy();
      } catch (_e) {
        /* ya destruido */
      }
      if (p.video.parentNode) p.video.parentNode.removeChild(p.video);
    }
    setPvStatus('');
    updatePreviewUi();
  }

  function restoreRow(ch: Channel): void {
    const items = chVl.getItems();
    for (let i = 0; i < items.length; i++) {
      if (items[i].url === ch.url || items[i].name === ch.name) {
        chVl.focusIndex(i);
        return;
      }
    }
    focusFirstRow();
  }

  function restoreFrom(cur: Channel): boolean {
    if (destroyed) return false;
    setDetail(cur);
    if (!chEl.classList.contains('hidden')) {
      // Puede volver en otra versión del canal que no esté en esta columna: vale la fila del mismo canal.
      const items = chVl.getItems();
      let same = -1;
      const key = versionKey(cur.name);
      for (let i = 0; i < items.length; i++) {
        if (sameChannel(items[i], cur)) return chVl.focusIndex(i);
        if (same < 0 && key !== '' && versionKey(items[i].name) === key) same = i;
      }
      if (same >= 0) return chVl.focusIndex(same);
    }
    return focusChannel(cur);
  }

  /** Amplía la vista previa: el reproductor adopta el mismo <video> y el mismo motor (sin volver a cargar). */
  function goFullscreen(): void {
    const p = pv;
    if (!p || !p.channel || p.loaned) return;
    const ch = p.channel;
    let list = pvList.indexOf(ch) >= 0 ? pvList : currentList();
    if (list.indexOf(ch) < 0) list = [ch];
    const loan: EngineLoan = {
      video: p.video,
      player: p.player,
      adopted: () => {
        p.loaned = true;
        p.guard.destroy();
        setPvStatus('');
        updatePreviewUi();
      },
      giveBack: (video, player, channel) => {
        if (destroyed || pv !== p) return false;
        p.loaned = false;
        p.channel = channel;
        p.recorded = true;
        pvBox.insertBefore(video, pvBox.firstChild);
        player.setAspect('fit');
        player.setOnState((st) => onPreviewState(st));
        p.guard = previewGuard(player);
        p.guard.begin(channel);
        updatePreviewUi();
        onPreviewState(player.getState());
        return true;
      },
    };
    app.openChannel(ch, list, (cur) => restoreFrom(cur), loan);
  }

  /** OK en un canal: lo reproduce en la vista previa; OK otra vez sobre el mismo, a pantalla completa. */
  function onChannelOk(ch: Channel): void {
    if (previewShows(ch)) {
      goFullscreen();
      return;
    }
    previewPlay(ch);
  }

  /** OK sobre la vista previa: pantalla completa (o, si aún no hay nada, reproduce el canal enfocado). */
  function onPreviewOk(): void {
    if (pv && pv.channel && !pv.loaned) {
      goFullscreen();
      return;
    }
    if (detailCh) previewPlay(detailCh);
  }

  /** «TV en directo» → vista previa con el último canal visto y foco en su fila (sin pantalla completa). */
  function playLastInPreview(): boolean {
    const last = getLastChannel();
    if (!last || chEl.classList.contains('hidden')) return false;
    const items = chVl.getItems();
    let idx = -1;
    for (let i = 0; i < items.length; i++) {
      if (sameChannel(items[i], last)) {
        idx = i;
        break;
      }
    }
    if (idx < 0 || !chVl.focusIndex(idx)) return false;
    previewPlay(items[idx]);
    return true;
  }

  function openPageStop(id: string): void {
    stopPreview();
    app.openPage(id);
  }

  /* ---------------- mando ---------------- */
  /**
   * ↑ ↓ dentro de una columna: nunca saltan a otra columna por geometría (en el borde se queda donde está; arriba del
   * todo también). Primero se mueve por la lista virtual; después entre los controles de la misma columna.
   */
  function verticalMove(col: HTMLElement, ae: HTMLElement, dir: 'up' | 'down'): void {
    const vl = col === catsCol ? catVl : col === chansCol ? chVl : null;
    const inList = !!vl && vl.indexOfNode(ae) >= 0;
    if (vl && inList && vl.moveFocus(dir)) return;
    const own = ae.getBoundingClientRect();
    const cur = { left: own.left, top: own.top, right: own.right, bottom: own.bottom };
    const found = col.querySelectorAll('button, input, [data-vl-item], [data-pv]');
    const cands: Array<{ el: HTMLElement; rect: { left: number; top: number; right: number; bottom: number } }> = [];
    for (let i = 0; i < found.length; i++) {
      const c = found[i] as HTMLElement;
      if (c === ae || c.getClientRects().length === 0) continue;
      if (inList && vl && vl.indexOfNode(c) >= 0) continue;
      const r = c.getBoundingClientRect();
      cands.push({ el: c, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } });
    }
    const n = pickNeighbor(cur, cands, dir);
    if (n) n.el.focus();
  }

  /** Vídeo → favorito y versiones → programa en emisión → los siguientes (y al revés). */
  function moveInMain(ae: HTMLElement, dir: 'up' | 'down'): void {
    if (progList.contains(ae)) {
      const next = (dir === 'down' ? ae.nextSibling : ae.previousSibling) as HTMLElement | null;
      if (next) next.focus();
      else if (dir === 'up') favBtn.focus();
    } else if (ae === pvBox) {
      if (dir === 'down' && detailCh) favBtn.focus();
    } else if (dir === 'up') pvBox.focus();
    else focusProgramme();
  }

  const unhook = registerKeyHook((ev) => {
    if (destroyed || app.isPlayerOpen()) return false;
    const ae = document.activeElement as HTMLElement | null;
    if (!ae || ev.shiftKey) return false;
    const a = mapKey(ev);
    if (a === 'up' || a === 'down') {
      const col = catsCol.contains(ae) ? catsCol : chansCol.contains(ae) ? chansCol : mainCol.contains(ae) ? mainCol : sideCol.contains(ae) ? sideCol : null;
      if (col === mainCol) {
        moveInMain(ae, a);
        return true;
      }
      if (col) {
        verticalMove(col, ae, a);
        return true;
      }
    }
    if (catEl.contains(ae)) {
      if (a === 'right') {
        const i = catVl.indexOfNode(ae);
        const items = catVl.getItems();
        if (i >= 0 && i < items.length) applyCat(items[i]);
        enterChannels();
        return true;
      }
      if (a === 'left') return true;
      if (isMenuKey(ev) && !hasToastAction()) {
        const i = catVl.indexOfNode(ae);
        const items = catVl.getItems();
        if (i >= 0 && i < items.length && items[i].kind === 'group') {
          openActions(items[i]);
          return true;
        }
      }
      return false;
    }
    if (chEl.contains(ae)) {
      if (a === 'left') {
        focusCats();
        return true;
      }
      if (a === 'right') {
        const row = channelOfRow(ae);
        if (row && row !== detailCh) {
          window.clearTimeout(detailTimer);
          detailTimer = 0;
          setDetail(row);
        }
        pvBox.focus();
        return true;
      }
      if (isMenuKey(ev) && !hasToastAction()) {
        const ch = channelOfRow(ae);
        if (ch) {
          toggleFavorite(ch);
          return true;
        }
      }
      return false;
    }
    if (detailCol.contains(ae)) {
      if (a === 'left') {
        if (sideCol.contains(ae)) {
          if (!focusProgramme()) pvBox.focus();
        } else if (ae === verBtn) favBtn.focus();
        else {
          const target = detailCh || (pv && pv.channel);
          if (!(target && focusChannel(target))) focusCats();
        }
        return true;
      }
      if (a === 'right') {
        const on = daysEl.querySelector('.is-active') as HTMLElement | null;
        if (ae === favBtn && !verBtn.classList.contains('hidden')) verBtn.focus();
        else if (on && mainCol.contains(ae)) on.focus();
        return true;
      }
      return false;
    }
    if (emptyHost.contains(ae) && a === 'left' && emptyHost.querySelector('button') === ae) {
      focusCats();
      return true;
    }
    if (a === 'left' && ae === searchInput && (searchInput.selectionStart || 0) === 0) {
      focusCats();
      return true;
    }
    return false;
  });

  /* ---------------- estado global ---------------- */
  const unsub = subscribeState((ev) => {
    if (destroyed) return;
    if (ev === 'lists' && getAllChannels() === lastAll) {
      // Renombrar, añadir o borrar OTRA lista: los canales no cambian, basta con repintar la cabecera.
    } else if (ev === 'sort') {
      if (section === 'search') results = query.trim() ? searchChannels(query) : [];
      renderCenter(false);
    } else if (ev === 'active' || ev === 'lists') {
      // Una actualización de la MISMA lista (p. ej. el archivo remoto) también avisa con 'active': la vista previa sigue.
      if (ev === 'active') {
        const al = getActiveList();
        const id = al ? al.id : '';
        if (id !== pvActiveId) stopPreview();
        pvActiveId = id;
      }
      if (hiddenView && getHiddenGroups().length === 0) {
        hiddenView = false;
        hiddenChannels = [];
        section = 'all';
        group = '';
      } else if (section === 'group' && !hiddenView && getGroupChannels(group).length === 0) {
        section = 'all';
        group = '';
      } else if (section === 'group' && hiddenView && !isGroupHidden(group)) {
        section = 'all';
        group = '';
        hiddenView = getHiddenGroups().length > 0 ? hiddenView : false;
      }
      if (section === 'search') results = query.trim() ? searchChannels(query) : [];
      const ae = document.activeElement;
      const wasOn = chEl.contains(ae) ? channelOfRow(ae) : null;
      const inCats = catEl.contains(ae);
      render(ev === 'lists');
      // La lista se ha actualizado sola mientras se navegaba: el foco vuelve a la misma fila.
      if (wasOn) restoreRow(wasOn);
      else if (inCats) focusCats();
    } else if (ev === 'favorites') {
      renderCats(true);
      paintFav();
      if (section === 'favorites') {
        renderTitle();
        renderBody(true);
      } else if (!chEl.classList.contains('hidden')) chVl.invalidate();
    } else if (ev === 'recents') {
      renderCats(true);
      // Con la vista previa a la vista la lista NO se reordena (el foco acabaría en otro canal): se rehace al ampliar.
      const frozen = !!pv && !pv.loaned;
      if (getSort() === 'recent' && section !== 'recents' && !frozen) {
        // El orden "Último visto" cambia al reproducir: se rehace la lista (el reproductor la tapa).
        if (section === 'search') results = query.trim() ? searchChannels(query) : [];
        lastAll = getAllChannels();
        renderBody(true);
      } else if (section === 'recents' && !frozen) {
        renderTitle();
        renderBody(true);
      } else if (!chEl.classList.contains('hidden')) chVl.invalidate();
    }
  });

  const unsubSleep = onSleep(() => stopPreview());
  const onCatSearchInput = (): void => {
    window.clearTimeout(catSearchTimer);
    catSearchTimer = window.setTimeout(() => {
      catSearchTimer = 0;
      applyCatQuery(catSearch.value);
    }, 150);
  };
  catSearch.addEventListener('input', onCatSearchInput);

  function applyCatQuery(q: string): void {
    catQuery = q;
    renderCats(false);
  }

  const clockTimer = window.setInterval(renderClock, CLOCK_MS);
  const onResize = (): void => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resizeTimer = 0;
      if (!destroyed) applyPitch();
    }, 120);
  };
  window.addEventListener('resize', onResize);

  renderClock();
  render(false);

  return {
    el,
    focusDefault(): boolean {
      if (!chEl.classList.contains('hidden') && chVl.getItems().length) return chVl.focusIndex(0);
      if (focusFirstEmptyButton()) return true;
      return focusCats();
    },
    enter(sec: LiveSection): void {
      window.clearTimeout(selectTimer);
      selectTimer = 0;
      hiddenView = false;
      hiddenChannels = [];
      hiddenToken++;
      group = '';
      lastChanIdx = 0;
      lastCat = 0;
      if (catQuery !== '' || catSearch.value !== '') {
        catSearch.value = '';
        catQuery = '';
      }
      if (sec === 'search') {
        render(false);
        openSearch();
        return;
      }
      section = sec;
      render(false);
      if (sec === 'all' && getSettings().autoplayLast && playLastInPreview()) return;
      focusFirstRow();
    },
    leave(): void {
      stopPreview();
    },
    handleBack(): boolean {
      const ae = document.activeElement as HTMLElement | null;
      if (ae === catSearch && catSearch.value !== '') {
        window.clearTimeout(catSearchTimer);
        catSearchTimer = 0;
        catSearch.value = '';
        applyCatQuery('');
        return true;
      }
      if (ae === searchInput) return focusCats();
      if (hiddenView) {
        leaveHiddenView();
        return true;
      }
      return false;
    },
    onShow(): void {
      applyPitch();
      renderClock();
      refreshLegend();
    },
    destroy(): void {
      destroyed = true;
      stopPreview();
      hiddenChannels = [];
      window.clearTimeout(searchTimer);
      window.clearTimeout(selectTimer);
      window.clearTimeout(detailTimer);
      window.clearTimeout(resizeTimer);
      window.clearTimeout(catSearchTimer);
      window.clearInterval(clockTimer);
      window.removeEventListener('resize', onResize);
      searchInput.removeEventListener('input', onSearchInput);
      catSearch.removeEventListener('input', onCatSearchInput);
      el.removeEventListener('focusin', onFocusIn);
      unsub();
      unsubEpg();
      unsubSleep();
      unhook();
      okHold.cancel();
      window.removeEventListener('keyup', onOkUp, true);
      catVl.destroy();
      chVl.destroy();
    },
  };
}
