/**
 * Shell de TV: pantalla de canales en tres columnas, sin scroll de página.
 *   1. Categorías (Todos, Favoritos, Recientes y los grupos de la lista con su número de canales).
 *   2. Canales de la categoría elegida (lista virtual compacta).
 *   3. Detalle del canal enfocado (logo, nombre, grupo, en directo, ahora/después de la guía).
 * Arriba, una cabecera fina con la marca, la lista activa, los accesos a Buscar / Listas / Ajustes y la hora.
 *
 * Mando: ← → cambian de columna, ↑ ↓ se mueven dentro de ella. Al enfocar una categoría (parada de ~0,2 s) la columna
 * central se filtra sola; Intro o → en una categoría pasan a sus canales. Intro en un canal lo abre a pantalla
 * completa. Menú marca/desmarca el favorito de un canal o abre las acciones (ocultar, borrar) de un grupo. Atrás sube de
 * columna: canales → categorías → «Todos» → salir. El foco vuelve EXACTAMENTE a la misma fila (por canal, no por
 * posición) al cerrar el reproductor.
 */
import type { Channel, SortSetting } from '../types';
import { mapKey, pickNeighbor } from '../nav';
import { getNowNext, subscribeEpg } from '../epg';
import { formatRange, progressFraction } from '../epgLogic';
import type { NowNext } from '../epgLogic';
import {
  getActiveList,
  getAllChannels,
  getFavoriteChannels,
  getGroupChannels,
  getGroups,
  getHiddenGroups,
  getRecentChannels,
  getSort,
  isCurrentChannel,
  isFavorite,
  isGroupHidden,
  loadHiddenGroupChannels,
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
  registerShell,
} from './shared';
import type { AppContext, Shell } from './shared';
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
const CHAN_PITCH_REM = 2.6;
const CAT_PITCH_REM = 2.4;
const SEARCH_DEBOUNCE = 200;
const SELECT_DELAY = 200;
const DETAIL_DELAY = 70;
const CLOCK_MS = 15000;

function isMenuKey(ev: KeyboardEvent): boolean {
  return ev.key === 'ContextMenu' || ev.key === 'Menu' || (ev.keyCode === 82 && ev.key !== 'r' && ev.key !== 'R');
}

function pitchFor(rem: number): number {
  let fs = 14;
  try {
    fs = parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 14;
  } catch (_e) {
    fs = 14;
  }
  return Math.max(24, Math.round(fs * rem));
}

export function createTvShell(app: AppContext): Shell {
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
  const catsCol = h('nav', { class: 'tv-cats', attrs: { 'data-focus-zone': 'cats', 'aria-label': 'Categorías' } }, catTitle, groupTools.el, catEl);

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

  /* ---------------- columna 3: detalle ---------------- */
  const dLogo = createLogo('tv-d-logo');
  const dName = h('h2', { class: 'tv-d-name' });
  const dGroup = h('p', { class: 'tv-d-group' });
  const dLive = h('span', { class: 'badge-live' }, h('span', { class: 'dot' }), 'En directo');
  const dNowTitle = h('div', { class: 'tv-d-ptitle' });
  const dNowTime = h('div', { class: 'tv-d-ptime muted' });
  const dBar = h('div', { class: 'tv-d-bar' });
  const dBarFill = h('div', { class: 'tv-d-barfill' });
  dBar.appendChild(dBarFill);
  const dNextTitle = h('div', { class: 'tv-d-ptitle' });
  const dNextTime = h('div', { class: 'tv-d-ptime muted' });
  const dNow = h('div', { class: 'tv-d-prog' }, h('div', { class: 'tv-d-k', text: 'Ahora' }), dNowTitle, dNowTime, dBar);
  const dNext = h('div', { class: 'tv-d-prog' }, h('div', { class: 'tv-d-k', text: 'Después' }), dNextTitle, dNextTime);
  const dEpg = h('div', { class: 'tv-d-epg hidden' }, dNow, dNext);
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
  const dHint = h('p', { class: 'tv-d-hint muted', text: 'Pulsa OK para ver el canal a pantalla completa.' });
  const dBody = h(
    'div',
    { class: 'tv-d-body hidden' },
    h('div', { class: 'tv-d-top' }, dLogo, h('div', { class: 'tv-d-id' }, dName, dGroup, dLive)),
    dEpg,
    dHint,
    favBtn,
  );
  const dEmpty = h('p', { class: 'tv-d-empty muted', text: 'Elige un canal para ver sus detalles.' });
  const detailCol = h('aside', { class: 'tv-detail', attrs: { 'data-focus-zone': 'detail', 'aria-label': 'Detalle del canal' } }, dBody, dEmpty);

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
    rowHeight: pitchFor(CAT_PITCH_REM),
    renderer: catRenderer,
    onActivate: (_i, c) => {
      applyCat(c);
      enterChannels();
    },
  });
  const chVl: VirtualList<Channel> = createVirtualList<Channel>(chEl, {
    rowHeight: pitchFor(CHAN_PITCH_REM),
    renderer: createTvChannelRenderer({ isFavorite, isCurrent: isCurrentChannel }),
    onActivate: (_i, ch) => play(ch, currentList(), focusChannel),
  });

  function applyPitch(): void {
    catVl.setRowHeight(pitchFor(CAT_PITCH_REM));
    chVl.setRowHeight(pitchFor(CHAN_PITCH_REM));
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
    return out;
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

  function play(ch: Channel, list: Channel[], restore: (current: Channel) => boolean): void {
    app.openChannel(ch, list, restore);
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
    catVl.setItems(buildCats(), { keepScroll });
    catVl.refresh();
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
    dEpg.classList.toggle('hidden', !has);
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
      return;
    }
    paintFav();
    if (same && dName.textContent === ch.name) {
      loadEpg(ch);
      return;
    }
    updateLogo(dLogo, ch.name, ch.logo);
    dName.textContent = ch.name;
    dGroup.textContent = groupLabel(ch.group);
    dEpg.classList.add('hidden');
    loadEpg(ch);
  }

  function loadEpg(ch: Channel): void {
    const tok = ++detailToken;
    getNowNext(ch).then(
      (nn) => {
        if (destroyed || tok !== detailToken || detailCh !== ch) return;
        paintEpg(nn);
      },
      () => {
        if (!destroyed && tok === detailToken) dEpg.classList.add('hidden');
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
        { label: 'Gestionar listas', primary: true, autofocus: true, onClick: () => app.openPage('lists') },
        { label: 'Añadir lista', onClick: () => openImportPage(app) },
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
      app.openPage('lists');
      return;
    }
    if (id === 'settings') {
      app.openPage('settings');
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
      return '→ u OK: ver los canales · Menú: ocultar o borrar el grupo · Atrás: volver a «Todos»';
    }
    if (target && detailCol.contains(target)) return '← volver a los canales · OK: marcar o quitar el favorito · Atrás: categorías';
    if (target && chansCol.contains(target)) return '← categorías · → detalle · OK: ver el canal · Menú: favorito · Atrás: categorías';
    return '← → columnas · ↑ ↓ moverse · OK: elegir · Atrás: volver';
  }

  const onFocusIn = (ev: FocusEvent): void => {
    if (destroyed) return;
    const t = ev.target as HTMLElement | null;
    if (!t) return;
    const f = footText(t);
    if (foot.textContent !== f) foot.textContent = f;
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
    const found = col.querySelectorAll('button, input, [data-vl-item]');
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
        if (!dBody.classList.contains('hidden')) {
          const row = channelOfRow(ae);
          if (row && row !== detailCh) {
            window.clearTimeout(detailTimer);
            detailTimer = 0;
            setDetail(row);
          }
          favBtn.focus();
        }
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
    if (ae === favBtn) {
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
      render(ev === 'lists');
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
      if (getSort() === 'recent' && section !== 'recents') {
        // El orden "Último visto" cambia al reproducir: se rehace la lista (el reproductor la tapa).
        if (section === 'search') results = query.trim() ? searchChannels(query) : [];
        lastAll = getAllChannels();
        renderBody(true);
      } else if (section === 'recents') {
        renderTitle();
        renderBody(true);
      } else if (!chEl.classList.contains('hidden')) chVl.invalidate();
    }
  });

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
    handleBack(): boolean {
      const ae = document.activeElement as HTMLElement | null;
      const inCats = !!ae && catsCol.contains(ae);
      if (!inCats) {
        // Desde canales, detalle o cabecera: se sube a la columna de categorías.
        return focusCats();
      }
      if (hiddenView) {
        leaveHiddenView();
        return true;
      }
      if (section !== 'all') {
        window.clearTimeout(selectTimer);
        selectTimer = 0;
        applyCat({ kind: 'all', name: '', label: 'Todos', count: 0 });
        focusCats();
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
      hiddenChannels = [];
      window.clearTimeout(searchTimer);
      window.clearTimeout(selectTimer);
      window.clearTimeout(detailTimer);
      window.clearTimeout(resizeTimer);
      window.clearInterval(clockTimer);
      window.removeEventListener('resize', onResize);
      searchInput.removeEventListener('input', onSearchInput);
      el.removeEventListener('focusin', onFocusIn);
      unsub();
      unsubEpg();
      unhook();
      catVl.destroy();
      chVl.destroy();
    },
  };
}

registerShell('tv', createTvShell);
