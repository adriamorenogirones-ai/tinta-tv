/**
 * Biblioteca (T10), lógica PURA y sin DOM: búsqueda, orden, grupos y copia de seguridad.
 *
 * - Búsqueda: índice precalculado una vez por lista (texto NFD sin acentos ni mayúsculas de nombre + grupo);
 *   cada consulta recorre el índice con indexOf y exige TODOS los términos (AND). 5.000 canales: ~1 ms.
 * - Orden: 'name' | 'group' | 'recent'. Los resultados se cachean por array de entrada (WeakMap), así que repetir un
 *   orden no recalcula nada; la colación (Intl.Collator 'es') se crea una sola vez.
 * - Copia: buildBackup / validateBackup (estricta: tipos, tamaños, versión; reconstruye cada objeto campo a campo,
 *   así que un fichero hostil no puede colar propiedades extra ni romper nada) / nombres de fichero / exportM3U.
 */
import { BACKUP_VERSION, MAX_LISTS, MAX_RECENTS, itemKey } from './types';
import type { BackupFile, Channel, Favorite, Playlist, PlaylistKind, Recent, Settings, SortSetting } from './types';
import { normalizeText, serializeM3U } from './parser';
import { sanitizeSettings } from './settings';
import { sanitizeGroupList } from './groups';

/* ───────────────────────── Búsqueda ───────────────────────── */

export interface SearchIndex {
  readonly channels: Channel[];
  /** Texto normalizado de cada canal (misma posición que `channels`). */
  readonly keys: string[];
}

/** Índice de búsqueda: usa el `key` ya normalizado al importar; si falta, lo calcula (NFD de nombre + grupo). */
export function buildSearchIndex(channels: Channel[]): SearchIndex {
  const keys: string[] = new Array(channels.length);
  for (let i = 0; i < channels.length; i++) {
    const c = channels[i];
    keys[i] = typeof c.key === 'string' && c.key !== '' ? c.key : normalizeText(c.group ? c.name + ' ' + c.group : c.name);
  }
  return { channels, keys };
}

const indexCache = new WeakMap<Channel[], SearchIndex>();

/** Índice cacheado por array: mientras el array no cambie (misma lista, mismo orden) no se reconstruye. */
export function getSearchIndex(channels: Channel[]): SearchIndex {
  let idx = indexCache.get(channels);
  if (!idx) {
    idx = buildSearchIndex(channels);
    indexCache.set(channels, idx);
  }
  return idx;
}

/** Términos normalizados de una consulta ('' o solo espacios => []). */
export function queryTerms(query: string): string[] {
  const q = normalizeText(query).trim();
  return q === '' ? [] : q.split(/\s+/);
}

/** Canales que contienen TODOS los términos (en nombre o grupo), en el orden del índice. Consulta vacía => []. */
export function search(index: SearchIndex, query: string): Channel[] {
  const terms = queryTerms(query);
  const out: Channel[] = [];
  if (terms.length === 0) return out;
  const keys = index.keys;
  const chs = index.channels;
  const n = keys.length;
  if (terms.length === 1) {
    const t = terms[0];
    for (let i = 0; i < n; i++) if (keys[i].indexOf(t) >= 0) out.push(chs[i]);
    return out;
  }
  for (let i = 0; i < n; i++) {
    const k = keys[i];
    let ok = true;
    for (let t = 0; t < terms.length; t++) {
      if (k.indexOf(terms[t]) < 0) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(chs[i]);
  }
  return out;
}

/* ───────────────────────── Orden ───────────────────────── */

type Cmp = (a: string, b: string) => number;

let collate: Cmp | null = null;

/** Colación 'es' creada una vez (numérica: "Canal 2" < "Canal 10"). Con fallback a localeCompare y a < / >. */
function getCollator(): Cmp {
  if (collate) return collate;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Collator === 'function') {
      const c = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
      collate = (a, b) => c.compare(a, b);
      return collate;
    }
  } catch (_e) {
    /* sin Intl.Collator: se prueba localeCompare */
  }
  try {
    'a'.localeCompare('b', 'es');
    collate = (a, b) => a.localeCompare(b, 'es');
    return collate;
  } catch (_e) {
    /* localeCompare sin locales: comparación simple */
  }
  collate = (a, b) => {
    const x = normalizeText(a);
    const y = normalizeText(b);
    return x < y ? -1 : x > y ? 1 : 0;
  };
  return collate;
}

function byName(cmp: Cmp): (a: Channel, b: Channel) => number {
  return (a, b) => cmp(a.name, b.name) || a.order - b.order;
}

function byGroup(cmp: Cmp): (a: Channel, b: Channel) => number {
  const nm = byName(cmp);
  return (a, b) => {
    if (a.group !== b.group) {
      if (a.group === '') return 1; // "Sin grupo" al final
      if (b.group === '') return -1;
      const g = cmp(a.group, b.group);
      if (g !== 0) return g;
    }
    return nm(a, b);
  };
}

const sortCache = new WeakMap<Channel[], { [key: string]: Channel[] }>();

/**
 * Devuelve una copia ordenada (nunca modifica la entrada). El resultado se cachea por array de entrada y modo
 * ('recent' además por la secuencia de URLs recientes), así que NO lo modifiques: es compartido.
 *  - name: nombre con colación española, numérica y sin distinguir mayúsculas/acentos.
 *  - group: por grupo y luego nombre; "Sin grupo" ('') al final.
 *  - recent: los vistos últimamente (según `recentUrls`, el más reciente primero), luego el resto por nombre.
 */
export function sortChannels(channels: Channel[], mode: SortSetting, recentUrls?: string[]): Channel[] {
  if (channels.length < 2) return channels;
  let slot = sortCache.get(channels);
  if (!slot) {
    slot = {};
    sortCache.set(channels, slot);
  }
  const urls = mode === 'recent' && recentUrls ? recentUrls : [];
  const key = mode === 'recent' ? 'recent:' + urls.join('\n') : mode;
  const hit = slot[key];
  if (hit) return hit;
  let out: Channel[];
  if (mode === 'recent') {
    const base = sortChannels(channels, 'name');
    if (urls.length === 0) {
      out = base;
    } else {
      const rank = new Map<string, number>();
      for (let i = 0; i < urls.length; i++) if (!rank.has(urls[i])) rank.set(urls[i], i);
      const head: Array<{ r: number; c: Channel }> = [];
      const rest: Channel[] = [];
      for (let i = 0; i < base.length; i++) {
        const r = rank.get(base[i].url);
        if (r === undefined) rest.push(base[i]);
        else head.push({ r, c: base[i] });
      }
      head.sort((a, b) => a.r - b.r);
      out = head.map((x) => x.c).concat(rest);
    }
  } else {
    out = channels.slice().sort(mode === 'group' ? byGroup(getCollator()) : byName(getCollator()));
  }
  slot[key] = out;
  return out;
}

/* ───────────────────────── Grupos ───────────────────────── */

export interface GroupCount {
  /** Valor de Channel.group ('' = sin grupo). */
  name: string;
  count: number;
}

/** Grupos con su número de canales, por nombre (colación 'es'); "Sin grupo" al final. */
export function groupsWithCounts(channels: Channel[]): GroupCount[] {
  const counts = new Map<string, number>();
  for (let i = 0; i < channels.length; i++) {
    const g = channels[i].group;
    counts.set(g, (counts.get(g) || 0) + 1);
  }
  return groupsFromCounts(counts);
}

/** Igual que groupsWithCounts pero partiendo de los contadores ya calculados (una sola pasada por los canales). */
export function groupsFromCounts(counts: Map<string, number>): GroupCount[] {
  const out: GroupCount[] = [];
  counts.forEach((count, name) => out.push({ name, count }));
  const cmp = getCollator();
  out.sort((a, b) => {
    if (a.name === '') return b.name === '' ? 0 : 1;
    if (b.name === '') return -1;
    return cmp(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  });
  return out;
}

/* ───────────────────────── Exportar .m3u ───────────────────────── */

/** M3U limpio de una lista de canales (sin comillas ni saltos de línea en los valores). */
export function exportM3U(channels: Channel[]): string {
  return serializeM3U(channels);
}

/* ───────────────────────── Copia de seguridad ───────────────────────── */

/** Tope de tamaño del fichero de copia (bytes) que acepta la importación. */
export const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
export const MAX_BACKUP_CHANNELS = 500000;
const MAX_FAVORITES = 200000;
const MAX_ID = 250;
const MAX_NAME = 600;
const MAX_URL = 8192;
const MAX_LOGO = 2048;
const MAX_ATTR = 300;
const MAX_CRED = 600;

export interface BackupParts {
  playlists: Playlist[];
  channels: Channel[];
  favorites: Favorite[];
  recents: Recent[];
  settings: Settings;
}

/** Monta el objeto de la copia (los recientes se recortan a MAX_RECENTS). */
export function buildBackup(parts: BackupParts, now?: number): BackupFile {
  return {
    app: 'canal',
    version: BACKUP_VERSION,
    exportedAt: typeof now === 'number' ? now : Date.now(),
    playlists: parts.playlists,
    channels: parts.channels,
    favorites: parts.favorites,
    recents: parts.recents.slice(0, MAX_RECENTS),
    settings: parts.settings,
  };
}

export interface BackupSummary {
  lists: number;
  channels: number;
  favorites: number;
  recents: number;
}

export function summarizeBackup(b: BackupFile): BackupSummary {
  return { lists: b.playlists.length, channels: b.channels.length, favorites: b.favorites.length, recents: b.recents.length };
}

export type BackupCheck =
  | { ok: true; backup: BackupFile; summary: BackupSummary; /** Favoritos/recientes de listas que no existen: descartados. */ dropped: number }
  | { ok: false; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && isFinite(v);
}
function str(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.length <= max ? v : null;
}
function optStr(v: unknown, max: number): string | null {
  if (v === undefined || v === null) return '';
  return str(v, max);
}
function isHttp(u: string): boolean {
  return /^https?:\/\/\S+$/i.test(u);
}
function bad(error: string): BackupCheck {
  return { ok: false, error };
}

/** Host Xtream (con esquema y puerto opcionales): sin barras, espacios, '@', '?' ni '#'. */
const XTREAM_HOST_RE = /^(?:https?:\/\/)?(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)(?::\d{1,5})?$/;

const KINDS: PlaylistKind[] = ['file', 'url', 'text', 'xtream', 'demo'];

/**
 * Valida estrictamente un valor leído de un .json y devuelve una copia SANEADA (objetos reconstruidos campo a campo).
 * Nunca lanza. Rechaza: no es de Tinta TV, versión futura, más de MAX_LISTS listas, tipos erróneos, textos
 * desmesurados, URLs que no sean http(s), ids duplicados y canales de listas inexistentes.
 */
export function validateBackup(raw: unknown): BackupCheck {
  try {
    return validate(raw);
  } catch (_e) {
    return bad('El archivo no es una copia de seguridad válida de Tinta TV.');
  }
}

function validate(raw: unknown): BackupCheck {
  if (!isRecord(raw) || raw.app !== 'canal') return bad('El archivo no es una copia de seguridad de Tinta TV.');
  const v = raw.version;
  if (!isFiniteNum(v) || Math.floor(v) !== v || v < 1) return bad('La copia no indica una versión válida.');
  if (v > BACKUP_VERSION) return bad('La copia es de una versión más nueva de Tinta TV y no se puede importar. Actualiza la app.');
  if (!Array.isArray(raw.playlists) || !Array.isArray(raw.channels) || !Array.isArray(raw.favorites) || !Array.isArray(raw.recents)) {
    return bad('La copia está incompleta: faltan listas, canales, favoritos o recientes.');
  }
  if (raw.playlists.length > MAX_LISTS) return bad('La copia tiene más de ' + MAX_LISTS + ' listas.');
  if (raw.channels.length > MAX_BACKUP_CHANNELS) return bad('La copia tiene demasiados canales.');
  if (raw.favorites.length > MAX_FAVORITES) return bad('La copia tiene demasiados favoritos.');

  /* listas */
  const ids = new Map<string, number>();
  const playlists: Playlist[] = [];
  for (let i = 0; i < raw.playlists.length; i++) {
    const p = raw.playlists[i];
    if (!isRecord(p)) return bad('Una de las listas de la copia no es válida.');
    const id = str(p.id, MAX_ID);
    const name = str(p.name, MAX_NAME);
    if (!id || name === null || ids.has(id)) return bad('Una de las listas de la copia no es válida (id o nombre).');
    const kind = typeof p.kind === 'string' && KINDS.indexOf(p.kind as PlaylistKind) >= 0 ? (p.kind as PlaylistKind) : null;
    if (!kind) return bad('La lista «' + name.slice(0, 40) + '» tiene un tipo desconocido.');
    if (!isFiniteNum(p.createdAt) || !isFiniteNum(p.updatedAt)) return bad('La lista «' + name.slice(0, 40) + '» tiene fechas no válidas.');
    const out: Playlist = {
      id,
      name,
      kind,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      channelCount: 0,
      isDemo: p.isDemo === true,
    };
    if (p.sourceUrl !== undefined && p.sourceUrl !== null) {
      const su = str(p.sourceUrl, MAX_URL);
      if (su === null || !isHttp(su)) return bad('La lista «' + name.slice(0, 40) + '» tiene un origen no válido.');
      out.sourceUrl = su;
    }
    if (p.xtream !== undefined && p.xtream !== null) {
      const x = p.xtream;
      if (!isRecord(x)) return bad('La lista «' + name.slice(0, 40) + '» tiene credenciales no válidas.');
      const host = str(x.host, MAX_CRED);
      const user = str(x.username, MAX_CRED);
      const pass = str(x.password, MAX_CRED);
      if (host === null || user === null || pass === null || !XTREAM_HOST_RE.test(host)) return bad('La lista «' + name.slice(0, 40) + '» tiene credenciales no válidas.');
      out.xtream = { host, username: user, password: pass };
    }
    if (isRecord(p.account) && isFiniteNum(p.account.expiresAt) && isFiniteNum(p.account.maxConnections) && isFiniteNum(p.account.checkedAt)) {
      out.account = { expiresAt: p.account.expiresAt, maxConnections: p.account.maxConnections, checkedAt: p.account.checkedAt };
    }
    if (typeof p.remoteRef === 'string' && /^[A-Za-z0-9._-]{1,40}$/.test(p.remoteRef)) {
      out.remoteRef = p.remoteRef;
      out.remoteSource = p.remoteSource === 'config' ? 'config' : 'link';
    }
    const hid = sanitizeGroupList(p.hiddenGroups);
    const exc = sanitizeGroupList(p.excludedGroups);
    if (hid.length) out.hiddenGroups = hid;
    if (exc.length) out.excludedGroups = exc;
    ids.set(id, i);
    playlists.push(out);
  }

  /* canales */
  const channels: Channel[] = [];
  const seen = new Set<string>();
  const counts: number[] = playlists.map(() => 0);
  for (let i = 0; i < raw.channels.length; i++) {
    const c = raw.channels[i];
    if (!isRecord(c)) return bad('Hay un canal no válido en la copia.');
    const id = str(c.id, MAX_ID);
    const listId = str(c.listId, MAX_ID);
    const name = str(c.name, MAX_NAME);
    const url = str(c.url, MAX_URL);
    if (!id || !listId || name === null || !url || !isHttp(url)) return bad('Hay un canal no válido en la copia (id, nombre o URL).');
    const li = ids.get(listId);
    if (li === undefined) return bad('Hay un canal que pertenece a una lista que no existe en la copia.');
    if (seen.has(id)) return bad('La copia tiene canales con el mismo identificador.');
    seen.add(id);
    const tvgId = optStr(c.tvgId, MAX_ATTR);
    const group = optStr(c.group, MAX_ATTR);
    let logo = optStr(c.logo, MAX_LOGO);
    const order = c.order;
    if (tvgId === null || group === null || logo === null || !isFiniteNum(order) || Math.floor(order) !== order || order < 0) {
      return bad('Hay un canal con datos no válidos en la copia.');
    }
    if (logo !== '' && !isHttp(logo)) logo = '';
    const key = typeof c.key === 'string' && c.key !== '' && c.key.length <= MAX_NAME + MAX_ATTR + 1 ? c.key : normalizeText(group ? name + ' ' + group : name);
    channels.push({ id, listId, name, url, tvgId, logo, group, order, key });
    counts[li]++;
  }
  for (let i = 0; i < playlists.length; i++) playlists[i].channelCount = counts[i];

  /* favoritos y recientes (los de listas inexistentes se descartan) */
  let dropped = 0;
  const favorites: Favorite[] = [];
  const favSeen = new Set<string>();
  for (let i = 0; i < raw.favorites.length; i++) {
    const f = raw.favorites[i];
    if (!isRecord(f)) return bad('Hay un favorito no válido en la copia.');
    const listId = str(f.listId, MAX_ID);
    const url = str(f.url, MAX_URL);
    const name = optStr(f.name, MAX_NAME);
    if (!listId || !url || name === null || !isFiniteNum(f.addedAt)) return bad('Hay un favorito no válido en la copia.');
    if (!ids.has(listId)) {
      dropped++;
      continue;
    }
    const k = itemKey(listId, url);
    if (favSeen.has(k)) continue;
    favSeen.add(k);
    favorites.push({ listId, url, name, addedAt: f.addedAt });
  }
  const recAll: Recent[] = [];
  const recSeen = new Set<string>();
  for (let i = 0; i < raw.recents.length; i++) {
    const r = raw.recents[i];
    if (!isRecord(r)) return bad('Hay un reciente no válido en la copia.');
    const listId = str(r.listId, MAX_ID);
    const url = str(r.url, MAX_URL);
    const name = optStr(r.name, MAX_NAME);
    if (!listId || !url || name === null || !isFiniteNum(r.watchedAt)) return bad('Hay un reciente no válido en la copia.');
    if (!ids.has(listId)) {
      dropped++;
      continue;
    }
    const k = itemKey(listId, url);
    if (recSeen.has(k)) continue;
    recSeen.add(k);
    recAll.push({ listId, url, name, watchedAt: r.watchedAt });
  }
  recAll.sort((a, b) => b.watchedAt - a.watchedAt);
  const recents = recAll.slice(0, MAX_RECENTS);

  /* ajustes: saneados campo a campo; lista activa y último canal deben existir */
  const settings = sanitizeSettings(raw.settings);
  if (settings.activeListId !== null && !ids.has(settings.activeListId)) settings.activeListId = playlists.length ? playlists[0].id : null;
  if (settings.activeListId === null && playlists.length) settings.activeListId = playlists[0].id;
  if (settings.lastChannel && !ids.has(settings.lastChannel.listId)) settings.lastChannel = null;

  const backup: BackupFile = {
    app: 'canal',
    version: BACKUP_VERSION,
    exportedAt: isFiniteNum(raw.exportedAt) ? raw.exportedAt : 0,
    playlists,
    channels,
    favorites,
    recents,
    settings,
  };
  return { ok: true, backup, summary: summarizeBackup(backup), dropped };
}

/** true si alguna lista guarda usuario/contraseña (Xtream o en la URL de origen): la copia los lleva en claro. */
export function backupHasCredentials(playlists: Playlist[]): boolean {
  for (let i = 0; i < playlists.length; i++) {
    const p = playlists[i];
    if (p.xtream && (p.xtream.username || p.xtream.password)) return true;
    if (p.sourceUrl && /[?&](?:password|pass|pwd|token)=|^[a-z][a-z0-9+.-]*:\/\/[^\/?#]*:[^\/?#]*@/i.test(p.sourceUrl)) return true;
  }
  return false;
}

/** Parámetros de una URL de origen que llevan credenciales (se quitan en la copia sin contraseñas). */
const SECRET_PARAM_RE = /^(?:username|user|password|pass|pwd|token|key|apikey|api_key|auth|secret|sig|signature|access_token)$/i;

/** Quita usuario:clave@ y los parámetros con credenciales de una URL de origen. */
export function stripUrlSecrets(url: string): string {
  const m = /^(https?:\/\/)([^\/?#]*)([^?#]*)(?:\?([^#]*))?(#.*)?$/i.exec(url);
  if (!m) return url;
  let host = m[2];
  const at = host.lastIndexOf('@');
  if (at >= 0) host = host.slice(at + 1);
  const kept: string[] = [];
  if (m[4]) {
    const parts = m[4].split('&');
    for (let i = 0; i < parts.length; i++) {
      const eq = parts[i].indexOf('=');
      const k = eq >= 0 ? parts[i].slice(0, eq) : parts[i];
      if (parts[i] !== '' && !SECRET_PARAM_RE.test(k)) kept.push(parts[i]);
    }
  }
  return m[1] + host + m[3] + (kept.length ? '?' + kept.join('&') : '');
}

export interface RedactedBackup {
  backup: BackupFile;
  /** Listas Xtream omitidas (sus URLs de canal llevan usuario y contraseña incrustados). */
  omittedLists: number;
}

/**
 * Copia "sin contraseñas": omite por completo las listas Xtream (cada URL de canal contiene usuario y contraseña, así que
 * no basta con quitar el campo de credenciales), junto con sus canales, favoritos y recientes, y limpia usuario/clave/token
 * de la URL de origen de las demás. No modifica el original. No puede detectar tokens incrustados en la ruta de otros canales.
 */
export function redactBackup(b: BackupFile): RedactedBackup {
  const dropIds: { [id: string]: true } = {};
  const playlists: Playlist[] = [];
  let omitted = 0;
  for (let i = 0; i < b.playlists.length; i++) {
    const p = b.playlists[i];
    if (p.kind === 'xtream' || p.xtream) {
      dropIds[p.id] = true;
      omitted++;
      continue;
    }
    const copy: Playlist = { ...p };
    if (copy.sourceUrl) copy.sourceUrl = stripUrlSecrets(copy.sourceUrl);
    playlists.push(copy);
  }
  const keep = <T extends { listId: string }>(arr: T[]): T[] => arr.filter((x) => dropIds[x.listId] !== true);
  const settings: Settings = { ...b.settings, remoteUrl: '' };
  if (settings.activeListId !== null && dropIds[settings.activeListId] === true) settings.activeListId = playlists.length ? playlists[0].id : null;
  if (settings.lastChannel && dropIds[settings.lastChannel.listId] === true) settings.lastChannel = null;
  return {
    backup: { ...b, playlists, channels: keep(b.channels), favorites: keep(b.favorites), recents: keep(b.recents), settings },
    omittedLists: omitted,
  };
}

/* ───────────────────────── Nombres de fichero ───────────────────────── */

function two(n: number): string {
  return (n < 10 ? '0' : '') + n;
}

/** AAAA-MM-DD en hora local. */
export function dateStamp(d: Date): string {
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
}

export function backupFilename(d?: Date): string {
  return 'canal-copia-' + dateStamp(d || new Date()) + '.json';
}

export function m3uFilename(listName: string, d?: Date): string {
  const slug = normalizeText(listName)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return 'canal-' + (slug || 'lista') + '-' + dateStamp(d || new Date()) + '.m3u';
}
