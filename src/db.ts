/**
 * IndexedDB nativo para Tinta TV. Si IndexedDB no está disponible (modo privado, WebView raro)
 * se usa una copia en memoria con la misma API: `dbAvailable` pasa a false y `getDbWarning()` explica el motivo.
 * Regla: dentro de una transacción solo se encadenan callbacks de peticiones IDB, nunca await de otra cosa.
 */
import { BACKUP_VERSION, MAX_LISTS, MAX_RECENTS, createImportError, isImportError, itemKey } from './types';
import type { ListAccount } from './types';
import { relinkUrls, sameChannels } from './relink';
import type { BackupFile, Channel, EpgProgramme, Favorite, GroupDeleteSnapshot, ListSnapshot, Playlist, Recent } from './types';
import { filterExcluded, getGroupPrefs, subtractGroups, toSet, unionGroups, withGroupPrefs } from './groups';
import { getSettings, replaceSettings, resetSettings } from './settings';

export const DB_NAME = 'canal';
export const DB_VERSION = 1;

const S_PLAYLISTS = 'playlists';
const S_CHANNELS = 'channels';
const S_FAVORITES = 'favorites';
const S_RECENTS = 'recents';
const S_EPG = 'epg';
const S_EPG_META = 'epgMeta';
const META_KEY = 'meta';
const ALL_STORES = [S_PLAYLISTS, S_CHANNELS, S_FAVORITES, S_RECENTS, S_EPG, S_EPG_META];

/** Metadatos de la guía cargada. */
export interface EpgMeta {
  updatedAt: number;
  source: string;
  /** Canales (tvg-id) con al menos un programa. */
  channels: number;
  programmes: number;
}

/** true mientras se use IndexedDB real; false = copia en memoria (se pierde al cerrar). */
export let dbAvailable = true;

let warning: string | null = null;
let db: IDBDatabase | null = null;
let opening: Promise<IDBDatabase | null> | null = null;
let useMemory = false;
const statusListeners: Array<(available: boolean, warning: string | null) => void> = [];

function setStatus(available: boolean, msg: string | null): void {
  dbAvailable = available;
  warning = msg;
  const copy = statusListeners.slice();
  for (let i = 0; i < copy.length; i++) {
    try {
      copy[i](available, msg);
    } catch (e) {
      /* un suscriptor roto no debe afectar a los demás */
    }
  }
}

/** Aviso consultable (null si todo va bien). */
export function getDbWarning(): string | null {
  return warning;
}

export function onDbStatus(cb: (available: boolean, warning: string | null) => void): () => void {
  statusListeners.push(cb);
  return () => {
    const i = statusListeners.indexOf(cb);
    if (i >= 0) statusListeners.splice(i, 1);
  };
}

const MSG_UNAVAILABLE =
  'No se puede guardar en este navegador (¿modo privado?). Tus listas funcionarán mientras la app esté abierta, pero se perderán al cerrarla.';
const MSG_QUOTA = 'No hay espacio suficiente en el dispositivo para guardar los datos. Libera espacio o borra listas que no uses.';

function fallToMemory(msg: string): null {
  useMemory = true;
  db = null;
  setStatus(false, msg);
  return null;
}

function createSchema(d: IDBDatabase, oldVersion: number): void {
  if (oldVersion < 1) {
    d.createObjectStore(S_PLAYLISTS, { keyPath: 'id' });
    d.createObjectStore(S_CHANNELS, { keyPath: 'id' }).createIndex('listId', 'listId', { unique: false });
    d.createObjectStore(S_FAVORITES).createIndex('listId', 'listId', { unique: false });
    d.createObjectStore(S_RECENTS).createIndex('listId', 'listId', { unique: false });
    d.createObjectStore(S_EPG, { autoIncrement: true }).createIndex('channelId', 'channelId', { unique: false });
    d.createObjectStore(S_EPG_META);
  }
  // Migraciones futuras: if (oldVersion < 2) { ... }
}

function openDb(): Promise<IDBDatabase | null> {
  if (useMemory) return Promise.resolve(null);
  if (db) return Promise.resolve(db);
  if (opening) return opening;
  opening = new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const done = (v: IDBDatabase | null): void => {
      if (settled) {
        if (v) v.close();
        return;
      }
      settled = true;
      resolve(v);
    };
    let factory: IDBFactory | undefined;
    try {
      factory = typeof indexedDB !== 'undefined' ? indexedDB : undefined;
    } catch (e) {
      factory = undefined;
    }
    if (!factory) {
      done(fallToMemory(MSG_UNAVAILABLE));
      return;
    }
    // Algunos WebViews/Safari no responden nunca al open: no dejamos la app colgada.
    const timer = setTimeout(() => done(fallToMemory(MSG_UNAVAILABLE)), 10000);
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(DB_NAME, DB_VERSION);
    } catch (e) {
      clearTimeout(timer);
      done(fallToMemory(MSG_UNAVAILABLE));
      return;
    }
    req.onupgradeneeded = (ev) => {
      createSchema(req.result, ev.oldVersion);
    };
    req.onblocked = () => {
      setStatus(dbAvailable, 'Cierra las otras pestañas o ventanas de Tinta TV para actualizar la base de datos local.');
    };
    req.onerror = () => {
      clearTimeout(timer);
      done(fallToMemory(MSG_UNAVAILABLE));
    };
    req.onsuccess = () => {
      clearTimeout(timer);
      const d = req.result;
      if (settled || useMemory) {
        // Llegó tarde (tras el timeout o un error): seguimos en memoria, no tocamos db ni el estado.
        d.close();
        return;
      }
      d.onversionchange = () => {
        // Otra pestaña quiere actualizar el esquema: soltamos la conexión y reabriremos bajo demanda.
        d.close();
        if (db === d) db = null;
        opening = null;
      };
      d.onclose = () => {
        if (db === d) db = null;
        opening = null;
      };
      db = d;
      if (warning !== null || !dbAvailable) setStatus(true, null);
      try {
        const st = (navigator as Navigator & { storage?: { persist?: () => Promise<boolean> } }).storage;
        if (st && typeof st.persist === 'function') st.persist().catch(() => undefined);
      } catch (e) {
        /* petición de almacenamiento persistente opcional */
      }
      done(d);
    };
  });
  const p = opening;
  p.then(() => {
    if (opening === p) opening = null;
  });
  return p;
}

/** Abre la base ya al arrancar. Devuelve true si es IndexedDB real. */
export function initDb(): Promise<boolean> {
  return openDb().then((d) => d !== null);
}

function mapError(e: unknown): Error {
  if (isImportError(e)) return e;
  const name = e && typeof e === 'object' ? (e as { name?: string }).name : undefined;
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') {
    const q = new Error(MSG_QUOTA);
    q.name = 'QuotaError';
    return q;
  }
  if (e instanceof Error && e.name === 'DbError') return e;
  const detail = e && typeof e === 'object' && (e as { message?: string }).message ? (e as { message: string }).message : String(e);
  const err = new Error('Error en la base de datos local: ' + detail);
  err.name = 'DbError';
  return err;
}

interface Ctx<T> {
  fail(e: unknown): void;
  result(v: T): void;
}

/** Ejecuta una transacción; resuelve al completarse (commit real), rechaza si se aborta. */
function runTx<T>(d: IDBDatabase, stores: string[], mode: IDBTransactionMode, work: (t: IDBTransaction, ctx: Ctx<T>) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let t: IDBTransaction;
    try {
      t = d.transaction(stores, mode);
    } catch (e) {
      reject(mapError(e));
      return;
    }
    let failure: unknown = null;
    let value: T;
    const ctx: Ctx<T> = {
      fail(e) {
        if (failure === null) failure = e;
        try {
          t.abort();
        } catch (e2) {
          /* ya abortada */
        }
      },
      result(v) {
        value = v;
      },
    };
    txCtx.set(t, ctx as Ctx<unknown>);
    t.oncomplete = () => resolve(value);
    t.onabort = () => reject(mapError(failure !== null ? failure : t.error || new Error('Transacción cancelada')));
    try {
      work(t, ctx);
    } catch (e) {
      ctx.fail(e);
    }
  });
}

/** Contexto de cada transacción, para canalizar excepciones lanzadas dentro de callbacks de peticiones. */
const txCtx = new WeakMap<IDBTransaction, Ctx<unknown>>();

function onReq<R>(req: IDBRequest<R>, cb: (v: R) => void): void {
  req.onsuccess = () => {
    try {
      cb(req.result);
    } catch (e) {
      // Sin esto el navegador aborta con un "Uncaught exception" genérico y se pierde p. ej. el QuotaExceededError.
      const c = req.transaction ? txCtx.get(req.transaction) : undefined;
      if (c) c.fail(e);
      else throw e;
    }
  };
}

/* ───────────────────────── Memoria (fallback) ───────────────────────── */

const mem = {
  playlists: [] as Playlist[],
  channels: {} as Record<string, Channel[]>,
  favorites: new Map<string, Favorite>(),
  recents: new Map<string, Recent>(),
  epg: [] as EpgProgramme[],
  epgMeta: null as EpgMeta | null,
};

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function memCount(): number {
  return mem.playlists.length;
}

/** Ejecuta con IndexedDB o, si no hay, con la copia en memoria. */
function withBackend<T>(idb: (d: IDBDatabase) => Promise<T>, memory: () => T): Promise<T> {
  return openDb().then((d) => {
    if (!d) {
      try {
        return Promise.resolve(memory());
      } catch (e) {
        return Promise.reject(mapError(e));
      }
    }
    return idb(d);
  });
}

function limitError(): Error {
  return createImportError('limit', 'Has alcanzado el máximo de ' + MAX_LISTS + ' listas. Borra alguna para añadir otra.');
}

/* ───────────────────────── Listas ───────────────────────── */

export function getPlaylists(): Promise<Playlist[]> {
  const sortFn = (a: Playlist, b: Playlist): number => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
  return withBackend(
    (d) =>
      runTx<Playlist[]>(d, [S_PLAYLISTS], 'readonly', (t, c) => {
        onReq(t.objectStore(S_PLAYLISTS).getAll(), (r) => c.result((r as Playlist[]).sort(sortFn)));
      }),
    () => clone(mem.playlists).sort(sortFn),
  );
}

/** Crea o actualiza una lista (sin tocar sus canales). */
export function savePlaylist(p: Playlist): Promise<void> {
  return withBackend(
    (d) =>
      runTx<void>(d, [S_PLAYLISTS], 'readwrite', (t) => {
        t.objectStore(S_PLAYLISTS).put(p);
      }),
    () => {
      const i = mem.playlists.findIndex((x) => x.id === p.id);
      if (i >= 0) mem.playlists[i] = clone(p);
      else {
        if (memCount() >= MAX_LISTS) throw limitError();
        mem.playlists.push(clone(p));
      }
    },
  );
}

export function renamePlaylist(listId: string, name: string): Promise<Playlist> {
  const clean = name.trim();
  if (!clean) return Promise.reject(new Error('El nombre de la lista no puede estar vacío.'));
  return withBackend(
    (d) =>
      runTx<Playlist>(d, [S_PLAYLISTS], 'readwrite', (t, c) => {
        const store = t.objectStore(S_PLAYLISTS);
        onReq(store.get(listId), (p) => {
          if (!p) {
            c.fail(new Error('La lista ya no existe.'));
            return;
          }
          const next: Playlist = { ...(p as Playlist), name: clean, updatedAt: Date.now() };
          store.put(next);
          c.result(next);
        });
      }),
    () => {
      const p = mem.playlists.find((x) => x.id === listId);
      if (!p) throw new Error('La lista ya no existe.');
      p.name = clean;
      p.updatedAt = Date.now();
      return clone(p);
    },
  );
}

/** Alta atómica de lista + canales. Falla con ImportError 'limit' si ya hay MAX_LISTS. */
export function addPlaylistWithChannels(playlist: Playlist, channels: Channel[]): Promise<Playlist> {
  const saved: Playlist = { ...playlist, channelCount: channels.length };
  return withBackend(
    (d) =>
      runTx<Playlist>(d, [S_PLAYLISTS, S_CHANNELS], 'readwrite', (t, c) => {
        const ps = t.objectStore(S_PLAYLISTS);
        onReq(ps.getAllKeys(), (keys) => {
          if ((keys as IDBValidKey[]).indexOf(saved.id) >= 0) {
            c.fail(new Error('Ya existe una lista con ese identificador.'));
            return;
          }
          if (keys.length >= MAX_LISTS) {
            c.fail(limitError());
            return;
          }
          ps.put(saved);
          const cs = t.objectStore(S_CHANNELS);
          for (let i = 0; i < channels.length; i++) cs.put(channels[i]);
          c.result(saved);
        });
      }),
    () => {
      if (mem.playlists.some((x) => x.id === saved.id)) throw new Error('Ya existe una lista con ese identificador.');
      if (memCount() >= MAX_LISTS) throw limitError();
      mem.playlists.push(clone(saved));
      mem.channels[saved.id] = clone(channels);
      return clone(saved);
    },
  );
}

export interface ReplaceResult {
  playlist: Playlist;
  /** false = la lista descargada es idéntica a la que había. */
  changed: boolean;
}

/**
 * Sustituye los canales de una lista (actualizar lista) de forma atómica. Los favoritos y recientes se conservan: si el
 * proveedor ha cambiado la dirección de un canal, pasan a apuntar a la nueva.
 */
export function replaceChannels(listId: string, channels: Channel[], account?: ListAccount): Promise<ReplaceResult> {
  const nextList = (p: Playlist, count: number): Playlist => {
    const n: Playlist = { ...p, channelCount: count, updatedAt: Date.now() };
    if (account) n.account = account;
    return n;
  };
  return withBackend(
    (d) =>
      runTx<ReplaceResult>(d, [S_PLAYLISTS, S_CHANNELS, S_FAVORITES, S_RECENTS], 'readwrite', (t, c) => {
        const ps = t.objectStore(S_PLAYLISTS);
        const cs = t.objectStore(S_CHANNELS);
        onReq(ps.get(listId), (raw) => {
          if (!raw) {
            c.fail(new Error('La lista ya no existe.'));
            return;
          }
          const p = raw as Playlist;
          onReq(cs.index('listId').getAll(listId), (r) => {
            const old = (r as Channel[]).sort((x, y) => x.order - y.order);
            // U2: los grupos borrados por el usuario no vuelven al actualizar desde el origen.
            const kept = filterExcluded(channels, getGroupPrefs(p).excluded);
            const next = nextList(p, kept.length);
            ps.put(next);
            if (sameChannels(old, kept)) {
              c.result({ playlist: next, changed: false });
              return;
            }
            for (let i = 0; i < old.length; i++) cs.delete(old[i].id);
            for (let i = 0; i < kept.length; i++) cs.put(kept[i]);
            const fs = t.objectStore(S_FAVORITES);
            const rs = t.objectStore(S_RECENTS);
            onReq(fs.index('listId').getAll(listId), (fr) => {
              onReq(rs.index('listId').getAll(listId), (rr) => {
                const favs = fr as Favorite[];
                const recs = rr as Recent[];
                const map = relinkUrls(old, kept, (favs as Array<{ url: string; name: string }>).concat(recs));
                const has: { [url: string]: true } = Object.create(null);
                for (let i = 0; i < favs.length; i++) has[favs[i].url] = true;
                for (let i = 0; i < favs.length; i++) {
                  const to = map.get(favs[i].url);
                  if (!to) continue;
                  fs.delete(itemKey(listId, favs[i].url));
                  if (!has[to]) fs.put({ ...favs[i], url: to }, itemKey(listId, to));
                  has[to] = true;
                }
                // Los más antiguos primero: si dos acaban en el mismo canal, queda el visto más tarde.
                recs.sort((x, y) => x.watchedAt - y.watchedAt);
                for (let i = 0; i < recs.length; i++) {
                  const to = map.get(recs[i].url) || recs[i].url;
                  if (to !== recs[i].url) rs.delete(itemKey(listId, recs[i].url));
                  rs.put({ ...recs[i], url: to }, itemKey(listId, to));
                }
                c.result({ playlist: next, changed: true });
              });
            });
          });
        });
      }),
    () => {
      const i = mem.playlists.findIndex((x) => x.id === listId);
      if (i < 0) throw new Error('La lista ya no existe.');
      const kept = filterExcluded(channels, getGroupPrefs(mem.playlists[i]).excluded);
      const old = mem.channels[listId] || [];
      const changed = !sameChannels(old, kept);
      mem.playlists[i] = nextList(mem.playlists[i], kept.length);
      if (changed) {
        const favs: Favorite[] = [];
        const recs: Recent[] = [];
        mem.favorites.forEach((f) => f.listId === listId && favs.push(f));
        mem.recents.forEach((x) => x.listId === listId && recs.push(x));
        const map = relinkUrls(old, kept, (favs as Array<{ url: string; name: string }>).concat(recs));
        favs.forEach((f) => {
          const to = map.get(f.url);
          if (!to) return;
          mem.favorites.delete(itemKey(listId, f.url));
          const k = itemKey(listId, to);
          if (!mem.favorites.has(k)) mem.favorites.set(k, { ...f, url: to });
        });
        recs.sort((x, y) => x.watchedAt - y.watchedAt).forEach((x) => {
          const to = map.get(x.url);
          if (!to) return;
          mem.recents.delete(itemKey(listId, x.url));
          mem.recents.set(itemKey(listId, to), { ...x, url: to });
        });
        mem.channels[listId] = clone(kept);
      }
      return { playlist: clone(mem.playlists[i]), changed };
    },
  );
}

export function getChannels(listId: string): Promise<Channel[]> {
  const byOrder = (a: Channel, b: Channel): number => a.order - b.order;
  return withBackend(
    (d) =>
      runTx<Channel[]>(d, [S_CHANNELS], 'readonly', (t, c) => {
        onReq(t.objectStore(S_CHANNELS).index('listId').getAll(listId), (r) => c.result((r as Channel[]).sort(byOrder)));
      }),
    () => clone(mem.channels[listId] || []).sort(byOrder),
  );
}

/** Lee y borra la lista (canales, favoritos, recientes) en una sola transacción y devuelve su copia. */
export function deletePlaylist(listId: string): Promise<ListSnapshot> {
  return withBackend(
    (d) =>
      runTx<ListSnapshot>(d, [S_PLAYLISTS, S_CHANNELS, S_FAVORITES, S_RECENTS], 'readwrite', (t, c) => {
        const ps = t.objectStore(S_PLAYLISTS);
        const cs = t.objectStore(S_CHANNELS);
        const fs = t.objectStore(S_FAVORITES);
        const rs = t.objectStore(S_RECENTS);
        let playlist: Playlist | undefined;
        let channels: Channel[] | null = null;
        let favorites: Favorite[] | null = null;
        let recents: Recent[] | null = null;
        const finish = (): void => {
          if (playlist === undefined || channels === null || favorites === null || recents === null) return;
          ps.delete(listId);
          for (let i = 0; i < channels.length; i++) cs.delete(channels[i].id);
          for (let i = 0; i < favorites.length; i++) fs.delete(itemKey(favorites[i].listId, favorites[i].url));
          for (let i = 0; i < recents.length; i++) rs.delete(itemKey(recents[i].listId, recents[i].url));
          c.result({ playlist, channels: channels.sort((a, b) => a.order - b.order), favorites, recents });
        };
        onReq(ps.get(listId), (p) => {
          if (!p) {
            c.fail(new Error('La lista ya no existe.'));
            return;
          }
          playlist = p as Playlist;
          finish();
        });
        onReq(cs.index('listId').getAll(listId), (r) => {
          channels = r as Channel[];
          finish();
        });
        onReq(fs.index('listId').getAll(listId), (r) => {
          favorites = r as Favorite[];
          finish();
        });
        onReq(rs.index('listId').getAll(listId), (r) => {
          recents = r as Recent[];
          finish();
        });
      }),
    () => {
      const p = mem.playlists.find((x) => x.id === listId);
      if (!p) throw new Error('La lista ya no existe.');
      const favorites: Favorite[] = [];
      const recents: Recent[] = [];
      mem.favorites.forEach((f, k) => {
        if (f.listId === listId) {
          favorites.push(clone(f));
          mem.favorites.delete(k);
        }
      });
      mem.recents.forEach((r, k) => {
        if (r.listId === listId) {
          recents.push(clone(r));
          mem.recents.delete(k);
        }
      });
      const snap: ListSnapshot = { playlist: clone(p), channels: clone(mem.channels[listId] || []), favorites, recents };
      mem.playlists = mem.playlists.filter((x) => x.id !== listId);
      delete mem.channels[listId];
      return snap;
    },
  );
}

/** Restaura exactamente una lista borrada (mismo id, canales, favoritos y recientes). */
export function restoreSnapshot(snap: ListSnapshot): Promise<void> {
  const id = snap.playlist.id;
  return withBackend(
    (d) =>
      runTx<void>(d, [S_PLAYLISTS, S_CHANNELS, S_FAVORITES, S_RECENTS], 'readwrite', (t, c) => {
        const ps = t.objectStore(S_PLAYLISTS);
        onReq(ps.getAllKeys(), (keys) => {
          const exists = (keys as IDBValidKey[]).indexOf(id) >= 0;
          if (!exists && keys.length >= MAX_LISTS) {
            c.fail(limitError());
            return;
          }
          ps.put(snap.playlist);
          const cs = t.objectStore(S_CHANNELS);
          for (let i = 0; i < snap.channels.length; i++) cs.put(snap.channels[i]);
          const fs = t.objectStore(S_FAVORITES);
          for (let i = 0; i < snap.favorites.length; i++) fs.put(snap.favorites[i], itemKey(snap.favorites[i].listId, snap.favorites[i].url));
          const rs = t.objectStore(S_RECENTS);
          for (let i = 0; i < snap.recents.length; i++) rs.put(snap.recents[i], itemKey(snap.recents[i].listId, snap.recents[i].url));
        });
      }),
    () => {
      const idx = mem.playlists.findIndex((x) => x.id === id);
      if (idx < 0 && memCount() >= MAX_LISTS) throw limitError();
      if (idx >= 0) mem.playlists[idx] = clone(snap.playlist);
      else mem.playlists.push(clone(snap.playlist));
      mem.channels[id] = clone(snap.channels);
      snap.favorites.forEach((f) => mem.favorites.set(itemKey(f.listId, f.url), clone(f)));
      snap.recents.forEach((r) => mem.recents.set(itemKey(r.listId, r.url), clone(r)));
    },
  );
}

/* ───────────────────────── Grupos (U2) ───────────────────────── */

/** Guarda los grupos ocultos de una lista (lectura-modificación-escritura atómica del registro). */
export function setHiddenGroups(listId: string, hidden: string[]): Promise<Playlist> {
  return withBackend(
    (d) =>
      runTx<Playlist>(d, [S_PLAYLISTS], 'readwrite', (t, c) => {
        const store = t.objectStore(S_PLAYLISTS);
        onReq(store.get(listId), (p) => {
          if (!p) {
            c.fail(new Error('La lista ya no existe.'));
            return;
          }
          const next = withGroupPrefs(p as Playlist, { hidden, excluded: getGroupPrefs(p as Playlist).excluded });
          store.put(next);
          c.result(next);
        });
      }),
    () => {
      const i = mem.playlists.findIndex((x) => x.id === listId);
      if (i < 0) throw new Error('La lista ya no existe.');
      mem.playlists[i] = withGroupPrefs(mem.playlists[i], { hidden, excluded: getGroupPrefs(mem.playlists[i]).excluded });
      return clone(mem.playlists[i]);
    },
  );
}

/** Canales de unos grupos concretos (para ver los ocultos sin tenerlos en memoria). Orden original. */
export function getChannelsInGroups(listId: string, groups: string[]): Promise<Channel[]> {
  const want = toSet(groups);
  const byOrder = (a: Channel, b: Channel): number => a.order - b.order;
  return withBackend(
    (d) =>
      runTx<Channel[]>(d, [S_CHANNELS], 'readonly', (t, c) => {
        onReq(t.objectStore(S_CHANNELS).index('listId').getAll(listId), (r) => {
          const out: Channel[] = [];
          const all = r as Channel[];
          for (let i = 0; i < all.length; i++) if (want[all[i].group] === true) out.push(all[i]);
          c.result(out.sort(byOrder));
        });
      }),
    () => {
      const out: Channel[] = [];
      const all = mem.channels[listId] || [];
      for (let i = 0; i < all.length; i++) if (want[all[i].group] === true) out.push(clone(all[i]));
      return out.sort(byOrder);
    },
  );
}

/**
 * Borra DE VERDAD los canales de unos grupos (con sus favoritos y recientes) en una transacción y apunta los grupos
 * como excluidos para que no vuelvan al actualizar la lista. Devuelve la copia para poder deshacerlo.
 */
export function deleteGroups(listId: string, groups: string[]): Promise<GroupDeleteSnapshot> {
  const want = toSet(groups);
  return withBackend(
    (d) =>
      runTx<GroupDeleteSnapshot>(d, [S_PLAYLISTS, S_CHANNELS, S_FAVORITES, S_RECENTS], 'readwrite', (t, c) => {
        const ps = t.objectStore(S_PLAYLISTS);
        const cs = t.objectStore(S_CHANNELS);
        const fs = t.objectStore(S_FAVORITES);
        const rs = t.objectStore(S_RECENTS);
        onReq(ps.get(listId), (p) => {
          if (!p) {
            c.fail(new Error('La lista ya no existe.'));
            return;
          }
          const pl = p as Playlist;
          onReq(cs.index('listId').getAll(listId), (all) => {
            const rows = all as Channel[];
            const gone: Channel[] = [];
            const urls: { [u: string]: true } = Object.create(null);
            for (let i = 0; i < rows.length; i++) {
              if (want[rows[i].group] === true) {
                gone.push(rows[i]);
                urls[rows[i].url] = true;
                cs.delete(rows[i].id);
              }
            }
            onReq(fs.index('listId').getAll(listId), (fa) => {
              const favs: Favorite[] = [];
              const fl = fa as Favorite[];
              for (let i = 0; i < fl.length; i++) {
                if (urls[fl[i].url] === true) {
                  favs.push(fl[i]);
                  fs.delete(itemKey(fl[i].listId, fl[i].url));
                }
              }
              onReq(rs.index('listId').getAll(listId), (ra) => {
                const recs: Recent[] = [];
                const rl = ra as Recent[];
                for (let i = 0; i < rl.length; i++) {
                  if (urls[rl[i].url] === true) {
                    recs.push(rl[i]);
                    rs.delete(itemKey(rl[i].listId, rl[i].url));
                  }
                }
                const prefs = getGroupPrefs(pl);
                const hiddenBefore = groups.filter((g) => prefs.hidden.indexOf(g) >= 0);
                const next = withGroupPrefs(pl, { hidden: subtractGroups(prefs.hidden, groups), excluded: unionGroups(prefs.excluded, groups) });
                next.channelCount = rows.length - gone.length;
                ps.put(next);
                c.result({ listId, groups: groups.slice(), hiddenBefore, channels: gone, favorites: favs, recents: recs, playlist: next });
              });
            });
          });
        });
      }),
    () => {
      const i = mem.playlists.findIndex((x) => x.id === listId);
      if (i < 0) throw new Error('La lista ya no existe.');
      const all = mem.channels[listId] || [];
      const gone: Channel[] = [];
      const keep: Channel[] = [];
      const urls: { [u: string]: true } = Object.create(null);
      for (let k = 0; k < all.length; k++) {
        if (want[all[k].group] === true) {
          gone.push(all[k]);
          urls[all[k].url] = true;
        } else keep.push(all[k]);
      }
      const favs: Favorite[] = [];
      mem.favorites.forEach((f, k) => {
        if (f.listId === listId && urls[f.url] === true) {
          favs.push(f);
          mem.favorites.delete(k);
        }
      });
      const recs: Recent[] = [];
      mem.recents.forEach((r, k) => {
        if (r.listId === listId && urls[r.url] === true) {
          recs.push(r);
          mem.recents.delete(k);
        }
      });
      const pl = mem.playlists[i];
      const prefs = getGroupPrefs(pl);
      const hiddenBefore = groups.filter((g) => prefs.hidden.indexOf(g) >= 0);
      const next = withGroupPrefs(pl, { hidden: subtractGroups(prefs.hidden, groups), excluded: unionGroups(prefs.excluded, groups) });
      next.channelCount = keep.length;
      mem.playlists[i] = next;
      mem.channels[listId] = keep;
      return { listId, groups: groups.slice(), hiddenBefore, channels: gone, favorites: favs, recents: recs, playlist: clone(next) };
    },
  );
}

/** Deshace deleteGroups: devuelve canales, favoritos y recientes y quita los grupos de los excluidos (sin pisar otros cambios). */
export function restoreGroups(snap: GroupDeleteSnapshot): Promise<Playlist> {
  const apply = (pl: Playlist, total: number): Playlist => {
    const prefs = getGroupPrefs(pl);
    const next = withGroupPrefs(pl, { hidden: unionGroups(prefs.hidden, snap.hiddenBefore), excluded: subtractGroups(prefs.excluded, snap.groups) });
    next.channelCount = total;
    return next;
  };
  return withBackend(
    (d) =>
      runTx<Playlist>(d, [S_PLAYLISTS, S_CHANNELS, S_FAVORITES, S_RECENTS], 'readwrite', (t, c) => {
        const ps = t.objectStore(S_PLAYLISTS);
        onReq(ps.get(snap.listId), (p) => {
          if (!p) {
            c.fail(new Error('La lista ya no existe.'));
            return;
          }
          const cs = t.objectStore(S_CHANNELS);
          for (let i = 0; i < snap.channels.length; i++) cs.put(snap.channels[i]);
          const fs = t.objectStore(S_FAVORITES);
          for (let i = 0; i < snap.favorites.length; i++) fs.put(snap.favorites[i], itemKey(snap.favorites[i].listId, snap.favorites[i].url));
          const rs = t.objectStore(S_RECENTS);
          for (let i = 0; i < snap.recents.length; i++) rs.put(snap.recents[i], itemKey(snap.recents[i].listId, snap.recents[i].url));
          onReq(cs.index('listId').count(snap.listId), (n) => {
            const next = apply(p as Playlist, n as number);
            ps.put(next);
            c.result(next);
          });
        });
      }),
    () => {
      const i = mem.playlists.findIndex((x) => x.id === snap.listId);
      if (i < 0) throw new Error('La lista ya no existe.');
      const all = (mem.channels[snap.listId] || []).concat(clone(snap.channels));
      all.sort((a, b) => a.order - b.order);
      mem.channels[snap.listId] = all;
      snap.favorites.forEach((f) => mem.favorites.set(itemKey(f.listId, f.url), clone(f)));
      snap.recents.forEach((r) => mem.recents.set(itemKey(r.listId, r.url), clone(r)));
      mem.playlists[i] = apply(mem.playlists[i], all.length);
      return clone(mem.playlists[i]);
    },
  );
}

/* ───────────────────────── Favoritos ───────────────────────── */

/** Todos los favoritos (o los de una lista), más recientes primero. */
export function getFavorites(listId?: string): Promise<Favorite[]> {
  const sortFn = (a: Favorite, b: Favorite): number => b.addedAt - a.addedAt;
  return withBackend(
    (d) =>
      runTx<Favorite[]>(d, [S_FAVORITES], 'readonly', (t, c) => {
        const st = t.objectStore(S_FAVORITES);
        onReq(listId === undefined ? st.getAll() : st.index('listId').getAll(listId), (r) => c.result((r as Favorite[]).sort(sortFn)));
      }),
    () => {
      const out: Favorite[] = [];
      mem.favorites.forEach((f) => {
        if (listId === undefined || f.listId === listId) out.push(clone(f));
      });
      return out.sort(sortFn);
    },
  );
}

export function setFavorite(listId: string, url: string, name: string, on: boolean): Promise<void> {
  const key = itemKey(listId, url);
  return withBackend(
    (d) =>
      runTx<void>(d, [S_FAVORITES], 'readwrite', (t) => {
        const st = t.objectStore(S_FAVORITES);
        if (on) {
          const f: Favorite = { listId, url, name, addedAt: Date.now() };
          st.put(f, key);
        } else st.delete(key);
      }),
    () => {
      if (on) mem.favorites.set(key, { listId, url, name, addedAt: Date.now() });
      else mem.favorites.delete(key);
    },
  );
}

/** Alterna el favorito; devuelve true si queda marcado. */
export function toggleFavorite(listId: string, url: string, name: string): Promise<boolean> {
  const key = itemKey(listId, url);
  return withBackend(
    (d) =>
      runTx<boolean>(d, [S_FAVORITES], 'readwrite', (t, c) => {
        const st = t.objectStore(S_FAVORITES);
        onReq(st.getKey(key), (k) => {
          if (k === undefined) {
            st.put({ listId, url, name, addedAt: Date.now() } as Favorite, key);
            c.result(true);
          } else {
            st.delete(key);
            c.result(false);
          }
        });
      }),
    () => {
      if (mem.favorites.has(key)) {
        mem.favorites.delete(key);
        return false;
      }
      mem.favorites.set(key, { listId, url, name, addedAt: Date.now() });
      return true;
    },
  );
}

/* ───────────────────────── Recientes ───────────────────────── */

let lastStamp = 0;
function stamp(): number {
  const n = Date.now();
  lastStamp = n > lastStamp ? n : lastStamp + 1;
  return lastStamp;
}

/** Registra un canal visto y recorta a MAX_RECENTS. */
export function addRecent(listId: string, url: string, name: string): Promise<void> {
  const key = itemKey(listId, url);
  const rec: Recent = { listId, url, name, watchedAt: stamp() };
  return withBackend(
    (d) =>
      runTx<void>(d, [S_RECENTS], 'readwrite', (t) => {
        const st = t.objectStore(S_RECENTS);
        st.put(rec, key);
        onReq(st.getAll(), (all) => {
          const list = (all as Recent[]).sort((a, b) => b.watchedAt - a.watchedAt);
          for (let i = MAX_RECENTS; i < list.length; i++) st.delete(itemKey(list[i].listId, list[i].url));
        });
      }),
    () => {
      mem.recents.set(key, rec);
      const list: Recent[] = [];
      mem.recents.forEach((r) => list.push(r));
      list.sort((a, b) => b.watchedAt - a.watchedAt);
      for (let i = MAX_RECENTS; i < list.length; i++) mem.recents.delete(itemKey(list[i].listId, list[i].url));
    },
  );
}

/** Recientes, el último visto primero. */
export function getRecents(): Promise<Recent[]> {
  const sortFn = (a: Recent, b: Recent): number => b.watchedAt - a.watchedAt;
  return withBackend(
    (d) =>
      runTx<Recent[]>(d, [S_RECENTS], 'readonly', (t, c) => {
        onReq(t.objectStore(S_RECENTS).getAll(), (r) => c.result((r as Recent[]).sort(sortFn).slice(0, MAX_RECENTS)));
      }),
    () => {
      const out: Recent[] = [];
      mem.recents.forEach((r) => out.push(clone(r)));
      return out.sort(sortFn).slice(0, MAX_RECENTS);
    },
  );
}

/* ───────────────────────── EPG ───────────────────────── */

/** Sustituye toda la guía y sus metadatos en una transacción. */
export function replaceEpg(programmes: EpgProgramme[], meta: EpgMeta): Promise<void> {
  return withBackend(
    (d) =>
      runTx<void>(d, [S_EPG, S_EPG_META], 'readwrite', (t) => {
        const st = t.objectStore(S_EPG);
        st.clear();
        for (let i = 0; i < programmes.length; i++) st.add(programmes[i]);
        t.objectStore(S_EPG_META).put(meta, META_KEY);
      }),
    () => {
      mem.epg = clone(programmes);
      mem.epgMeta = clone(meta);
    },
  );
}

/** Añade un lote de programas (para guías enormes por trozos). No toca los metadatos. */
export function appendEpg(programmes: EpgProgramme[]): Promise<void> {
  return withBackend(
    (d) =>
      runTx<void>(d, [S_EPG], 'readwrite', (t) => {
        const st = t.objectStore(S_EPG);
        for (let i = 0; i < programmes.length; i++) st.add(programmes[i]);
      }),
    () => {
      for (let i = 0; i < programmes.length; i++) mem.epg.push(clone(programmes[i]));
    },
  );
}

export function setEpgMeta(meta: EpgMeta): Promise<void> {
  return withBackend(
    (d) =>
      runTx<void>(d, [S_EPG_META], 'readwrite', (t) => {
        t.objectStore(S_EPG_META).put(meta, META_KEY);
      }),
    () => {
      mem.epgMeta = clone(meta);
    },
  );
}

/** Programas de un canal (tvg-id), ordenados por inicio. */
export function getEpgForChannel(channelId: string): Promise<EpgProgramme[]> {
  const sortFn = (a: EpgProgramme, b: EpgProgramme): number => a.start - b.start;
  return withBackend(
    (d) =>
      runTx<EpgProgramme[]>(d, [S_EPG], 'readonly', (t, c) => {
        onReq(t.objectStore(S_EPG).index('channelId').getAll(channelId), (r) => c.result((r as EpgProgramme[]).sort(sortFn)));
      }),
    () => clone(mem.epg.filter((p) => p.channelId === channelId)).sort(sortFn),
  );
}

/** Todos los programas guardados que aún no han terminado (para la parrilla, la búsqueda y los deportes). */
export function getEpgFrom(now: number): Promise<EpgProgramme[]> {
  const alive = (p: EpgProgramme): boolean => p.stop > now;
  return withBackend(
    (d) =>
      runTx<EpgProgramme[]>(d, [S_EPG], 'readonly', (t, c) => {
        onReq(t.objectStore(S_EPG).getAll(), (r) => c.result((r as EpgProgramme[]).filter(alive)));
      }),
    () => clone(mem.epg.filter(alive)),
  );
}

export function getEpgMeta(): Promise<EpgMeta | null> {
  return withBackend(
    (d) =>
      runTx<EpgMeta | null>(d, [S_EPG_META], 'readonly', (t, c) => {
        onReq(t.objectStore(S_EPG_META).get(META_KEY), (r) => c.result((r as EpgMeta | undefined) || null));
      }),
    () => (mem.epgMeta ? clone(mem.epgMeta) : null),
  );
}

export function clearEpg(): Promise<void> {
  return withBackend(
    (d) =>
      runTx<void>(d, [S_EPG, S_EPG_META], 'readwrite', (t) => {
        t.objectStore(S_EPG).clear();
        t.objectStore(S_EPG_META).clear();
      }),
    () => {
      mem.epg = [];
      mem.epgMeta = null;
    },
  );
}

/* ───────────────────────── Copia de seguridad ───────────────────────── */

function sortFavs(f: Favorite[]): Favorite[] {
  return f.sort((a, b) => (itemKey(a.listId, a.url) < itemKey(b.listId, b.url) ? -1 : 1));
}

function sortRecs(r: Recent[]): Recent[] {
  return r.sort((a, b) => b.watchedAt - a.watchedAt);
}

/** Datos para el .json de copia (listas, canales, favoritos, recientes y ajustes). */
export function exportAll(): Promise<BackupFile> {
  const base = (): Pick<BackupFile, 'app' | 'version' | 'exportedAt' | 'settings'> => ({
    app: 'canal',
    version: BACKUP_VERSION,
    exportedAt: Date.now(),
    settings: clone(getSettings()),
  });
  return withBackend(
    (d) =>
      runTx<BackupFile>(d, [S_PLAYLISTS, S_CHANNELS, S_FAVORITES, S_RECENTS], 'readonly', (t, c) => {
        let playlists: Playlist[] | null = null;
        let channels: Channel[] | null = null;
        let favorites: Favorite[] | null = null;
        let recents: Recent[] | null = null;
        const finish = (): void => {
          if (!playlists || !channels || !favorites || !recents) return;
          channels.sort((a, b) => (a.listId < b.listId ? -1 : a.listId > b.listId ? 1 : a.order - b.order));
          c.result({ ...base(), playlists: playlists.sort((a, b) => a.createdAt - b.createdAt), channels, favorites: sortFavs(favorites), recents: sortRecs(recents) });
        };
        onReq(t.objectStore(S_PLAYLISTS).getAll(), (r) => {
          playlists = r as Playlist[];
          finish();
        });
        onReq(t.objectStore(S_CHANNELS).getAll(), (r) => {
          channels = r as Channel[];
          finish();
        });
        onReq(t.objectStore(S_FAVORITES).getAll(), (r) => {
          favorites = r as Favorite[];
          finish();
        });
        onReq(t.objectStore(S_RECENTS).getAll(), (r) => {
          recents = r as Recent[];
          finish();
        });
      }),
    () => {
      const channels: Channel[] = [];
      mem.playlists.forEach((p) => (mem.channels[p.id] || []).forEach((ch) => channels.push(clone(ch))));
      const favorites: Favorite[] = [];
      mem.favorites.forEach((f) => favorites.push(clone(f)));
      const recents: Recent[] = [];
      mem.recents.forEach((r) => recents.push(clone(r)));
      return { ...base(), playlists: clone(mem.playlists), channels, favorites: sortFavs(favorites), recents: sortRecs(recents) };
    },
  );
}

function invalidBackup(): Error {
  return new Error('El archivo no es una copia de seguridad válida de Tinta TV.');
}

function validateBackup(b: BackupFile): void {
  if (!b || typeof b !== 'object' || b.app !== 'canal') throw invalidBackup();
  if (typeof b.version !== 'number' || b.version > BACKUP_VERSION) {
    throw new Error('La copia de seguridad es de una versión más nueva de Tinta TV y no se puede importar.');
  }
  if (!Array.isArray(b.playlists) || !Array.isArray(b.channels) || !Array.isArray(b.favorites) || !Array.isArray(b.recents)) throw invalidBackup();
  if (b.playlists.length > MAX_LISTS) throw limitError();
  const ids: Record<string, true> = {};
  for (let i = 0; i < b.playlists.length; i++) {
    const p = b.playlists[i];
    if (!p || typeof p.id !== 'string' || !p.id || typeof p.name !== 'string') throw invalidBackup();
    ids[p.id] = true;
  }
  for (let i = 0; i < b.channels.length; i++) {
    const ch = b.channels[i];
    if (!ch || typeof ch.id !== 'string' || typeof ch.listId !== 'string' || typeof ch.url !== 'string' || !ids[ch.listId]) throw invalidBackup();
  }
  for (let i = 0; i < b.favorites.length; i++) {
    const f = b.favorites[i];
    if (!f || typeof f.listId !== 'string' || typeof f.url !== 'string') throw invalidBackup();
  }
  for (let i = 0; i < b.recents.length; i++) {
    const r = b.recents[i];
    if (!r || typeof r.listId !== 'string' || typeof r.url !== 'string') throw invalidBackup();
  }
}

/** Reemplaza TODO (listas, canales, favoritos, recientes y ajustes) de forma atómica. La EPG no se toca. */
export function importBackup(backup: BackupFile): Promise<void> {
  try {
    validateBackup(backup);
  } catch (e) {
    return Promise.reject(e);
  }
  const recents = backup.recents.slice().sort((a, b) => b.watchedAt - a.watchedAt).slice(0, MAX_RECENTS);
  return withBackend(
    (d) =>
      runTx<void>(d, [S_PLAYLISTS, S_CHANNELS, S_FAVORITES, S_RECENTS], 'readwrite', (t) => {
        const ps = t.objectStore(S_PLAYLISTS);
        const cs = t.objectStore(S_CHANNELS);
        const fs = t.objectStore(S_FAVORITES);
        const rs = t.objectStore(S_RECENTS);
        ps.clear();
        cs.clear();
        fs.clear();
        rs.clear();
        for (let i = 0; i < backup.playlists.length; i++) ps.put(backup.playlists[i]);
        for (let i = 0; i < backup.channels.length; i++) cs.put(backup.channels[i]);
        for (let i = 0; i < backup.favorites.length; i++) fs.put(backup.favorites[i], itemKey(backup.favorites[i].listId, backup.favorites[i].url));
        for (let i = 0; i < recents.length; i++) rs.put(recents[i], itemKey(recents[i].listId, recents[i].url));
      }).then(() => {
        replaceSettings(backup.settings);
      }),
    () => {
      mem.playlists = clone(backup.playlists);
      mem.channels = {};
      backup.channels.forEach((ch) => {
        (mem.channels[ch.listId] || (mem.channels[ch.listId] = [])).push(clone(ch));
      });
      mem.favorites = new Map();
      backup.favorites.forEach((f) => mem.favorites.set(itemKey(f.listId, f.url), clone(f)));
      mem.recents = new Map();
      recents.forEach((r) => mem.recents.set(itemKey(r.listId, r.url), clone(r)));
      replaceSettings(backup.settings);
    },
  );
}

/** Borra TODOS los datos (listas, canales, favoritos, recientes, EPG) y restablece los ajustes. */
export function clearAll(): Promise<void> {
  return withBackend(
    (d) =>
      runTx<void>(d, ALL_STORES, 'readwrite', (t) => {
        for (let i = 0; i < ALL_STORES.length; i++) t.objectStore(ALL_STORES[i]).clear();
      }),
    () => {
      mem.playlists = [];
      mem.channels = {};
      mem.favorites = new Map();
      mem.recents = new Map();
      mem.epg = [];
      mem.epgMeta = null;
    },
  ).then(() => {
    resetSettings();
  });
}
