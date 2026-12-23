/**
 * Shell móvil (iPhone / Android): cabecera con el selector de lista activa, tabs inferiores
 * Canales / Grupos / Favoritos / Ajustes, "Continuar viendo", búsqueda con debounce, recientes y listas virtuales.
 *
 * - Canales: tarjeta "Continuar viendo", búsqueda (200 ms), botón de recientes y la lista completa.
 * - Grupos: lista de grupos; al abrir uno se ven sus canales con cabecera "Atrás".
 * - Favoritos: con estado vacío que lleva de vuelta a los canales.
 * - Ajustes: monta la página 'settings' (T13) dentro de la pestaña si está registrada; mientras tanto ofrece
 *   Listas, Añadir lista y un "Acerca de" básico, sin botones muertos.
 *
 * "Atrás" del sistema (gesto de iOS) pasa por handleBack: sale del grupo, de recientes o de la búsqueda y,
 * desde otra pestaña, vuelve a Canales; main.ts se encarga de no salir de la app.
 * Al cambiar de modo en vivo la pestaña y el grupo se recuerdan para el siguiente montaje.
 */
import type { Channel, SortSetting } from '../types';
import { mapKey } from '../nav';
import {
  getActiveId,
  getActiveList,
  getAllChannels,
  getFavoriteChannels,
  getGroupChannels,
  getGroups,
  getHiddenChannelCount,
  getHiddenGroups,
  getLastChannel,
  getLists,
  getRecentChannels,
  getSort,
  isCurrentChannel,
  isFavorite,
  isGroupHidden,
  loadHiddenGroupChannels,
  searchChannels,
  setActiveList,
  setSort,
  subscribeState,
  toggleFavorite,
} from '../state';
import { hasVod } from '../vod';
import { clear, h, icon } from './dom';
import { brandWordmark } from './brand';
import type { IconName } from './dom';
import { openDialog } from './dialog';
import type { DialogHandle } from './dialog';
import { createLogo, updateLogo } from './logo';
import { toast } from './toast';
import { MOBILE_ROW_PITCH, createVirtualList } from './virtualList';
import type { VirtualList } from './virtualList';
import {
  channelOfRow,
  channelsLabel,
  createChannelRenderer,
  createGroupRenderer,
  emptyState,
  formatInt,
  getPage,
  groupLabel,
  registerKeyHook,
  registerShell,
  starOfRow,
} from './shared';
import type { AppContext, GroupItem, Shell } from './shared';
import { openImportPage } from './importView';
import { createSortBar } from './sortBar';
import { createGroupToolbar, openGroupActions, openGroupsManager } from './groupsView';
import './mobilePlayer';

type Tab = 'channels' | 'groups' | 'favorites' | 'settings';

const SEARCH_DEBOUNCE = 200;

const TABS: Array<{ id: Tab; label: string; icon: IconName }> = [
  { id: 'channels', label: 'Canales', icon: 'tv' },
  { id: 'groups', label: 'Grupos', icon: 'folder' },
  { id: 'favorites', label: 'Favoritos', icon: 'star' },
  { id: 'settings', label: 'Ajustes', icon: 'settings' },
];

/** Memoria entre montajes: al cambiar TV <-> móvil en vivo se vuelve a la misma pestaña y grupo. */
const mem: { tab: Tab; group: string | null } = { tab: 'channels', group: null };

function errText(e: unknown): string {
  return e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' ? (e as Error).message : 'error';
}

function isMenuKey(ev: KeyboardEvent): boolean {
  return ev.key === 'ContextMenu' || ev.key === 'Menu';
}

export function createMobileShell(app: AppContext): Shell {
  let destroyed = false;
  let tab: Tab = mem.tab;
  let group: string | null = mem.group;
  let recentsOn = false;
  let query = '';
  let results: Channel[] = [];
  let searchTimer = 0;
  let lastAll: Channel[] = [];
  let contChannel: Channel | null = null;
  let hiddenView = false;
  let hiddenChannels: Channel[] = [];
  let hiddenToken = 0;
  let settingsMounted = false;
  let settingsDestroy: (() => void) | null = null;
  let settingsFallback: HTMLElement | null = null;
  const tabBtns: { [id: string]: HTMLButtonElement } = {};

  if (group !== null && getGroupChannels(group).length === 0) group = null;

  /* ---------------- cabecera ---------------- */
  const backBtn = h(
    'button',
    { class: 'm-back hidden', attrs: { type: 'button', 'aria-label': 'Atrás', title: 'Atrás' }, on: { click: () => goBack() } },
    icon('back', { size: 24 }),
  );
  const title = h('h1', { class: 'm-title' });
  const sub = h('p', { class: 'm-sub' });
  const chipText = h('span', { class: 'm-chip-text' });
  const chip = h(
    'button',
    { class: 'm-chip', attrs: { type: 'button', 'aria-haspopup': 'dialog' }, on: { click: () => openListPicker() } },
    chipText,
    icon('chevronDown', { size: 20 }),
  );
  const header = h(
    'header',
    { class: 'm-header' },
    h('div', { class: 'm-brand' }, brandWordmark(16)),
    h('div', { class: 'm-headrow' }, backBtn, h('div', { class: 'm-titlebox' }, title, sub), chip),
  );

  /* ---------------- herramientas de Canales ---------------- */
  const contLogo = createLogo();
  const contName = h('span', { class: 'm-cont-name' });
  const contBtn = h(
    'button',
    {
      class: 'm-continue hidden',
      attrs: { type: 'button' },
      on: {
        click: () => {
          if (!contChannel) return;
          const rec = getRecentChannels();
          play(contChannel, rec.indexOf(contChannel) >= 0 ? rec : getAllChannels());
        },
      },
    },
    contLogo,
    h('span', { class: 'm-cont-body' }, h('span', { class: 'm-cont-label', text: 'Continuar viendo' }), contName),
    icon('play', { size: 28 }),
  );

  const searchInput = h('input', {
    class: 'input',
    attrs: {
      type: 'text',
      placeholder: 'Buscar por nombre o grupo…',
      'aria-label': 'Buscar canales',
      autocomplete: 'off',
      autocapitalize: 'off',
      autocorrect: 'off',
      spellcheck: 'false',
      enterkeyhint: 'search',
      inputmode: 'search',
    },
  });
  const clearBtn = h(
    'button',
    { class: 'm-clear hidden', attrs: { type: 'button', 'aria-label': 'Borrar búsqueda', title: 'Borrar búsqueda' }, on: { click: () => clearSearch(true) } },
    icon('close', { size: 20 }),
  );
  const recBtn = h(
    'button',
    {
      class: 'm-recbtn',
      attrs: { type: 'button', 'aria-label': 'Recientes', 'aria-pressed': 'false', title: 'Recientes' },
      on: { click: () => toggleRecents() },
    },
    icon('history', { size: 24 }),
  );
  const tools = h(
    'div',
    { class: 'm-tools' },
    contBtn,
    h(
      'div',
      { class: 'm-links' },
      h('button', { class: 'btn', attrs: { type: 'button', 'data-focus-key': 'm-guide' }, on: { click: () => app.openPage('guide') } }, icon('calendar', { size: 20 }), 'Guía'),
      h('button', { class: 'btn', attrs: { type: 'button', 'data-focus-key': 'm-sports' }, on: { click: () => app.openPage('sports') } }, icon('ball', { size: 20 }), 'Deportes'),
      hasVod(getActiveList()) ? h('button', { class: 'btn', attrs: { type: 'button', 'data-focus-key': 'm-movies' }, on: { click: () => app.openPage('movies') } }, icon('film', { size: 20 }), 'Películas') : null,
      hasVod(getActiveList()) ? h('button', { class: 'btn', attrs: { type: 'button', 'data-focus-key': 'm-series' }, on: { click: () => app.openPage('series') } }, icon('series', { size: 20 }), 'Series') : null,
    ),
    h('div', { class: 'm-searchrow' }, h('div', { class: 'searchbar' }, icon('search'), searchInput, clearBtn), recBtn),
  );

  const sortBar = createSortBar({ get: getSort, set: (m: SortSetting) => setSort(m), keyPrefix: 'm-sort' });
  const groupTools = createGroupToolbar({ keyPrefix: 'm-gt', onOpenHidden: () => openHiddenView(), onLeaveHidden: () => leaveHiddenView() });

  /* ---------------- escenario ---------------- */
  const chEl = h('div', { class: 'm-list hidden', attrs: { 'aria-label': 'Canales' } });
  const grpEl = h('div', { class: 'm-list hidden', attrs: { 'aria-label': 'Grupos' } });
  const emptyHost = h('div', { class: 'm-empty hidden' });
  const settingsHost = h('div', { class: 'm-settings page-body hidden' });
  const stage = h('main', { class: 'm-stage' }, chEl, grpEl, emptyHost, settingsHost);

  /* ---------------- tabs ---------------- */
  const tabbar = h('nav', { class: 'tabbar', attrs: { 'aria-label': 'Secciones' } });
  for (let i = 0; i < TABS.length; i++) {
    const d = TABS[i];
    const b = h(
      'button',
      { class: 'tab', attrs: { type: 'button', 'data-focus-key': 'tab:' + d.id }, on: { click: () => selectTab(d.id) } },
      icon(d.icon, { size: 24 }),
      h('span', { class: 'tab-label', text: d.label }),
    );
    tabBtns[d.id] = b;
    tabbar.appendChild(b);
  }

  const el = h('div', { class: 'm-app no-ring', attrs: { tabindex: -1 } }, header, tools, sortBar.el, groupTools.el, stage, tabbar);

  const chVl: VirtualList<Channel> = createVirtualList<Channel>(chEl, {
    rowHeight: MOBILE_ROW_PITCH,
    renderer: createChannelRenderer({ isFavorite, isCurrent: isCurrentChannel }),
    onActivate: (_i, ch, ev) => {
      const t = ev.target as HTMLElement | null;
      if (t && t.closest && t.closest('.row-fav')) {
        toggleFavorite(ch);
        return;
      }
      play(ch, currentList());
    },
  });
  const grpVl: VirtualList<GroupItem> = createVirtualList<GroupItem>(grpEl, {
    rowHeight: MOBILE_ROW_PITCH,
    renderer: createGroupRenderer(),
    onActivate: (_i, g, ev) => {
      const t = ev.target as HTMLElement | null;
      if (t && t.closest && t.closest('.row-more')) {
        openGroupActions(g.name, g.count, hiddenView, () => {
          if (!destroyed) render(true);
        });
        return;
      }
      openGroup(g.name);
    },
  });

  /* ---------------- datos ---------------- */
  function currentList(): Channel[] {
    if (tab === 'favorites') return getFavoriteChannels();
    if (tab === 'groups') return group !== null ? (hiddenView ? hiddenChannels : getGroupChannels(group)) : [];
    if (query.trim()) return results;
    if (recentsOn) return getRecentChannels();
    return getAllChannels();
  }

  function play(ch: Channel, list: Channel[]): void {
    app.openChannel(ch, list, focusChannel);
  }

  function focusChannel(ch: Channel): boolean {
    if (chEl.classList.contains('hidden')) return false;
    const idx = chVl.getItems().indexOf(ch);
    return idx >= 0 && chVl.focusIndex(idx);
  }

  /* ---------------- render ---------------- */
  function headTexts(): { t: string; s: string } {
    const total = getAllChannels().length;
    switch (tab) {
      case 'groups': {
        if (group !== null) return { t: groupLabel(group), s: (hiddenView ? 'Grupo oculto · ' : '') + channelsLabel(currentList().length) };
        if (hiddenView) {
          const nh = getHiddenGroups().length;
          return { t: 'Grupos ocultos', s: nh + (nh === 1 ? ' grupo' : ' grupos') + ' · ' + channelsLabel(getHiddenChannelCount()) };
        }
        const n = getGroups().length;
        return { t: 'Grupos', s: n + (n === 1 ? ' grupo' : ' grupos') };
      }
      case 'favorites':
        return { t: 'Favoritos', s: channelsLabel(getFavoriteChannels().length) };
      case 'settings':
        return { t: 'Ajustes', s: '' };
      default:
        if (query.trim()) return { t: 'Canales', s: results.length === 1 ? '1 canal encontrado' : formatInt(results.length) + ' canales encontrados' };
        if (recentsOn) return { t: 'Recientes', s: channelsLabel(getRecentChannels().length) + ' · últimos vistos primero' };
        return { t: 'Canales', s: channelsLabel(total) };
    }
  }

  function renderHeader(): void {
    const t = headTexts();
    title.textContent = t.t;
    sub.textContent = t.s;
    const l = getActiveList();
    const name = l ? l.name : 'Sin lista';
    chipText.textContent = name;
    chip.setAttribute('aria-label', 'Lista activa: ' + name + '. Cambiar de lista');
    const showBack = (tab === 'groups' && (group !== null || hiddenView)) || (tab === 'channels' && recentsOn && !query.trim());
    backBtn.classList.toggle('hidden', !showBack);
  }

  function renderTabs(): void {
    for (const id in tabBtns) {
      const on = id === tab;
      tabBtns[id].classList.toggle('is-active', on);
      if (on) tabBtns[id].setAttribute('aria-current', 'page');
      else tabBtns[id].removeAttribute('aria-current');
    }
  }

  function renderTools(): void {
    const inChannels = tab === 'channels';
    tools.classList.toggle('hidden', !inChannels);
    if (!inChannels) return;
    const last = getLastChannel();
    const showCont = !recentsOn && !query.trim() && last !== null && getAllChannels().length > 0;
    contChannel = showCont ? last : null;
    contBtn.classList.toggle('hidden', !showCont);
    if (showCont && last) {
      updateLogo(contLogo, last.name, last.logo);
      contName.textContent = last.name;
      contBtn.setAttribute('aria-label', 'Continuar viendo ' + last.name);
    }
    recBtn.classList.toggle('is-active', recentsOn);
    recBtn.setAttribute('aria-pressed', recentsOn ? 'true' : 'false');
    clearBtn.classList.toggle('hidden', searchInput.value === '');
  }

  function renderBody(keepScroll: boolean): void {
    let empty: HTMLElement | null = null;
    let showCh = false;
    let showGrp = false;
    const showSet = tab === 'settings';
    if (showSet) {
      ensureSettings();
    } else if (tab === 'groups' && group === null && hiddenView && getHiddenGroups().length > 0) {
      showGrp = true;
    } else if (getAllChannels().length === 0 && getHiddenGroups().length > 0 && tab !== 'favorites' && !(tab === 'groups' && group !== null)) {
      empty = emptyAllHidden();
    } else if (getAllChannels().length === 0 && tab !== 'favorites' && !(tab === 'groups' && hiddenView && group !== null)) {
      empty = emptyNoChannels();
    } else if (tab === 'groups' && group === null) {
      showGrp = true;
    } else {
      const items = currentList();
      if (items.length > 0) showCh = true;
      else if (tab === 'groups' && hiddenView) empty = emptyState({ icon: 'folder', title: 'Cargando los canales del grupo…', actions: [{ label: 'Volver a Grupos ocultos', primary: true, onClick: () => goBack() }] });
      else if (tab === 'favorites') empty = emptyFav();
      else if (tab === 'channels' && query.trim()) empty = emptyNoResults();
      else if (tab === 'channels' && recentsOn) empty = emptyRecents();
      else empty = emptyNoChannels();
    }
    chEl.classList.toggle('hidden', !showCh);
    grpEl.classList.toggle('hidden', !showGrp);
    settingsHost.classList.toggle('hidden', !showSet);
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
    mem.tab = tab;
    mem.group = group;
    renderTabs();
    renderHeader();
    renderTools();
    renderSort();
    lastAll = getAllChannels();
    groupTools.el.classList.toggle('hidden', tab !== 'groups');
    if (tab === 'groups') groupTools.update(hiddenView);
    renderBody(keepScroll);
  }

  /** El orden se aplica a Canales, Favoritos y al interior de un grupo (no a Grupos, Recientes ni Ajustes). */
  function renderSort(): void {
    const show = (tab === 'channels' && !recentsOn) || tab === 'favorites' || (tab === 'groups' && group !== null);
    sortBar.el.classList.toggle('hidden', !show);
    sortBar.update();
  }

  function animateStage(): void {
    stage.classList.remove('m-enter');
    void stage.offsetWidth;
    stage.classList.add('m-enter');
  }

  /* ---------------- estados vacíos (siempre con salida) ---------------- */
  function emptyNoChannels(): HTMLElement {
    return emptyState({
      icon: 'list',
      title: 'Esta lista no tiene canales',
      text: 'Actualízala desde Listas o añade otra lista.',
      actions: [
        { label: 'Gestionar listas', primary: true, onClick: () => app.openPage('lists') },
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
        { label: 'Gestionar grupos', primary: true, onClick: () => openGroupsManager() },
        { label: 'Grupos ocultos', onClick: () => openHiddenView() },
      ],
    });
  }

  function emptyFav(): HTMLElement {
    return emptyState({
      icon: 'starOutline',
      title: 'Aún no tienes favoritos',
      text: 'Toca la estrella ★ de un canal para guardarlo aquí.',
      actions: [{ label: 'Ver canales', primary: true, onClick: () => selectTab('channels') }],
    });
  }

  function emptyRecents(): HTMLElement {
    return emptyState({
      icon: 'history',
      title: 'Todavía no has visto ningún canal',
      text: 'Los últimos 20 canales que reproduzcas aparecerán aquí.',
      actions: [{ label: 'Ver todos los canales', primary: true, onClick: () => toggleRecents() }],
    });
  }

  function emptyNoResults(): HTMLElement {
    return emptyState({
      icon: 'search',
      title: 'Sin resultados para «' + query.trim() + '»',
      text: 'Prueba con otra palabra o con el nombre del grupo.',
      actions: [{ label: 'Borrar búsqueda', primary: true, onClick: () => clearSearch(true) }],
    });
  }

  /* ---------------- navegación ---------------- */
  function selectTab(t: Tab): void {
    if (t === tab) {
      if (t === 'groups' && group !== null) {
        group = null;
        hiddenChannels = [];
        render(false);
        animateStage();
      } else if (!chEl.classList.contains('hidden')) chVl.scrollToIndex(0, 'start');
      else if (!grpEl.classList.contains('hidden')) grpVl.scrollToIndex(0, 'start');
      return;
    }
    tab = t;
    if (t !== 'groups') {
      hiddenView = false;
      hiddenChannels = [];
    }
    render(false);
    animateStage();
  }

  function openGroup(name: string): void {
    tab = 'groups';
    group = name;
    if (hiddenView) {
      // Canales de un grupo oculto: se leen de la base ahora y se sueltan al salir.
      hiddenChannels = [];
      const tok = ++hiddenToken;
      loadHiddenGroupChannels(name).then((list) => {
        if (destroyed || tok !== hiddenToken || tab !== 'groups' || group !== name) return;
        hiddenChannels = list;
        render(false);
      });
    }
    render(false);
    animateStage();
  }

  function openHiddenView(): void {
    hiddenView = true;
    tab = 'groups';
    group = null;
    render(false);
    animateStage();
  }

  function leaveHiddenView(): void {
    hiddenView = false;
    hiddenChannels = [];
    tab = 'groups';
    group = null;
    render(false);
    animateStage();
  }

  function clearSearch(refocus: boolean): void {
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    searchInput.value = '';
    query = '';
    results = [];
    render(false);
    if (refocus) searchInput.focus();
  }

  function toggleRecents(): void {
    if (recentsOn) {
      recentsOn = false;
    } else {
      window.clearTimeout(searchTimer);
      searchInput.value = '';
      query = '';
      results = [];
      recentsOn = true;
      if (tab !== 'channels') tab = 'channels';
    }
    render(false);
    animateStage();
  }

  /** Cabecera "Atrás" (y atrás del sistema): sale del grupo o de recientes. */
  function goBack(): void {
    if (tab === 'groups' && group !== null) {
      group = null;
      hiddenChannels = [];
      render(false);
      animateStage();
    } else if (tab === 'groups' && hiddenView) {
      leaveHiddenView();
    } else if (recentsOn) {
      recentsOn = false;
      render(false);
      animateStage();
    }
  }

  function applyQuery(q: string): void {
    query = q;
    results = q.trim() ? searchChannels(q) : [];
    if (q.trim()) recentsOn = false;
    render(false);
  }

  const onSearchInput = (): void => {
    clearBtn.classList.toggle('hidden', searchInput.value === '');
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      searchTimer = 0;
      applyQuery(searchInput.value);
    }, SEARCH_DEBOUNCE);
  };
  const onSearchKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Enter') return;
    ev.preventDefault();
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    applyQuery(searchInput.value);
    searchInput.blur();
  };
  searchInput.addEventListener('input', onSearchInput);
  searchInput.addEventListener('keydown', onSearchKey);

  /* ---------------- selector de lista ---------------- */
  function openListPicker(): void {
    const lists = getLists();
    const activeId = getActiveId();
    const body = h('div', { class: 'm-listpick' });
    let dlg: DialogHandle | null = null;
    for (let i = 0; i < lists.length; i++) {
      const p = lists[i];
      const on = p.id === activeId;
      body.appendChild(
        h(
          'button',
          {
            class: 'm-listopt' + (on ? ' is-active' : ''),
            attrs: { type: 'button', 'aria-pressed': on ? 'true' : 'false' },
            on: {
              click: () => {
                if (dlg) dlg.close('pick');
                if (on) return;
                setActiveList(p.id).then(
                  () => toast('Lista activa: ' + p.name, { kind: 'success', duration: 2500 }),
                  (e: unknown) => toast('No se pudo cambiar de lista: ' + errText(e), { kind: 'error' }),
                );
              },
            },
          },
          h(
            'span',
            { class: 'm-listopt-body' },
            h('span', { class: 'm-listopt-name', text: p.name }),
            h('span', { class: 'm-listopt-sub', text: channelsLabel(p.channelCount) + (p.isDemo || p.kind === 'demo' ? ' · Demo' : '') }),
          ),
          on ? icon('check', { size: 24 }) : null,
        ),
      );
    }
    dlg = openDialog({
      title: 'Tus listas',
      body,
      className: 'm-listdialog',
      buttons: [
        { label: 'Añadir lista', kind: 'primary', value: 'add' },
        { label: 'Gestionar', value: 'manage' },
        { label: 'Cerrar', value: 'close' },
      ],
      onClose: (r) => {
        if (r === 'add') openImportPage(app);
        else if (r === 'manage') app.openPage('lists');
      },
    });
  }

  /* ---------------- Ajustes ---------------- */
  function actionBtn(label: string, onClick: () => void, primary?: boolean): HTMLButtonElement {
    return h('button', { class: 'btn btn-block' + (primary ? ' btn-primary' : ''), text: label, attrs: { type: 'button' }, on: { click: onClick } });
  }

  function buildFallback(): HTMLElement {
    const l = getActiveList();
    return h(
      'div',
      { class: 'm-fallback' },
      h(
        'section',
        { class: 'panel' },
        h('h2', { class: 'panel-title', text: 'Listas' }),
        h('p', { class: 'muted m-fallback-text', text: l ? 'Lista activa: ' + l.name + ' · ' + channelsLabel(getAllChannels().length) + '.' : 'No hay ninguna lista activa.' }),
        actionBtn('Gestionar listas', () => app.openPage('lists'), true),
        actionBtn('Añadir lista', () => openImportPage(app)),
      ),
      h(
        'section',
        { class: 'panel' },
        h('h2', { class: 'panel-title', text: 'Acerca de Tinta TV' }),
        h('p', { class: 'm-fallback-text', text: 'Tinta TV reproduce listas M3U y Xtream. Tus listas, favoritos y ajustes se guardan solo en este dispositivo: no hay cuentas, anuncios ni telemetría. No incluye ni vende contenido.' }),
        h('p', { class: 'm-fallback-text', text: 'iPhone: abre esta página en Safari, pulsa Compartir y elige «Añadir a pantalla de inicio».' }),
        h('p', { class: 'm-fallback-text', text: 'Fire TV: instala el APK de Tinta TV con la app Downloader, o abre esta página en el navegador Silk.' }),
      ),
    );
  }

  function ensureSettings(): void {
    if (settingsMounted) {
      if (settingsFallback) refreshFallback();
      return;
    }
    settingsMounted = true;
    clear(settingsHost);
    const def = getPage('settings');
    if (def) {
      try {
        const d = def.mount(settingsHost, app);
        settingsDestroy = typeof d === 'function' ? d : null;
        return;
      } catch (e) {
        clear(settingsHost);
        toast('No se pudieron cargar los ajustes: ' + errText(e), { kind: 'error' });
      }
    }
    settingsFallback = buildFallback();
    settingsHost.appendChild(settingsFallback);
  }

  function refreshFallback(): void {
    if (!settingsFallback) return;
    const fresh = buildFallback();
    settingsHost.replaceChild(fresh, settingsFallback);
    settingsFallback = fresh;
  }

  /* ---------------- teclado externo: estrella de la fila ---------------- */
  const unhook = registerKeyHook((ev) => {
    if (destroyed || app.isPlayerOpen()) return false;
    const ae = document.activeElement as HTMLElement | null;
    if (!ae || !chEl.contains(ae)) return false;
    const a = mapKey(ev);
    if (ae.classList.contains('row-fav')) {
      if (a === 'left') {
        const row = ae.closest('.row-channel') as HTMLElement | null;
        if (row) row.focus();
        return true;
      }
      if (a === 'right') return true;
      return false;
    }
    const row = ae.closest('.row-channel');
    if (!row) return false;
    if (a === 'right' && ae === row) {
      const star = starOfRow(row);
      if (star) star.focus();
      return true;
    }
    if (isMenuKey(ev)) {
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
      // Renombrar, añadir o borrar OTRA lista: los canales no cambian, basta con repintar cabecera y ajustes.
      if (settingsFallback) refreshFallback();
      renderHeader();
      renderTools();
    } else if (ev === 'sort') {
      if (query.trim()) results = searchChannels(query);
      render(false);
    } else if (ev === 'active' || ev === 'lists') {
      if (hiddenView && getHiddenGroups().length === 0) {
        hiddenView = false;
        hiddenChannels = [];
        group = null;
      } else if (group !== null && !hiddenView && getGroupChannels(group).length === 0) group = null;
      else if (group !== null && hiddenView && !isGroupHidden(group)) group = null;
      if (query.trim()) results = searchChannels(query);
      if (settingsFallback) refreshFallback();
      render(ev === 'lists');
    } else if (ev === 'favorites') {
      renderHeader();
      if (tab === 'favorites') renderBody(true);
      else if (!chEl.classList.contains('hidden')) chVl.invalidate();
    } else if (ev === 'recents') {
      renderTools();
      if (getSort() === 'recent' && !(tab === 'channels' && recentsOn) && tab !== 'settings' && !(tab === 'groups' && group === null)) {
        // El orden "Último visto" cambia al reproducir: se rehace la lista (el reproductor la tapa).
        if (query.trim()) results = searchChannels(query);
        lastAll = getAllChannels();
        renderBody(true);
      } else if (tab === 'channels' && recentsOn) {
        renderHeader();
        renderBody(true);
      } else if (!chEl.classList.contains('hidden')) chVl.invalidate();
    }
  });

  render(false);

  return {
    el,
    focusDefault(): boolean {
      // El contenedor recibe el foco sin anillo ni teclado en pantalla; Tab o las flechas siguen desde ahí.
      el.focus();
      return document.activeElement === el;
    },
    handleBack(): boolean {
      if (document.activeElement === searchInput) searchInput.blur();
      if (tab === 'groups' && (group !== null || hiddenView)) {
        goBack();
        return true;
      }
      if (tab === 'channels' && (query.trim() || searchInput.value !== '' || recentsOn)) {
        if (query.trim() || searchInput.value !== '') clearSearch(false);
        else goBack();
        return true;
      }
      if (tab !== 'channels') {
        selectTab('channels');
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
      searchInput.removeEventListener('keydown', onSearchKey);
      unsub();
      unhook();
      chVl.destroy();
      grpVl.destroy();
      if (settingsDestroy) {
        try {
          settingsDestroy();
        } catch (_e) {
          /* limpieza best-effort */
        }
        settingsDestroy = null;
      }
    },
  };
}

registerShell('mobile', createMobileShell);
