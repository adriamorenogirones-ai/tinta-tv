/**
 * Shell de TV (y provisional de móvil mientras no exista mobile.ts): barra lateral Todos / Grupos / Favoritos /
 * Recientes / Buscar / Listas / Ajustes, estantería "Continuar viendo" y listas virtuales de canales y grupos.
 *
 * Mando sin ratón: Intro abre; en una fila de canal, → lleva a la estrella (Intro la marca) y ← vuelve a la fila;
 * la tecla Menú también marca/desmarca el favorito. El foco vuelve EXACTAMENTE a la misma fila (por canal, no por
 * posición) al cerrar el reproductor, y al grupo de origen al salir de un grupo.
 */
import type { Channel, SortSetting } from '../types';
import { mapKey } from '../nav';
import {
  getActiveList,
  getAllChannels,
  getFavoriteChannels,
  getGroupChannels,
  getGroups,
  getHiddenChannelCount,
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
import { MOBILE_ROW_PITCH, TV_ROW_PITCH, createVirtualList } from './virtualList';
import type { VirtualList } from './virtualList';
import {
  channelOfRow,
  channelsLabel,
  createChannelRenderer,
  createGroupRenderer,
  emptyState,
  formatInt,
  groupLabel,
  groupOfRow,
  hasPage,
  moreOfRow,
  registerKeyHook,
  registerShell,
  starOfRow,
} from './shared';
import type { AppContext, GroupItem, Shell } from './shared';
import { openImportPage } from './importView';
import { createSortBar } from './sortBar';
import { createGroupToolbar, openGroupActions, openGroupsManager } from './groupsView';

type Section = 'all' | 'groups' | 'group' | 'favorites' | 'recents' | 'search';

interface NavDef {
  id: 'all' | 'groups' | 'favorites' | 'recents' | 'search' | 'lists' | 'settings';
  label: string;
  icon: IconName;
}

const SHELF_MAX = 8;
const SEARCH_DEBOUNCE = 200;

function isMenuKey(ev: KeyboardEvent): boolean {
  return ev.key === 'ContextMenu' || ev.key === 'Menu' || (ev.keyCode === 82 && ev.key !== 'r' && ev.key !== 'R');
}

export function createTvShell(app: AppContext): Shell {
  let destroyed = false;
  let section: Section = 'all';
  let group = '';
  let query = '';
  let results: Channel[] = [];
  let searchTimer = 0;
  let lastAll: Channel[] = [];
  /** U2: vista "Grupos ocultos": lista los grupos ocultos y, al abrir uno, sus canales (leídos de la base solo entonces). */
  let hiddenView = false;
  let hiddenChannels: Channel[] = [];
  let hiddenToken = 0;
  const navBtns: { [id: string]: HTMLButtonElement } = {};
  const navCounts: { [id: string]: HTMLElement } = {};

  /* ---------------- DOM ---------------- */
  const navDefs: NavDef[] = [
    { id: 'all', label: 'Todos', icon: 'tv' },
    { id: 'groups', label: 'Grupos', icon: 'folder' },
    { id: 'favorites', label: 'Favoritos', icon: 'star' },
    { id: 'recents', label: 'Recientes', icon: 'history' },
    { id: 'search', label: 'Buscar', icon: 'search' },
    { id: 'lists', label: 'Listas', icon: 'list' },
  ];
  if (hasPage('settings')) navDefs.push({ id: 'settings', label: 'Ajustes', icon: 'settings' });

  const listName = h('div', { class: 'sidebar-list' });
  const sidebar = h(
    'nav',
    { class: 'sidebar', attrs: { 'data-focus-zone': 'sidebar', 'aria-label': 'Secciones' } },
    h('div', { class: 'sidebar-brand' }, brandWordmark(24)),
    listName,
  );
  for (let i = 0; i < navDefs.length; i++) {
    const d = navDefs[i];
    const count = h('span', { class: 'nav-count hidden' });
    const b = h(
      'button',
      { class: 'nav-item', attrs: { type: 'button', 'data-focus-key': 'nav:' + d.id }, on: { click: () => onNav(d.id) } },
      icon(d.icon, { size: 24 }),
      h('span', { class: 'nav-label', text: d.label }),
      count,
    );
    navBtns[d.id] = b;
    navCounts[d.id] = count;
    sidebar.appendChild(b);
  }

  const title = h('h1', { class: 'tv-h1' });
  const sub = h('p', { class: 'tv-sub muted' });
  const titleBox = h('div', { class: 'tv-title' }, title, sub);

  const shelfRow = h('div', { class: 'shelf-row', attrs: { role: 'list' } });
  const shelf = h('section', { class: 'shelf hidden', attrs: { 'aria-label': 'Continuar viendo' } }, h('h2', { class: 'shelf-title', text: 'Continuar viendo' }), shelfRow);

  const searchInput = h('input', {
    class: 'input',
    attrs: { type: 'text', placeholder: 'Buscar por nombre o grupo…', 'aria-label': 'Buscar canales', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', 'data-focus-key': 'search-input' },
  });
  const searchBox = h('div', { class: 'tv-search hidden' }, searchInput);
  const sortBar = createSortBar({ get: getSort, set: (m: SortSetting) => setSort(m), keyPrefix: 'tv-sort' });

  const chEl = h('div', { class: 'tv-list hidden', attrs: { 'aria-label': 'Canales' } });
  const grpEl = h('div', { class: 'tv-list hidden', attrs: { 'aria-label': 'Grupos' } });
  const emptyHost = h('div', { class: 'tv-empty hidden' });
  const groupTools = createGroupToolbar({ keyPrefix: 'tv-gt', onOpenHidden: () => openHiddenView(), onLeaveHidden: () => leaveHiddenView() });
  const stage = h('div', { class: 'tv-stage' }, chEl, grpEl, emptyHost);
  const hint = h('div', { class: 'tv-hint muted' });
  const main = h('main', { class: 'tv-main', attrs: { 'data-focus-zone': 'main' } }, titleBox, shelf, searchBox, sortBar.el, groupTools.el, stage, hint);
  const el = h('div', { class: 'tv-layout' }, sidebar, main);

  const pitch = app.mode() === 'tv' ? TV_ROW_PITCH : MOBILE_ROW_PITCH;
  const chVl: VirtualList<Channel> = createVirtualList<Channel>(chEl, {
    rowHeight: pitch,
    renderer: createChannelRenderer({ isFavorite, isCurrent: isCurrentChannel }),
    onActivate: (_i, ch, ev) => {
      const t = ev.target as HTMLElement | null;
      if (t && t.closest && t.closest('.row-fav')) {
        toggleFavorite(ch);
        return;
      }
      play(ch, currentList(), focusChannel);
    },
  });
  const grpVl: VirtualList<GroupItem> = createVirtualList<GroupItem>(grpEl, {
    rowHeight: pitch,
    renderer: createGroupRenderer(),
    onActivate: (_i, g, ev) => {
      const t = ev.target as HTMLElement | null;
      if (t && t.closest && t.closest('.row-more')) {
        openActions(g);
        return;
      }
      openGroup(g.name, true);
    },
  });

  /* ---------------- datos de la sección ---------------- */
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

  function play(ch: Channel, list: Channel[], restore: (current: Channel) => boolean): void {
    app.openChannel(ch, list, restore);
  }

  /* ---------------- foco ---------------- */
  function focusChannel(ch: Channel): boolean {
    if (!chEl.classList.contains('hidden')) {
      const idx = chVl.getItems().indexOf(ch);
      if (idx >= 0 && chVl.focusIndex(idx)) return true;
    }
    return focusShelf(ch) || focusNav();
  }

  function focusShelf(ch: Channel): boolean {
    const cards = shelfRow.children;
    for (let i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-focus-key') === 'shelf:' + ch.url) {
        (cards[i] as HTMLElement).focus();
        return document.activeElement === cards[i];
      }
    }
    return false;
  }

  function focusNav(): boolean {
    const id = section === 'group' ? 'groups' : section;
    const b = navBtns[id];
    if (b) b.focus();
    return !!b && document.activeElement === b;
  }

  function focusGroup(name: string): boolean {
    const items = grpVl.getItems();
    for (let i = 0; i < items.length; i++) if (items[i].name === name) return grpVl.focusIndex(i);
    return false;
  }

  /* ---------------- render ---------------- */
  function renderSidebar(): void {
    const l = getActiveList();
    listName.textContent = l ? l.name + ' · ' + channelsLabel(getAllChannels().length) : 'Sin lista';
    const favN = getFavoriteChannels().length;
    const recN = getRecentChannels().length;
    setCount('favorites', favN);
    setCount('recents', recN);
    const selected = section === 'group' ? 'groups' : section;
    for (const id in navBtns) {
      const on = id === selected;
      navBtns[id].classList.toggle('is-active', on);
      if (on) navBtns[id].setAttribute('aria-current', 'page');
      else navBtns[id].removeAttribute('aria-current');
    }
  }

  function setCount(id: string, n: number): void {
    const c = navCounts[id];
    if (!c) return;
    c.textContent = String(n);
    c.classList.toggle('hidden', n <= 0);
  }

  function sectionTitle(): { t: string; s: string } {
    const total = getAllChannels().length;
    switch (section) {
      case 'groups':
        return hiddenView ? { t: 'Grupos ocultos', s: countGroups() + ' · ' + channelsLabel(getHiddenChannelCount()) + ' fuera de las listas y la búsqueda' } : { t: 'Grupos', s: countGroups() };
      case 'group':
        return { t: groupLabel(group), s: (hiddenView ? 'Grupo oculto · ' : 'Grupo · ') + channelsLabel(currentList().length) };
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

  function countGroups(): string {
    const n = hiddenView ? getHiddenGroups().length : getGroups().length;
    return n + (n === 1 ? ' grupo' : ' grupos');
  }

  function renderTitle(): void {
    const t = sectionTitle();
    title.textContent = t.t;
    sub.textContent = t.s;
    let msg = '';
    if (section === 'groups') msg = 'Intro abre el grupo · → acciones del grupo (ocultar, borrar) · Menú también';
    else if (section === 'search') msg = 'Intro reproduce · → marca favorito ★ · Atrás sale del campo';
    else msg = 'Intro reproduce · → marca favorito ★ (Intro en la estrella)' + (section === 'group' ? ' · Atrás vuelve a Grupos' : '');
    hint.textContent = msg;
  }

  function renderShelf(): void {
    const rec = getRecentChannels();
    const visible = rec.length > 0 && (section === 'all' || section === 'groups' || section === 'favorites');
    const ae = document.activeElement as HTMLElement | null;
    const key = ae && shelfRow.contains(ae) ? ae.getAttribute('data-focus-key') : null;
    shelf.classList.toggle('hidden', !visible);
    clear(shelfRow);
    if (!visible) return;
    const n = Math.min(SHELF_MAX, rec.length);
    for (let i = 0; i < n; i++) {
      const ch = rec[i];
      const logo = createLogo();
      updateLogo(logo, ch.name, ch.logo);
      const card = h(
        'button',
        {
          class: 'card shelf-card',
          attrs: { type: 'button', role: 'listitem', 'data-focus-key': 'shelf:' + ch.url, 'aria-label': (i === 0 ? 'Continuar viendo ' : '') + ch.name },
          on: { click: () => play(ch, rec, (cur) => focusShelf(cur) || focusChannel(cur)) },
        },
        logo,
        h('span', { class: 'card-title', text: ch.name }),
        h('span', { class: 'card-tag', text: i === 0 ? 'Continuar viendo' : groupLabel(ch.group) }),
      );
      shelfRow.appendChild(card);
    }
    if (key) {
      const again = shelfRow.querySelector('[data-focus-key="' + key.replace(/"/g, '\\"') + '"]') as HTMLElement | null;
      if (again) again.focus();
    }
  }

  function renderBody(keepScroll: boolean): void {
    let empty: HTMLElement | null = null;
    let showCh = false;
    let showGrp = false;
    const total = getAllChannels().length;
    const hid = getHiddenGroups().length;
    if (section === 'groups' && hiddenView && hid > 0) {
      showGrp = true;
    } else if (total === 0 && hid > 0 && section !== 'favorites' && section !== 'group') {
      empty = emptyAllHidden();
    } else if (total === 0 && !(section === 'group' && hiddenView) && section !== 'favorites') {
      empty = emptyAll();
    } else if (section === 'groups') {
      showGrp = true;
    } else if (section === 'search' && query.trim() === '') {
      empty = emptySearch(false);
    } else if (section === 'search' && results.length === 0) {
      empty = emptySearch(true);
    } else {
      const items = currentList();
      if (items.length === 0 && section === 'group' && hiddenView) empty = emptyState({ icon: 'folder', title: 'Cargando los canales del grupo…', actions: [{ label: 'Volver a Grupos ocultos', primary: true, autofocus: true, onClick: () => handleBackHidden() }] });
      else if (items.length === 0) empty = section === 'favorites' ? emptyFav() : section === 'recents' ? emptyRecents() : emptyAll();
      else showCh = true;
    }
    chEl.classList.toggle('hidden', !showCh);
    grpEl.classList.toggle('hidden', !showGrp);
    emptyHost.classList.toggle('hidden', !empty);
    clear(emptyHost);
    if (empty) emptyHost.appendChild(empty);
    if (showCh) {
      chVl.setItems(currentList(), { keepScroll });
      chVl.refresh();
    }
    if (showGrp) {
      const gs: GroupItem[] = (hiddenView ? getHiddenGroups() : getGroups()).map((g) => ({ name: g.name, count: g.count }));
      grpVl.setItems(gs, { keepScroll });
      grpVl.refresh();
    }
  }

  function render(keepScroll: boolean): void {
    if (destroyed) return;
    renderSidebar();
    renderTitle();
    renderShelf();
    searchBox.classList.toggle('hidden', section !== 'search');
    renderSort();
    lastAll = getAllChannels();
    groupTools.el.classList.toggle('hidden', !(section === 'groups' || (section === 'group' && hiddenView)));
    if (section === 'groups' || section === 'group') groupTools.update(hiddenView);
    renderBody(keepScroll);
  }

  /** El control de orden solo tiene sentido donde la lista de canales se ordena (no en Grupos ni en Recientes). */
  function renderSort(): void {
    const show = section === 'all' || section === 'group' || section === 'favorites' || (section === 'search' && query.trim() !== '');
    sortBar.el.classList.toggle('hidden', !show);
    sortBar.update();
  }

  /* ---------------- estados vacíos (siempre con salida) ---------------- */
  function showAll(): void {
    setSection('all');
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
      text: 'En un canal, pulsa → para ir a su estrella ★ y Intro para marcarla.',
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

  /* ---------------- navegación entre secciones ---------------- */
  function setSection(s: Section): void {
    section = s;
    if (s !== 'group') group = '';
    if (s !== 'groups' && s !== 'group') hiddenView = false;
    if (s !== 'group') hiddenChannels = [];
    render(false);
  }

  function openHiddenView(): void {
    hiddenView = true;
    section = 'groups';
    group = '';
    render(false);
    focusFirstRow();
  }

  function leaveHiddenView(): void {
    hiddenView = false;
    hiddenChannels = [];
    section = 'groups';
    group = '';
    render(false);
    focusFirstRow();
  }

  function handleBackHidden(): void {
    setSection('groups');
    focusFirstRow();
  }

  function openActions(g: GroupItem): void {
    openGroupActions(g.name, g.count, hiddenView, () => {
      if (!destroyed) focusFirstRow();
    });
  }

  function focusFirstRow(): void {
    if (!chEl.classList.contains('hidden') && chVl.getItems().length) chVl.focusIndex(0);
    else if (!grpEl.classList.contains('hidden') && grpVl.getItems().length) grpVl.focusIndex(0);
    else {
      const b = emptyHost.querySelector('button') as HTMLElement | null;
      if (b) b.focus();
    }
  }

  function openGroup(name: string, focusRows: boolean): void {
    section = 'group';
    group = name;
    if (hiddenView) {
      // Canales de un grupo oculto: se leen de la base ahora y se sueltan al salir de la vista.
      hiddenChannels = [];
      const tok = ++hiddenToken;
      loadHiddenGroupChannels(name).then((list) => {
        if (destroyed || tok !== hiddenToken || section !== 'group' || group !== name) return;
        hiddenChannels = list;
        render(false);
        if (focusRows) chVl.focusIndex(0);
      });
    }
    render(false);
    if (focusRows && !hiddenView) chVl.focusIndex(0);
  }

  function onNav(id: NavDef['id']): void {
    if (id === 'lists') {
      app.openPage('lists');
      return;
    }
    if (id === 'settings') {
      app.openPage('settings');
      return;
    }
    setSection(id);
    if (id === 'search') searchInput.focus();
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

  /* ---------------- mando: estrella en la fila ---------------- */
  const unhook = registerKeyHook((ev) => {
    if (destroyed || app.isPlayerOpen()) return false;
    const ae = document.activeElement as HTMLElement | null;
    if (ae && main.contains(ae) && !ae.classList.contains('row-fav') && mapKey(ev) === 'left' && !ev.shiftKey) {
      // ← desde el contenido (en su borde izquierdo) va al ítem ACTIVO de la barra lateral, no al vecino geométrico.
      const isInput = ae.tagName === 'INPUT';
      const first = ae.parentElement === shelfRow ? shelfRow.firstChild === ae : !shelfRow.contains(ae);
      const emptyFirst = emptyHost.contains(ae) ? emptyHost.querySelector('button') === ae : true;
      if (!isInput && first && emptyFirst && focusNav()) return true;
    }
    if (ae && grpEl.contains(ae)) {
      const ga = mapKey(ev);
      if (ae.classList.contains('row-more')) {
        if (ga === 'left') {
          const row = ae.closest('.row-group') as HTMLElement | null;
          if (row) row.focus();
          return true;
        }
        if (ga === 'right') return true;
        return false;
      }
      const grow = ae.closest('.row-group');
      if (grow) {
        if (ga === 'right' && ae === grow) {
          const more = moreOfRow(grow);
          if (more) more.focus();
          return true;
        }
        if (isMenuKey(ev) && !hasToastAction()) {
          const gi = groupOfRow(ae);
          if (gi) {
            openActions(gi);
            return true;
          }
        }
      }
      return false;
    }
    if (!ae || !chEl.contains(ae)) return false;
    const a = mapKey(ev);
    if (ae.classList.contains('row-fav')) {
      if (a === 'left') {
        const row = ae.closest('.row-channel') as HTMLElement | null;
        if (row) row.focus();
        return true;
      }
      if (a === 'right') return true;
      if (a === 'up' || a === 'down') {
        if (chVl.moveFocus(a)) {
          const star = starOfRow(document.activeElement);
          if (star) star.focus();
        }
        return true;
      }
      return false;
    }
    const row = ae.closest('.row-channel');
    if (!row) return false;
    if (a === 'right' && ae === row) {
      const star = starOfRow(row);
      if (star) star.focus();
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
  });

  /* ---------------- estado global ---------------- */
  const unsub = subscribeState((ev) => {
    if (destroyed) return;
    if (ev === 'lists' && getAllChannels() === lastAll) {
      // Renombrar, añadir o borrar OTRA lista: los canales no cambian, basta con repintar barra lateral y títulos.
      renderSidebar();
      renderTitle();
    } else if (ev === 'sort') {
      if (section === 'search') results = query.trim() ? searchChannels(query) : [];
      render(false);
    } else if (ev === 'active' || ev === 'lists') {
      if (hiddenView && getHiddenGroups().length === 0) {
        hiddenView = false;
        hiddenChannels = [];
        if (section === 'group') section = 'groups';
        group = '';
      } else if (section === 'group' && !hiddenView && getGroupChannels(group).length === 0) {
        section = 'groups';
        group = '';
      } else if (section === 'group' && hiddenView && !isGroupHidden(group)) {
        section = 'groups';
        group = '';
      }
      if (section === 'search') results = query.trim() ? searchChannels(query) : [];
      render(ev === 'lists');
    } else if (ev === 'favorites') {
      renderSidebar();
      if (section === 'favorites') {
        renderTitle();
        renderShelf();
        renderBody(true);
      } else {
        renderShelf();
        if (!chEl.classList.contains('hidden')) chVl.invalidate();
      }
    } else if (ev === 'recents') {
      renderSidebar();
      renderShelf();
      if (getSort() === 'recent' && section !== 'recents' && section !== 'groups') {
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

  render(false);

  return {
    el,
    focusDefault(): boolean {
      const first = shelfRow.firstChild as HTMLElement | null;
      if (!shelf.classList.contains('hidden') && first) {
        first.focus();
        return document.activeElement === first;
      }
      if (!chEl.classList.contains('hidden') && chVl.getItems().length) return chVl.focusIndex(0);
      if (!grpEl.classList.contains('hidden') && grpVl.getItems().length) return grpVl.focusIndex(0);
      const b = emptyHost.querySelector('button') as HTMLElement | null;
      if (b) {
        b.focus();
        return true;
      }
      return focusNav();
    },
    handleBack(): boolean {
      if (section === 'groups' && hiddenView) {
        leaveHiddenView();
        return true;
      }
      if (section === 'group') {
        const g = group;
        setSection('groups');
        if (!focusGroup(g)) focusFirstRow();
        return true;
      }
      return false;
    },
    onShow(): void {
      chVl.refresh();
      grpVl.refresh();
    },
    destroy(): void {
      destroyed = true;
      hiddenChannels = [];
      window.clearTimeout(searchTimer);
      searchInput.removeEventListener('input', onSearchInput);
      unsub();
      unhook();
      chVl.destroy();
      grpVl.destroy();
    },
  };
}

registerShell('tv', createTvShell);
