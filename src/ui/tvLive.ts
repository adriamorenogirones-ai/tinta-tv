/**
 * «TV en directo»: pantalla de canales en tres columnas, sin scroll de página.
 *   1. Categorías (casilla «Buscar en categorías», Todos, Favoritos, Recientes y los grupos con su número de canales).
 *   2. Canales de la categoría elegida (lista virtual): logo, «número · nombre» y «Ahora: <programa>» de la guía.
 *   3. Vista previa: recuadro 16:9 con el vídeo y, debajo, la guía del canal enfocado.
 * Arriba, una cabecera fina con la marca, la lista activa, los accesos a Buscar / Listas / Ajustes y la hora.
 *
 * Mando: ← → cambian de columna, ↑ ↓ se mueven dentro de ella. Al enfocar una categoría (parada de ~0,2 s) la columna
 * central se filtra sola; Intro o → en una categoría pasan a sus canales. Intro en un canal lo reproduce en la VISTA
 * PREVIA (un único motor de vídeo); Intro otra vez sobre el mismo canal, o Intro sobre la vista previa, lo pasa a pantalla
 * completa REUTILIZANDO el mismo <video> y el mismo motor (no vuelve a cargar la emisión). Al cerrar el reproductor
 * el motor vuelve a la vista previa y el foco a la fila del canal. ↑ ↓ en la lista solo mueven el foco: el vídeo no
 * cambia hasta pulsar Intro. Menú marca/desmarca el favorito o abre las acciones de un grupo. Atrás vuelve al inicio
 * (y para la vista previa); antes cierra la vista de grupos ocultos o borra el texto de la casilla de categorías.
 */
import type { Channel, PlayerState, SortSetting } from '../types';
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
import { getNowNext, subscribeEpg } from '../epg';
import { formatRange, progressFraction } from '../epgLogic';
import type { NowNext } from '../epgLogic';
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
  getRecentChannels,
  getSort,
  isCurrentChannel,
  isFavorite,
  isGroupHidden,
  loadHiddenGroupChannels,
  recordPlayed,
  searchChannels,
  setSort,
  subscribeState,
  toggleFavorite,
} from '../state';
import { clear, h, icon } from './dom';
import { brandWordmark } from './brand';
import type { IconName } from './dom';
import { createLogo, updateLogo } from './logo';
import { hasToastAction } from './toast';
import { createVirtualList } from './virtualList';
import type { VirtualList, VirtualRenderer } from './virtualList';
import {
  channelOfRow,
  channelsLabel,
  createTvChannelRenderer,
  emptyState,
  formatClock,
  formatInt,
  groupLabel,
  hasPage,
  registerKeyHook,
  remPitch,
} from './shared';
import type { AppContext, EngineLoan, Shell } from './shared';
import { createNowLines } from './nowLines';
import type { LiveSection } from './tvHome';
import { openImportPage } from './importView';
import { createSortBar } from './sortBar';
import { createGroupToolbar, openGroupActions, openGroupsManager } from './groupsView';

type Section = 'all' | 'favorites' | 'recents' | 'group' | 'search';

/** Entrada de la columna de categorías. */
interface CatItem {
  kind: 'all' | 'favorites' | 'recents' | 'group';
  /** Valor real de Channel.group para `kind === 'group'` ('' = sin grupo). */
  name: string;
  label: string;
  count: number;
}

/** Altura de paso (fila + aire para el foco) en rem: la interfaz escala con el viewport, no hay píxeles fijos. */
const CHAN_PITCH_REM = 3.2;
const CAT_PITCH_REM = 2.4;
const SEARCH_DEBOUNCE = 200;
const SELECT_DELAY = 200;
const DETAIL_DELAY = 70;
const CLOCK_MS = 15000;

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
  const nowLines = createNowLines();

  /* ---------------- cabecera ---------------- */
  const listName = h('span', { class: 'tv-listname' });
  const clock = h('span', { class: 'tv-clock' });
  const headBtns: { [id: string]: HTMLButtonElement } = {};
  const head = h(
    'header',
    { class: 'tv-head', attrs: { 'data-focus-zone': 'head' } },
    h('div', { class: 'tv-brand' }, brandWordmark(18)),
    listName,
  );
  const headTools = h('div', { class: 'tv-headtools' });
  const headDefs: Array<{ id: 'search' | 'lists' | 'settings'; label: string; icon: IconName }> = [{ id: 'search', label: 'Buscar', icon: 'search' }, { id: 'lists', label: 'Listas', icon: 'list' }];
  if (hasPage('settings')) headDefs.push({ id: 'settings', label: 'Ajustes', icon: 'settings' });
  for (let i = 0; i < headDefs.length; i++) {
    const d = headDefs[i];
    const b = h(
      'button',
      { class: 'tv-hbtn', attrs: { type: 'button', 'data-focus-key': 'head:' + d.id }, on: { click: () => onHead(d.id) } },
      icon(d.icon, { size: 16 }),
      h('span', { class: 'tv-hbtn-label', text: d.label }),
    );
    headBtns[d.id] = b;
    headTools.appendChild(b);
  }
  head.appendChild(headTools);
  head.appendChild(clock);

  /* ---------------- columna 1: categorías ---------------- */
  const catEl = h('div', { class: 'tv-catlist', attrs: { 'aria-label': 'Categorías' } });
  const catTitle = h('h2', { class: 'tv-coltitle' });
  const groupTools = createGroupToolbar({ keyPrefix: 'tv-gt', compact: true, onOpenHidden: () => openHiddenView(), onLeaveHidden: () => leaveHiddenView() });
  const catSearch = h('input', {
    class: 'input',
    attrs: { type: 'text', placeholder: 'Buscar en categorías', 'aria-label': 'Buscar en categorías', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', 'data-focus-key': 'cat-search' },
  });
  const catSearchBox = h('div', { class: 'tv-catsearch' }, catSearch);
  const catNone = h('p', { class: 'tv-catnone muted hidden', text: 'Ninguna categoría coincide.' });
  const catsCol = h('nav', { class: 'tv-cats', attrs: { 'data-focus-zone': 'cats', 'aria-label': 'Categorías' } }, catSearchBox, catTitle, groupTools.el, catEl, catNone);

  /* ---------------- columna 2: canales ---------------- */
  const title = h('h1', { class: 'tv-h1' });
  const sub = h('p', { class: 'tv-sub muted' });
  const titleBox = h('div', { class: 'tv-title' }, title, sub);
  const searchInput = h('input', {
    class: 'input',
    attrs: { type: 'text', placeholder: 'Buscar por nombre o grupo…', 'aria-label': 'Buscar canales', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', 'data-focus-key': 'search-input' },
  });
  const searchBox = h('div', { class: 'tv-search hidden' }, searchInput);
  const sortBar = createSortBar({ get: getSort, set: (m: SortSetting) => setSort(m), keyPrefix: 'tv-sort' });
  const chEl = h('div', { class: 'tv-list hidden', attrs: { 'aria-label': 'Canales' } });
  const emptyHost = h('div', { class: 'tv-empty hidden' });
  const stage = h('div', { class: 'tv-stage' }, chEl, emptyHost);
  const chansCol = h('main', { class: 'tv-chans', attrs: { 'data-focus-zone': 'chans' } }, titleBox, searchBox, sortBar.el, stage);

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
  const dLogo = createLogo('tv-d-logo');
  const dName = h('h2', { class: 'tv-d-name' });
  const dGroup = h('p', { class: 'tv-d-group' });
  const dNowTitle = h('div', { class: 'tv-d-ptitle' });
  const dNowTime = h('div', { class: 'tv-d-ptime muted' });
  const dBar = h('div', { class: 'tv-d-bar' });
  const dBarFill = h('div', { class: 'tv-d-barfill' });
  dBar.appendChild(dBarFill);
  const dNextTitle = h('div', { class: 'tv-d-ptitle' });
  const dNextTime = h('div', { class: 'tv-d-ptime muted' });
  const dNow = h('div', { class: 'tv-d-prog' }, h('div', { class: 'tv-d-k', text: 'Ahora' }), dNowTitle, dNowTime, dBar);
  const dNext = h('div', { class: 'tv-d-prog' }, h('div', { class: 'tv-d-k', text: 'Siguiente' }), dNextTitle, dNextTime);
  const dNoGuide = h('div', { class: 'tv-d-noguide muted', text: 'Sin guía para este canal' });
  const dEpg = h('div', { class: 'tv-d-epg' }, dNow, dNext, dNoGuide);
  const favStarOff = icon('starOutline', { size: 16, class: 'fav-off' });
  const favStarOn = icon('star', { size: 16, class: 'fav-on-ic' });
  const favLabel = h('span', { text: 'Añadir a favoritos' });
  const favBtn = h(
    'button',
    { class: 'btn tv-d-fav', attrs: { type: 'button', 'data-focus-key': 'tv-d-fav' }, on: { click: () => (detailCh ? toggleFavorite(detailCh) : undefined) } },
    favStarOff,
    favStarOn,
    favLabel,
  );
  const verLabel = h('span');
  const verBtn = h('button', { class: 'btn tv-d-fav hidden', attrs: { type: 'button', 'data-focus-key': 'tv-d-ver' }, on: { click: () => showVersions() } }, icon('layers', { size: 16 }), verLabel);
  const dBody = h(
    'div',
    { class: 'tv-d-body hidden' },
    h('div', { class: 'tv-d-top' }, dLogo, h('div', { class: 'tv-d-id' }, dName, dGroup)),
    dEpg,
    favBtn,
    verBtn,
  );
  const dEmpty = h('p', { class: 'tv-d-empty muted', text: 'Elige un canal para ver sus detalles.' });
  const detailCol = h('aside', { class: 'tv-detail', attrs: { 'data-focus-zone': 'detail', 'aria-label': 'Vista previa y detalle del canal' } }, pvBox, dBody, dEmpty);

  const foot = h('footer', { class: 'tv-foot muted', attrs: { role: 'note' } });
  const cols = h('div', { class: 'tv-cols' }, catsCol, chansCol, detailCol);
  const el = h('div', { class: 'tv-layout' }, head, cols, foot);

  /* ---------------- listas virtuales ---------------- */
  const catRenderer: VirtualRenderer<CatItem> = {
    create(): HTMLElement {
      return h(
        'div',
        { class: 'row row-cat', attrs: { role: 'button' } },
        h('span', { class: 'row-cat-icon' }, icon('tv', { size: 16, class: 'ci ci-all' }), icon('star', { size: 16, class: 'ci ci-favorites' }), icon('history', { size: 16, class: 'ci ci-recents' }), icon('folder', { size: 16, class: 'ci ci-group' })),
        h('div', { class: 'row-body' }, h('div', { class: 'row-title' })),
        h('span', { class: 'row-count' }),
      );
    },
    update(row: HTMLElement, c: CatItem): void {
      row.setAttribute('data-kind', c.kind);
      const t = (row.firstChild as HTMLElement).nextSibling as HTMLElement;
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
    renderer: createTvChannelRenderer({ isFavorite, isCurrent: isCurrentChannel, nowLine: (ch, set) => nowLines.line(ch, set) }),
    onActivate: (_i, ch) => onChannelOk(ch),
  });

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

  function buildCats(): CatItem[] {
    const out: CatItem[] = [];
    if (!hiddenView) {
      out.push({ kind: 'all', name: '', label: 'Todos', count: getAllChannels().length });
      out.push({ kind: 'favorites', name: '', label: 'Favoritos', count: getFavoriteChannels().length });
      out.push({ kind: 'recents', name: '', label: 'Recientes', count: getRecentChannels().length });
    }
    const gs = hiddenView ? getHiddenGroups() : getGroups();
    for (let i = 0; i < gs.length; i++) out.push({ kind: 'group', name: gs[i].name, label: groupLabel(gs[i].name), count: gs[i].count });
    return filterCategories(out, catQuery);
  }

  function isSelected(c: CatItem): boolean {
    if (section === 'search') return false;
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
  function renderHeader(): void {
    const l = getActiveList();
    listName.textContent = l ? l.name + ' · ' + channelsLabel(getAllChannels().length) : 'Sin lista';
    for (const id in headBtns) {
      const on = id === 'search' && section === 'search';
      headBtns[id].classList.toggle('is-active', on);
      if (on) headBtns[id].setAttribute('aria-current', 'page');
      else headBtns[id].removeAttribute('aria-current');
    }
  }

  function renderClock(): void {
    const t = formatClock(new Date());
    if (clock.textContent !== t) clock.textContent = t;
  }

  function countGroups(): string {
    const n = hiddenView ? getHiddenGroups().length : getGroups().length;
    return n + (n === 1 ? ' grupo' : ' grupos');
  }

  function sectionTitle(): { t: string; s: string } {
    const total = getAllChannels().length;
    switch (section) {
      case 'group':
        return { t: group === '' && hiddenView ? 'Grupos ocultos' : groupLabel(group), s: (hiddenView ? 'Grupo oculto · ' : 'Grupo · ') + channelsLabel(currentList().length) };
      case 'favorites':
        return { t: 'Favoritos', s: channelsLabel(getFavoriteChannels().length) };
      case 'recents':
        return { t: 'Recientes', s: channelsLabel(getRecentChannels().length) + ' · últimos vistos primero' };
      case 'search':
        return { t: 'Buscar', s: query.trim() ? (results.length === 1 ? '1 canal encontrado' : formatInt(results.length) + ' canales encontrados') : 'Nombre o grupo, sin importar acentos' };
      default:
        return { t: 'Todos los canales', s: channelsLabel(total) };
    }
  }

  function renderTitle(): void {
    const t = sectionTitle();
    title.textContent = t.t;
    sub.textContent = t.s;
  }

  function renderCats(keepScroll: boolean): void {
    catTitle.textContent = hiddenView ? 'Grupos ocultos · ' + countGroups() : 'Categorías · ' + countGroups();
    groupTools.update(hiddenView);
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

  /** Orden: solo donde la lista de canales se ordena (no en Recientes). */
  function renderSort(): void {
    const show = section === 'all' || section === 'group' || section === 'favorites' || (section === 'search' && query.trim() !== '');
    sortBar.el.classList.toggle('hidden', !show);
    sortBar.update();
  }

  function renderCenter(keepScroll: boolean): void {
    renderTitle();
    searchBox.classList.toggle('hidden', section !== 'search');
    renderSort();
    renderBody(keepScroll);
  }

  function render(keepScroll: boolean): void {
    if (destroyed) return;
    renderHeader();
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
    favLabel.textContent = fav ? 'Quitar de favoritos' : 'Añadir a favoritos';
    favBtn.classList.toggle('is-fav', fav);
    favBtn.setAttribute('aria-pressed', fav ? 'true' : 'false');
  }

  function paintEpg(nn: NowNext): void {
    const now = Date.now();
    const has = !!(nn.now || nn.next);
    dNoGuide.classList.toggle('hidden', has);
    dNow.classList.toggle('hidden', !nn.now);
    dNext.classList.toggle('hidden', !nn.next);
    if (nn.now) {
      dNowTitle.textContent = nn.now.title;
      dNowTime.textContent = formatRange(nn.now.start, nn.now.stop);
      dBarFill.style.width = Math.round(progressFraction(nn.now, now) * 100) + '%';
    }
    if (nn.next) {
      dNextTitle.textContent = nn.next.title;
      dNextTime.textContent = formatRange(nn.next.start, nn.next.stop);
    }
  }

  function setDetail(ch: Channel | null): void {
    const same = ch === detailCh;
    detailCh = ch;
    dBody.classList.toggle('hidden', !ch);
    dEmpty.classList.toggle('hidden', !!ch);
    if (!ch) {
      detailToken++;
      hideEpg();
      return;
    }
    const nv = versionCount(ch);
    verBtn.classList.toggle('hidden', nv < 2);
    verLabel.textContent = 'Versiones (' + nv + ')';
    paintFav();
    if (same && dName.textContent === ch.name) {
      loadEpg(ch);
      return;
    }
    updateLogo(dLogo, ch.name, ch.logo);
    dName.textContent = ch.name;
    dGroup.textContent = groupLabel(ch.group);
    hideEpg();
    loadEpg(ch);
  }

  function hideEpg(): void {
    dNow.classList.add('hidden');
    dNext.classList.add('hidden');
    dNoGuide.classList.add('hidden');
  }

  function loadEpg(ch: Channel): void {
    const tok = ++detailToken;
    getNowNext(ch).then(
      (nn) => {
        if (destroyed || tok !== detailToken || detailCh !== ch) return;
        paintEpg(nn);
      },
      () => {
        if (!destroyed && tok === detailToken) {
          hideEpg();
          dNoGuide.classList.remove('hidden');
        }
      },
    );
  }

  const unsubEpg = subscribeEpg(() => {
    if (!destroyed && detailCh) loadEpg(detailCh);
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
      text: 'Elige un canal, pulsa → y OK en «Añadir a favoritos» (o la tecla Menú).',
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
    renderHeader();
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
    renderHeader();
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

  function onHead(id: 'search' | 'lists' | 'settings'): void {
    if (id === 'lists') {
      openPageStop('lists');
      return;
    }
    if (id === 'settings') {
      openPageStop('settings');
      return;
    }
    const i = selectedCatIndex();
    if (i >= 0) lastCat = i;
    section = 'search';
    group = '';
    hiddenChannels = [];
    renderHeader();
    catVl.invalidate();
    renderCenter(false);
    searchInput.focus();
  }

  function applyQuery(q: string): void {
    query = q;
    results = q.trim() ? searchChannels(q) : [];
    if (section === 'search') {
      renderTitle();
      renderSort();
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
  function footText(target: HTMLElement | null): string {
    if (target && catsCol.contains(target)) {
      return target === catSearch
        ? 'Escribe para filtrar las categorías · ↓ ver la lista · Atrás: borrar o ir al inicio'
        : '→ u OK: ver los canales · Menú: ocultar o borrar el grupo · Atrás: inicio';
    }
    if (target && target === pvBox) return 'OK: pantalla completa · ← canales · ↓ favorito · Atrás: inicio';
    if (target && detailCol.contains(target)) return '← canales · OK: marcar o quitar el favorito · Atrás: inicio';
    if (target && chansCol.contains(target)) {
      const ch = chEl.contains(target) ? channelOfRow(target) : null;
      if (ch && previewShows(ch)) return 'OK: pantalla completa · → vista previa · Menú: favorito · Atrás: inicio';
      return 'OK: vista previa · OK otra vez: pantalla completa · Menú: favorito · Atrás: inicio';
    }
    return '← → columnas · ↑ ↓ moverse · OK: elegir · Atrás: inicio';
  }

  function refreshFoot(): void {
    const f = footText(document.activeElement as HTMLElement | null);
    if (foot.textContent !== f) foot.textContent = f;
  }

  const onFocusIn = (ev: FocusEvent): void => {
    if (destroyed) return;
    const t = ev.target as HTMLElement | null;
    if (!t) return;
    refreshFoot();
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
  foot.textContent = footText(null);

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
    pvLabel.classList.toggle('hidden', !on);
    pvBox.classList.toggle('is-live', on);
    if (on && p && p.channel) {
      const idx = pvList.indexOf(p.channel);
      const t = (idx >= 0 ? String(idx + 1) + ' · ' : '') + p.channel.name;
      if (pvLabel.textContent !== t) pvLabel.textContent = t;
    }
    refreshFoot();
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
   * todo sube a la cabecera). Primero se mueve por la lista virtual; después entre los controles de la misma columna.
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
    else if (dir === 'up') headBtns[headDefs[0].id].focus();
  }

  const unhook = registerKeyHook((ev) => {
    if (destroyed || app.isPlayerOpen()) return false;
    const ae = document.activeElement as HTMLElement | null;
    if (!ae || ev.shiftKey) return false;
    const a = mapKey(ev);
    if (a === 'up' || a === 'down') {
      const col = catsCol.contains(ae) ? catsCol : chansCol.contains(ae) ? chansCol : detailCol.contains(ae) ? detailCol : null;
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
    if (ae === pvBox) {
      if (a === 'left') {
        const target = detailCh || (pv && pv.channel);
        if (!(target && focusChannel(target))) focusCats();
        return true;
      }
      if (a === 'right') return true;
      return false;
    }
    if (ae === favBtn || ae === verBtn) {
      if (a === 'left') {
        if (!(detailCh && focusChannel(detailCh))) focusCats();
        return true;
      }
      if (a === 'right') return true;
      return false;
    }
    if (emptyHost.contains(ae) && a === 'left' && emptyHost.querySelector('button') === ae) {
      focusCats();
      return true;
    }
    if (a === 'left' && ae.getAttribute('data-focus-key') === 'tv-sort:name') {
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
      renderHeader();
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
      renderHeader();
      renderCats(true);
      paintFav();
      if (section === 'favorites') {
        renderTitle();
        renderBody(true);
      } else if (!chEl.classList.contains('hidden')) chVl.invalidate();
    } else if (ev === 'recents') {
      renderHeader();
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
  const unsubGuide = subscribeEpg(() => {
    if (!destroyed && !chEl.classList.contains('hidden')) chVl.invalidate();
  });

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
        onHead('search');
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
    },
    destroy(): void {
      destroyed = true;
      stopPreview();
      nowLines.destroy();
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
      unsubGuide();
      unsubSleep();
      unhook();
      catVl.destroy();
      chVl.destroy();
    },
  };
}
