/**
 * Almacén de la aplicación: listas, lista activa, canales EN MEMORIA de la lista activa, favoritos, recientes,
 * grupos con contador e índice por URL. Todo lo derivado (grupos, favoritos y recientes resueltos) se calcula
 * una vez al cargar o al cambiar y se cachea: renderizar no recorre los 5.000 canales.
 *
 * Los favoritos y recientes que se muestran son los de la lista activa. Suscripción por eventos gruesos:
 *   'lists' (altas, bajas, nombres) · 'active' (cambió la lista activa o sus canales) · 'favorites' · 'recents' · 'db'.
 */
import { MAX_RECENTS, itemKey } from './types';
import type { Channel, Favorite, GroupDeleteSnapshot, LastChannel, ListSnapshot, Playlist, Recent, SortSetting } from './types';
import * as db from './db';
import { getSettings, subscribe as subscribeSettings, updateSettings } from './settings';
import { getSearchIndex, groupsFromCounts, search, sortChannels } from './library';
import { getGroupPrefs, partitionChannels, subtractGroups, summarizeGroups, toSet, unionGroups } from './groups';
import type { GroupRow } from './groups';
import { versionKey } from './versions';
import { toast } from './ui/toast';
import type { ToastHandle } from './ui/toast';
import { channelsLabel, formatInt } from './ui/shared';

/** 'sort' = cambió el orden elegido (las vistas deben volver a pedir sus listas). */
export type StateEvent = 'lists' | 'active' | 'favorites' | 'recents' | 'sort' | 'db';

export interface GroupInfo {
  /** Valor de Channel.group ('' = sin grupo). */
  name: string;
  count: number;
}

type Listener = (ev: StateEvent) => void;

const listeners: Listener[] = [];

let lists: Playlist[] = [];
let activeId: string | null = null;
let channels: Channel[] = [];
let urlIndex: Map<string, Channel> = new Map();
let groupMap: Map<string, Channel[]> = new Map();
let groupList: GroupInfo[] = [];
let favs: Favorite[] = [];
let favKeys: Set<string> = new Set();
let recents: Recent[] = [];
let favCache: Channel[] | null = null;
let recCache: Channel[] | null = null;
/** U2: grupos ocultos de la lista activa. Sus canales NO están en memoria (salvo los favoritos). */
let hiddenNames: string[] = [];
let hiddenCounts: Map<string, number> = new Map();
let hiddenList: GroupInfo[] = [];
/** Favoritos que pertenecen a un grupo oculto: siguen apareciendo en Favoritos. */
let hiddenFavs: Map<string, Channel> = new Map();
let loadToken = 0;
let ready = false;

/* ───────────────────────── Suscripción ───────────────────────── */

export function subscribeState(fn: Listener): () => void {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}

function notify(ev: StateEvent): void {
  const copy = listeners.slice();
  for (let i = 0; i < copy.length; i++) {
    try {
      copy[i](ev);
    } catch (_e) {
      /* un suscriptor roto no debe afectar a los demás */
    }
  }
}

/* ───────────────────────── Lectura ───────────────────────── */

export function isReady(): boolean {
  return ready;
}
export function getLists(): Playlist[] {
  return lists;
}
export function getActiveId(): string | null {
  return activeId;
}
export function getActiveList(): Playlist | null {
  for (let i = 0; i < lists.length; i++) if (lists[i].id === activeId) return lists[i];
  return null;
}
const NO_CHANNELS: Channel[] = [];

/** Orden elegido en Ajustes aplicado a una lista de canales (cacheado: el array devuelto es compartido, no lo modifiques). */
function sorted(list: Channel[]): Channel[] {
  const mode = getSettings().sort;
  if (mode !== 'recent') return sortChannels(list, mode);
  const urls: string[] = [];
  for (let i = 0; i < recents.length; i++) if (recents[i].listId === activeId) urls.push(recents[i].url);
  return sortChannels(list, mode, urls);
}

/** Orden activo (nombre / grupo / último visto). */
export function getSort(): SortSetting {
  return getSettings().sort;
}
/** Cambia el orden: se guarda en ajustes y todas las vistas se rehacen (evento 'sort'). */
export function setSort(mode: SortSetting): void {
  updateSettings({ sort: mode });
}

/** Canales de la lista activa según el orden elegido. Array compartido y cacheado: no lo modifiques. */
export function getAllChannels(): Channel[] {
  return sorted(channels);
}
/** Canales de la lista activa tal como vienen en la lista original (para exportar). */
export function getListOrderChannels(): Channel[] {
  return channels;
}
export function getGroups(): GroupInfo[] {
  return groupList;
}
export function getGroupChannels(name: string): Channel[] {
  const g = groupMap.get(name);
  return g ? sorted(g) : NO_CHANNELS;
}
export function findChannel(listId: string, url: string): Channel | null {
  return listId === activeId ? urlIndex.get(url) || null : null;
}
export function isFavorite(ch: Channel): boolean {
  return favKeys.has(itemKey(ch.listId, ch.url));
}
export function getFavoriteChannels(): Channel[] {
  return sorted(rawFavorites());
}
function rawFavorites(): Channel[] {
  if (favCache) return favCache;
  const out: Channel[] = [];
  for (let i = 0; i < favs.length; i++) {
    if (favs[i].listId !== activeId) continue;
    const c = urlIndex.get(favs[i].url) || hiddenFavs.get(favs[i].url);
    if (c) out.push(c);
  }
  favCache = out;
  return out;
}
export function getRecentChannels(): Channel[] {
  if (recCache) return recCache;
  const out: Channel[] = [];
  for (let i = 0; i < recents.length; i++) {
    if (recents[i].listId !== activeId) continue;
    const c = urlIndex.get(recents[i].url);
    if (c) out.push(c);
  }
  recCache = out;
  return out;
}
/** Último canal reproducido si pertenece a la lista activa y sigue existiendo. */
export function getLastChannel(): Channel | null {
  const l = getSettings().lastChannel;
  if (!l || l.listId !== activeId) return null;
  return urlIndex.get(l.url) || null;
}
export function isCurrentChannel(ch: Channel): boolean {
  const l = getSettings().lastChannel;
  return !!l && l.listId === ch.listId && l.url === ch.url;
}
/**
 * Búsqueda por nombre y grupo, sin acentos ni mayúsculas, todos los términos (AND). El índice se calcula una vez por
 * lista y orden; los resultados salen ya en el orden elegido.
 */
export function searchChannels(query: string): Channel[] {
  return search(getSearchIndex(getAllChannels()), query);
}

/* ───────────────────────── Carga ───────────────────────── */

function rebuildFavKeys(): void {
  favKeys = new Set();
  for (let i = 0; i < favs.length; i++) favKeys.add(itemKey(favs[i].listId, favs[i].url));
  favCache = null;
}

function indexChannels(list: Channel[]): void {
  channels = list;
  urlIndex = new Map();
  groupMap = new Map();
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    urlIndex.set(c.url, c);
    const g = groupMap.get(c.group);
    if (g) g.push(c);
    else groupMap.set(c.group, [c]);
  }
  const counts = new Map<string, number>();
  groupMap.forEach((g, name) => counts.set(name, g.length));
  groupList = groupsFromCounts(counts);
  favCache = null;
  recCache = null;
}

function listById(id: string | null): Playlist | null {
  for (let i = 0; i < lists.length; i++) if (lists[i].id === id) return lists[i];
  return null;
}

function favUrlSet(id: string | null): { [url: string]: true } {
  const o: { [url: string]: true } = Object.create(null);
  for (let i = 0; i < favs.length; i++) if (favs[i].listId === id) o[favs[i].url] = true;
  return o;
}

function setHiddenStats(counts: Map<string, number>): void {
  hiddenCounts = counts;
  const arr: GroupInfo[] = groupsFromCounts(counts);
  hiddenList = arr;
}

/** Reparte los canales leídos de la base: los de grupos ocultos no entran en el array activo, ni en el índice, ni en los grupos. */
function applyLoaded(all: Channel[]): void {
  hiddenNames = getGroupPrefs(listById(activeId)).hidden;
  const fu = favUrlSet(activeId);
  const part = partitionChannels(all, hiddenNames, (c) => fu[c.url] === true);
  hiddenFavs = new Map();
  for (let i = 0; i < part.kept.length; i++) hiddenFavs.set(part.kept[i].url, part.kept[i]);
  setHiddenStats(part.hiddenCounts);
  indexChannels(part.visible);
}

/** Marcas de rendimiento (visibles en las DevTools): lectura de la base y reparto+índices de la lista activa. */
function perfMark(name: string): void {
  try {
    if (typeof performance !== 'undefined' && typeof performance.mark === 'function') performance.mark(name);
  } catch (_e) {
    /* diagnóstico opcional */
  }
}

function loadChannels(id: string | null): Promise<void> {
  const tok = ++loadToken;
  perfMark('canal:load-start');
  const p: Promise<Channel[]> = id ? db.getChannels(id) : Promise.resolve([]);
  return p.then((list) => {
    if (tok !== loadToken) return;
    perfMark('canal:db-read');
    applyLoaded(list);
    perfMark('canal:indexed');
  });
}

function pickActive(): string | null {
  const wanted = getSettings().activeListId;
  for (let i = 0; i < lists.length; i++) if (lists[i].id === wanted) return wanted;
  return lists.length ? lists[0].id : null;
}

/** Relee todo de la base (arranque, copia importada, borrado de datos). Notifica al terminar. */
export function reloadAll(): Promise<void> {
  cancelUndos();
  cancelGroupUndos(null);
  return Promise.all([db.getPlaylists(), db.getFavorites(), db.getRecents()]).then((r) => {
    lists = r[0];
    favs = r[1];
    recents = r[2];
    rebuildFavKeys();
    recCache = null;
    activeId = pickActive();
    if (getSettings().activeListId !== activeId) updateSettings({ activeListId: activeId });
    return loadChannels(activeId).then(() => {
      ready = true;
      notify('lists');
      notify('active');
      notify('favorites');
      notify('recents');
    });
  });
}

/** Abre la base y carga el estado inicial. */
export function initState(): Promise<void> {
  db.onDbStatus(() => notify('db'));
  subscribeSettings((next, prev) => {
    if (next.sort !== prev.sort) notify('sort');
  });
  return db.initDb().then(() => reloadAll());
}

export function getWarning(): string | null {
  return db.getDbWarning();
}

/* ───────────────────────── Listas ───────────────────────── */

/** Cambia la lista activa en memoria (sin avisar): el llamador notifica cuando todo está coherente. */
function switchActive(id: string | null): Promise<void> {
  activeId = id;
  if (getSettings().activeListId !== id) updateSettings({ activeListId: id });
  return loadChannels(id);
}

function notifyAll(): void {
  notify('lists');
  notify('active');
  notify('favorites');
  notify('recents');
}

export function setActiveList(id: string): Promise<void> {
  const prev = activeId;
  return switchActive(id).then(
    () => {
      notify('active');
      notify('favorites');
      notify('recents');
    },
    (e: unknown) => {
      // Si no se pueden cargar los canales de la lista nueva, se vuelve a la anterior (estado coherente con la pantalla).
      return switchActive(prev).then(
        () => {
          notify('active');
          throw e;
        },
        () => {
          throw e;
        },
      );
    },
  );
}

/** Tras importar una lista nueva: se relee la tabla de listas y pasa a ser la activa (un solo aviso coherente). */
export function importedList(p: Playlist): Promise<void> {
  return db.getPlaylists().then((l) => {
    lists = l;
    return switchActive(p.id).then(notifyAll);
  });
}

/**
 * Tras actualizar una lista desde su origen: se refrescan sus datos y, si es la activa, sus canales. `unchanged`: la
 * lista descargada era idéntica, así que las vistas no se rehacen.
 */
export function refreshedList(p: Playlist, unchanged: boolean = false): Promise<void> {
  if (unchanged) {
    return db.getPlaylists().then((l) => {
      lists = l;
      notify('lists');
    });
  }
  cancelGroupUndos(p.id);
  return Promise.all([db.getPlaylists(), db.getFavorites(), db.getRecents()]).then((r) => {
    lists = r[0];
    // Los favoritos y recientes pueden haber pasado a la dirección nueva de su canal.
    favs = r[1];
    recents = r[2];
    rebuildFavKeys();
    recCache = null;
    if (p.id !== activeId) {
      notify('lists');
      return;
    }
    return loadChannels(activeId).then(() => {
      const last = getSettings().lastChannel;
      if (last && last.listId === p.id && !urlIndex.has(last.url)) {
        const again = getRecentChannels().filter((c) => versionKey(c.name) === versionKey(last.name))[0];
        if (again) updateSettings({ lastChannel: { listId: again.listId, url: again.url, name: again.name } });
      }
      notifyAll();
    });
  });
}

/**
 * Renombra al instante: el nombre nuevo se ve en cuanto se pulsa Guardar (actualización optimista) y la escritura en
 * la base va detrás; si falla, se vuelve al nombre anterior y se rechaza la promesa.
 */
export function renameList(id: string, name: string): Promise<Playlist> {
  const clean = name.trim();
  if (!clean) return Promise.reject(new Error('El nombre de la lista no puede estar vacío.'));
  let cur: Playlist | null = null;
  for (let i = 0; i < lists.length; i++) if (lists[i].id === id) cur = lists[i];
  if (!cur) return Promise.reject(new Error('La lista ya no existe.'));
  const before = cur;
  const optimistic: Playlist = { ...before, name: clean, updatedAt: Date.now() };
  lists = lists.map((x) => (x.id === id ? optimistic : x));
  notify('lists');
  return db.renamePlaylist(id, clean).then(
    (p) => {
      lists = lists.map((x) => (x.id === id ? p : x));
      return p;
    },
    (e: unknown) => {
      lists = lists.map((x) => (x.id === id && x.name === clean ? before : x));
      notify('lists');
      throw e;
    },
  );
}

/* ───────── Borrar con deshacer ───────── */

interface PendingUndo {
  snap: ListSnapshot;
  wasActive: boolean;
  /** Lista que pasó a ser la activa tras borrar: si el usuario no ha cambiado de lista, al deshacer vuelve la original. */
  fallbackId: string | null;
  lastChannel: LastChannel | null;
  handle: ToastHandle | null;
  timer: number;
}

const pendingUndos: PendingUndo[] = [];

function dropUndo(u: PendingUndo): void {
  window.clearTimeout(u.timer);
  const i = pendingUndos.indexOf(u);
  if (i >= 0) pendingUndos.splice(i, 1);
}

/** Una copia importada o un borrado total invalida cualquier "Deshacer" pendiente (apuntaría a datos que ya no existen). */
function cancelUndos(): void {
  const all = pendingUndos.slice();
  for (let i = 0; i < all.length; i++) {
    dropUndo(all[i]);
    if (all[i].handle) all[i].handle!.dismiss();
  }
}

/**
 * Borra la lista y avisa con un toast de 6 s con "Deshacer". La copia (lista, canales con su orden, favoritos,
 * recientes y, si apuntaba a ella, el último canal) queda en memoria solo mientras dura el aviso. Deshacer la
 * restaura tal cual, con su id; vuelve a ser la activa solo si lo era y el usuario no ha cambiado de lista entre
 * tanto. Varios borrados seguidos (o altas durante los 6 s) no se pisan: cada aviso tiene su propia copia.
 */
export function deleteListWithUndo(id: string): Promise<void> {
  const wasActive = id === activeId;
  const sl = getSettings().lastChannel;
  const lastPointed: LastChannel | null = sl && sl.listId === id ? { listId: sl.listId, url: sl.url, name: sl.name } : null;
  return db.deletePlaylist(id).then((snap: ListSnapshot) => {
    lists = lists.filter((x) => x.id !== id);
    favs = favs.filter((f) => f.listId !== id);
    recents = recents.filter((r) => r.listId !== id);
    rebuildFavKeys();
    recCache = null;
    if (lastPointed) updateSettings({ lastChannel: null });
    const after: Promise<void> = wasActive
      ? switchActive(pickActive()).then(notifyAll)
      : Promise.resolve().then(() => {
          notify('lists');
          notify('favorites');
          notify('recents');
        });
    return after.then(() => {
      const u: PendingUndo = { snap, wasActive, fallbackId: activeId, lastChannel: lastPointed, handle: null, timer: 0 };
      pendingUndos.push(u);
      u.timer = window.setTimeout(() => dropUndo(u), 7000);
      u.handle = toast('Lista «' + snap.playlist.name + '» borrada', {
        kind: 'info',
        duration: 6000,
        action: {
          label: 'Deshacer',
          onClick: () => {
            dropUndo(u);
            restoreDeleted(u);
          },
        },
      });
    });
  });
}

function restoreDeleted(u: PendingUndo): void {
  const snap = u.snap;
  db.restoreSnapshot(snap).then(
    () =>
      Promise.all([db.getPlaylists(), db.getFavorites(), db.getRecents()]).then((r) => {
        lists = r[0];
        favs = r[1];
        recents = r[2];
        rebuildFavKeys();
        recCache = null;
        const sl = getSettings().lastChannel;
        if (u.lastChannel && !sl) updateSettings({ lastChannel: u.lastChannel });
        const makeActive = activeId === null || (u.wasActive && activeId === u.fallbackId);
        const done = (): void => {
          toast('Lista «' + snap.playlist.name + '» restaurada', { kind: 'success' });
        };
        if (makeActive) return switchActive(snap.playlist.id).then(() => {
          notifyAll();
          done();
        });
        notifyKeepActive();
        done();
        return undefined;
      }),
    (e: unknown) => {
      toast('No se pudo restaurar la lista: ' + (e && (e as Error).message ? (e as Error).message : 'error desconocido'), { kind: 'error' });
    },
  );
}

/** La lista activa no cambia: las listas, los favoritos y los recientes se refrescan sin recargar canales. */
function notifyKeepActive(): void {
  notify('lists');
  notify('favorites');
  notify('recents');
}

/* ───────────────────────── Favoritos y recientes ───────────────────────── */

function applyFav(ch: Channel, on: boolean): void {
  const key = itemKey(ch.listId, ch.url);
  favs = favs.filter((f) => itemKey(f.listId, f.url) !== key);
  if (on) favs.unshift({ listId: ch.listId, url: ch.url, name: ch.name, addedAt: Date.now() });
  // Un canal de un grupo oculto (visto desde "Grupos ocultos") que se marca favorito se retiene para que salga en Favoritos.
  if (on && ch.listId === activeId && !urlIndex.has(ch.url)) hiddenFavs.set(ch.url, ch);
  else if (!on) hiddenFavs.delete(ch.url);
  rebuildFavKeys();
}

/** Alterna el favorito (optimista) y avisa con un toast. Devuelve el estado final. */
export function toggleFavorite(ch: Channel): Promise<boolean> {
  const on = !isFavorite(ch);
  applyFav(ch, on);
  notify('favorites');
  return db.setFavorite(ch.listId, ch.url, ch.name, on).then(
    () => {
      const short = ch.name.length > 40 ? ch.name.slice(0, 39) + '…' : ch.name;
      toast(on ? 'Añadido a favoritos: ' + short : 'Quitado de favoritos: ' + short, { kind: 'success', duration: 2500 });
      return on;
    },
    (e: unknown) => {
      applyFav(ch, !on);
      notify('favorites');
      toast('No se pudo guardar el favorito: ' + (e && (e as Error).message ? (e as Error).message : 'error'), { kind: 'error' });
      return !on;
    },
  );
}

/** Registra un canal que se ha reproducido de verdad: recientes (máx. 20) y último canal. */
export function recordPlayed(ch: Channel): void {
  const key = itemKey(ch.listId, ch.url);
  const rec: Recent = { listId: ch.listId, url: ch.url, name: ch.name, watchedAt: Date.now() };
  recents = [rec].concat(recents.filter((r) => itemKey(r.listId, r.url) !== key)).slice(0, MAX_RECENTS);
  recCache = null;
  updateSettings({ lastChannel: { listId: ch.listId, url: ch.url, name: ch.name } });
  notify('recents');
  db.addRecent(ch.listId, ch.url, ch.name).catch(() => {
    /* los recientes no son críticos: si no se pueden guardar siguen vivos en memoria */
  });
}

/* ───────────────────────── Grupos: ocultar, mostrar, borrar (U2) ───────────────────────── */

export function getHiddenGroups(): GroupInfo[] {
  return hiddenList;
}
export function isGroupHidden(name: string): boolean {
  return hiddenCounts.has(name) || hiddenNames.indexOf(name) >= 0;
}
/** Canales ocultos de la lista activa (suma de sus grupos ocultos). */
export function getHiddenChannelCount(): number {
  let n = 0;
  hiddenCounts.forEach((c) => {
    n += c;
  });
  return n;
}
/** Todos los grupos de la lista activa, visibles y ocultos, con su contador, por nombre. */
export function getManageableGroups(): GroupRow[] {
  const out: GroupRow[] = [];
  for (let i = 0; i < groupList.length; i++) out.push({ name: groupList[i].name, count: groupList[i].count, hidden: false });
  for (let i = 0; i < hiddenList.length; i++) out.push({ name: hiddenList[i].name, count: hiddenList[i].count, hidden: true });
  const counts = new Map<string, number>();
  const byName: { [n: string]: GroupRow } = Object.create(null);
  for (let i = 0; i < out.length; i++) {
    counts.set(out[i].name, out[i].count);
    byName[out[i].name] = out[i];
  }
  return groupsFromCounts(counts).map((g) => byName[g.name]);
}

/** Canales de un grupo oculto, leídos de la base solo ahora (no permanecen en memoria al salir de la vista). */
export function loadHiddenGroupChannels(name: string): Promise<Channel[]> {
  if (!activeId) return Promise.resolve([]);
  return db.getChannelsInGroups(activeId, [name]).then((list) => sorted(list));
}

function errMsg(e: unknown): string {
  return e && (e as Error).message ? (e as Error).message : 'error desconocido';
}

/**
 * Fija el conjunto de grupos ocultos de la lista activa. Se guarda UNA vez y se recalcula UNA vez (O(n)):
 *  - solo se añaden ocultos: se reparte el array en memoria, sin releer la base;
 *  - se muestra alguno: se relee la lista (los canales ocultos no estaban en memoria).
 */
export function setHiddenSet(target: string[]): Promise<void> {
  const id = activeId;
  if (!id) return Promise.resolve();
  const before = hiddenNames;
  const removed = subtractGroups(before, target);
  const added = subtractGroups(target, before);
  if (removed.length === 0 && added.length === 0) return Promise.resolve();
  return db.setHiddenGroups(id, target).then((pl) => {
    lists = lists.map((x) => (x.id === id ? pl : x));
    if (id !== activeId) return undefined;
    if (removed.length > 0) return loadChannels(id).then(notifyAll);
    const fu = favUrlSet(id);
    const part = partitionChannels(channels, added, (c) => fu[c.url] === true);
    hiddenNames = getGroupPrefs(pl).hidden;
    const counts = new Map<string, number>();
    hiddenCounts.forEach((n, g) => counts.set(g, n));
    part.hiddenCounts.forEach((n, g) => counts.set(g, n));
    setHiddenStats(counts);
    for (let i = 0; i < part.kept.length; i++) hiddenFavs.set(part.kept[i].url, part.kept[i]);
    indexChannels(part.visible);
    notifyAll();
    return undefined;
  });
}

export function hideGroups(names: string[]): Promise<void> {
  return setHiddenSet(unionGroups(hiddenNames, names));
}
export function showGroups(names: string[]): Promise<void> {
  return setHiddenSet(subtractGroups(hiddenNames, names));
}
export function showAllGroups(): Promise<void> {
  return setHiddenSet([]);
}

interface PendingGroupUndo {
  snap: GroupDeleteSnapshot | null;
  listId: string;
  name: string;
  handle: ToastHandle | null;
  timer: number;
}
const pendingGroupUndos: PendingGroupUndo[] = [];

function releaseGroupUndo(u: PendingGroupUndo): void {
  window.clearTimeout(u.timer);
  u.snap = null; // suelta los canales de la copia: ya no se puede deshacer
  const i = pendingGroupUndos.indexOf(u);
  if (i >= 0) pendingGroupUndos.splice(i, 1);
}

function cancelGroupUndos(listId: string | null): void {
  const all = pendingGroupUndos.slice();
  for (let i = 0; i < all.length; i++) {
    if (listId !== null && all[i].listId !== listId) continue;
    const h = all[i].handle;
    releaseGroupUndo(all[i]);
    if (h) h.dismiss();
  }
}

/** Nº de canales que borraría eliminar estos grupos (visibles u ocultos). */
export function countGroupChannels(names: string[]): { groups: number; channels: number } {
  return summarizeGroups(getManageableGroups(), names);
}

/**
 * Borra los grupos de verdad (base de datos y memoria) y avisa con un toast de 6 s con "Deshacer". La copia con los
 * canales borrados solo se conserva mientras el aviso siga en pantalla; después no queda ninguna referencia.
 */
export function deleteGroupsWithUndo(names: string[]): Promise<void> {
  const id = activeId;
  if (!id || names.length === 0) return Promise.resolve();
  const wasLast = getSettings().lastChannel;
  return db.deleteGroups(id, names).then((snap) => {
    lists = lists.map((x) => (x.id === id ? snap.playlist : x));
    if (id === activeId) {
      const del = toSet(names);
      const urls = toSet(snap.channels.map((c) => c.url));
      const keep: Channel[] = [];
      for (let i = 0; i < channels.length; i++) if (del[channels[i].group] !== true) keep.push(channels[i]);
      hiddenFavs.forEach((c, url) => {
        if (del[c.group] === true) hiddenFavs.delete(url);
      });
      const counts = new Map<string, number>();
      hiddenCounts.forEach((n, g) => {
        if (del[g] !== true) counts.set(g, n);
      });
      hiddenNames = getGroupPrefs(snap.playlist).hidden;
      setHiddenStats(counts);
      favs = favs.filter((f) => f.listId !== id || urls[f.url] !== true);
      recents = recents.filter((r) => r.listId !== id || urls[r.url] !== true);
      rebuildFavKeys();
      recCache = null;
      indexChannels(keep);
      if (wasLast && wasLast.listId === id && urls[wasLast.url] === true) updateSettings({ lastChannel: null });
    }
    notifyAll();
    const u: PendingGroupUndo = { snap, listId: id, name: '', handle: null, timer: 0 };
    pendingGroupUndos.push(u);
    const n = snap.channels.length;
    const what = names.length === 1 ? 'Grupo «' + (names[0] || 'Sin grupo') + '» borrado' : formatInt(names.length) + ' grupos borrados';
    u.handle = toast(what + ' (' + channelsLabel(n) + ')', {
      kind: 'info',
      duration: 6000,
      action: {
        label: 'Deshacer',
        onClick: () => {
          const s = u.snap;
          releaseGroupUndo(u);
          if (s) restoreDeletedGroups(s, wasLast);
        },
      },
    });
    // La copia se suelta cuando el aviso desaparece (a los 6 s, o más tarde si el foco lo mantiene abierto).
    const watch = (): void => {
      const el = u.handle ? u.handle.el : null;
      if (el && el.parentNode) u.timer = window.setTimeout(watch, 500);
      else releaseGroupUndo(u);
    };
    u.timer = window.setTimeout(watch, 6000);
  });
}

function restoreDeletedGroups(snap: GroupDeleteSnapshot, last: LastChannel | null): void {
  db.restoreGroups(snap).then(
    (pl) =>
      Promise.all([db.getFavorites(), db.getRecents()]).then((r) => {
        lists = lists.map((x) => (x.id === pl.id ? pl : x));
        favs = r[0];
        recents = r[1];
        rebuildFavKeys();
        recCache = null;
        if (last && last.listId === snap.listId && !getSettings().lastChannel) updateSettings({ lastChannel: last });
        const done = (): void => {
          toast('Grupos restaurados', { kind: 'success' });
        };
        if (snap.listId === activeId) return loadChannels(snap.listId).then(() => {
          notifyAll();
          done();
        });
        notify('lists');
        done();
        return undefined;
      }),
    (e: unknown) => {
      toast('No se pudieron restaurar los grupos: ' + errMsg(e), { kind: 'error' });
    },
  );
}
