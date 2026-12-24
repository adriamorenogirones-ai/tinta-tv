/**
 * Xtream Codes por la API JSON (player_api.php): construcción de URLs, validación de la cuenta y
 * conversión de get_live_streams / get_live_categories a canales internos.
 *
 * Solo lógica pura (sin red): la descarga, los tiempos y el reintento con get.php viven en importers.ts.
 *
 * Privacidad: ningún mensaje de error de este módulo incluye usuario, contraseña ni URLs.
 */
import { MAX_CHANNELS, cleanChannelText, safeLogo } from './parser';
import { createImportError } from './types';
import type { ImportError, ParseReport, ParsedChannel } from './types';

export interface XtreamTarget {
  scheme: 'http' | 'https';
  /** host[:puerto], ya validado. */
  hostPort: string;
  username: string;
  password: string;
}

export type XtreamExt = 'm3u8' | 'ts';

export interface XtreamAccount {
  /** Formatos de salida permitidos en minúsculas (vacío = el servidor no los informa). */
  formats: string[];
  /** Fin de la suscripción en ms (0 = no caduca o no se sabe). */
  expiresAt: number;
  /** Conexiones permitidas y en uso (0 = no se sabe). */
  maxConnections: number;
  activeConnections: number;
}

export interface XtreamConversion {
  channels: ParsedChannel[];
  report: ParseReport;
}

/** Lanzado cuando la respuesta no es la API de Xtream (el llamador vuelve a get.php). */
export const NOT_XTREAM_API = 'not-xtream-api';

const MAX_NAME = 200;
const MAX_ATTR = 200;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

function baseUrl(t: XtreamTarget): string {
  return t.scheme + '://' + t.hostPort;
}

function creds(t: XtreamTarget): string {
  return 'username=' + encodeURIComponent(t.username) + '&password=' + encodeURIComponent(t.password);
}

/** player_api.php (sin acción = información de la cuenta). */
export function buildApiUrl(t: XtreamTarget, action?: string): string {
  return baseUrl(t) + '/player_api.php?' + creds(t) + (action ? '&action=' + action : '');
}

/** get.php (método clásico con la lista M3U entera). */
export function buildGetPhpUrl(t: XtreamTarget, output: XtreamExt): string {
  return baseUrl(t) + '/get.php?' + creds(t) + '&type=m3u_plus&output=' + output;
}

/** Guía XMLTV del servidor (no se descarga al importar). */
export function buildXmltvUrl(t: XtreamTarget): string {
  return baseUrl(t) + '/xmltv.php?' + creds(t);
}

/** URL de un canal en directo: `<esquema>://<host>/live/<usuario>/<clave>/<id>.<m3u8|ts>`. */
export function buildLiveUrl(t: XtreamTarget, streamId: string, ext: XtreamExt): string {
  return baseUrl(t) + '/live/' + encodeURIComponent(t.username) + '/' + encodeURIComponent(t.password) + '/' + streamId + '.' + ext;
}

/** Formato de los canales: HLS salvo que el servidor declare formatos y solo ofrezca ts. */
export function chooseExt(account: { formats: string[] }): XtreamExt {
  const f = account.formats;
  if (f.length > 0 && f.indexOf('m3u8') < 0 && f.indexOf('ts') >= 0) return 'ts';
  return 'm3u8';
}

function isObject(v: unknown): v is { [k: string]: unknown } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function authError(msg: string): ImportError {
  return createImportError('auth', msg);
}

function notApi(): Error {
  return new Error(NOT_XTREAM_API);
}

/** true si el error indica que la respuesta no era la API de Xtream. */
export function isNotApiError(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { message?: unknown }).message === NOT_XTREAM_API;
}

/**
 * Valida la respuesta de player_api.php (sin acción). Devuelve los formatos permitidos o lanza:
 * ImportError 'auth' (credenciales, caducada, desactivada) o un Error NOT_XTREAM_API si el
 * contenido no tiene forma de API Xtream. `nowSec` se inyecta para poder probar la caducidad.
 */
export function parseAccountInfo(json: unknown, nowSec: number): XtreamAccount {
  if (!isObject(json)) throw notApi();
  const ui = json.user_info;
  if (!isObject(ui)) throw notApi();
  const auth = ui.auth;
  if (auth === 0 || auth === '0' || auth === false) {
    throw authError('Usuario o contraseña incorrectos. Revísalos tal como te los dio tu proveedor.');
  }
  const status = typeof ui.status === 'string' ? ui.status.trim().toLowerCase() : '';
  if (status === 'expired') throw authError('La cuenta ha caducado. Renueva tu suscripción con tu proveedor.');
  if (status === 'banned' || status === 'disabled') throw authError('La cuenta está desactivada por tu proveedor.');
  const expRaw = ui.exp_date;
  const exp = typeof expRaw === 'number' ? expRaw : typeof expRaw === 'string' && /^\d{1,12}$/.test(expRaw.trim()) ? Number(expRaw.trim()) : 0;
  if (exp > 0 && exp < nowSec) throw authError('La cuenta ha caducado. Renueva tu suscripción con tu proveedor.');
  const formats: string[] = [];
  const af = ui.allowed_output_formats;
  if (Array.isArray(af)) {
    for (let i = 0; i < af.length; i++) if (typeof af[i] === 'string') formats.push((af[i] as string).trim().toLowerCase());
  }
  const int = (v: unknown): number => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,6}$/.test(v.trim()) ? Number(v.trim()) : 0;
    return isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };
  return { formats, expiresAt: exp > 0 ? exp * 1000 : 0, maxConnections: int(ui.max_connections), activeConnections: int(ui.active_cons) };
}

/** category_id → nombre. Tolera entradas rotas; una respuesta que no es lista da un mapa vacío. */
export function parseCategories(json: unknown): { [id: string]: string } {
  const map: { [id: string]: string } = {};
  if (!Array.isArray(json)) return map;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (!isObject(c)) continue;
    const id = idString(c.category_id);
    const name = typeof c.category_name === 'string' ? cleanChannelText(c.category_name, MAX_ATTR) : '';
    if (id !== '' && name !== '') map[id] = name;
  }
  return map;
}

/** Nombres de las categorías en el orden en que las manda el proveedor. */
export function categoryOrder(json: unknown): string[] {
  const names = parseCategories(json);
  if (!Array.isArray(json)) return [];
  return json.map((c) => (isObject(c) ? names[idString(c.category_id)] || '' : '')).filter((n) => n !== '');
}

function idString(v: unknown): string {
  if (typeof v === 'number' && isFinite(v)) return String(Math.floor(v));
  if (typeof v === 'string') return v.trim();
  return '';
}

interface Row {
  num: number;
  idx: number;
  ch: ParsedChannel;
}

/**
 * get_live_streams → canales. Primero por categoría, si se da su orden (`order`); dentro, por `num` si el servidor lo informa (estable), si no el original.
 * Se ignoran entradas sin stream_id válido y los id repetidos. Grupo vacío si la categoría no se conoce.
 */
export function convertLiveStreams(json: unknown, categories: { [id: string]: string }, t: XtreamTarget, ext: XtreamExt, order: string[] = []): XtreamConversion {
  if (!Array.isArray(json)) throw notApi();
  const rows: Row[] = [];
  const seen = new Set<string>();
  let ignored = 0;
  let duplicates = 0;
  let anyNum = false;
  const total = json.length;
  for (let i = 0; i < total; i++) {
    const s = json[i];
    if (!isObject(s)) {
      ignored++;
      continue;
    }
    const sid = idString(s.stream_id);
    if (!ID_RE.test(sid)) {
      ignored++;
      continue;
    }
    if (seen.has(sid)) {
      duplicates++;
      ignored++;
      continue;
    }
    if (rows.length >= MAX_CHANNELS) {
      ignored++;
      continue;
    }
    seen.add(sid);
    const rawName = typeof s.name === 'string' ? s.name : '';
    const name = cleanChannelText(rawName, MAX_NAME) || 'Canal ' + sid;
    const tvgId = typeof s.epg_channel_id === 'string' ? cleanChannelText(s.epg_channel_id, MAX_ATTR) : '';
    const logo = typeof s.stream_icon === 'string' ? safeLogo(s.stream_icon.trim()) : '';
    const cat = idString(s.category_id);
    const group = cat !== '' && categories[cat] ? categories[cat] : '';
    let num = NaN;
    if (typeof s.num === 'number') num = s.num;
    else if (typeof s.num === 'string' && /^\d{1,9}$/.test(s.num.trim())) num = Number(s.num.trim());
    if (isFinite(num)) anyNum = true;
    rows.push({ num: isFinite(num) ? num : Number.MAX_SAFE_INTEGER, idx: i, ch: { name, url: buildLiveUrl(t, sid, ext), tvgId, logo, group } });
  }
  const pos: { [name: string]: number } = Object.create(null);
  for (let i = 0; i < order.length; i++) if (pos[order[i]] === undefined) pos[order[i]] = i;
  const at = (r: Row): number => (pos[r.ch.group] === undefined ? order.length : pos[r.ch.group]);
  if (anyNum || order.length > 0) rows.sort((a, b) => at(a) - at(b) || (a.num !== b.num ? (a.num < b.num ? -1 : 1) : a.idx - b.idx));
  const channels: ParsedChannel[] = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) channels[i] = rows[i].ch;
  return { channels, report: { imported: channels.length, ignored, duplicates, issues: [] } };
}
