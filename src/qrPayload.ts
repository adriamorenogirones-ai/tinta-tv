/**
 * Traspaso por QR/enlace: codificación y validación pura (sin DOM, apta para vitest).
 *
 * Formato del enlace: `<url de la app>#cfg=<base64url(UTF-8(JSON))>`.
 * JSON versionado:
 *   { v:1, t:'url',    u:'https://…/lista.m3u', n?:'nombre' }
 *   { v:1, t:'xtream', h:'host[:puerto]', u:'usuario', p:'contraseña', n?:'nombre' }
 *
 * Todo lo que llega de fuera (QR escaneado, enlace pegado) es hostil: `decodePayload` valida con rigor
 * (solo http/https, longitudes, tipos, sin caracteres de control) y devuelve null ante cualquier duda.
 */
import type { Playlist } from './types';
import { formatDeviceId, normalizeTarget } from './device';

export const PAYLOAD_VERSION = 1;
/** El payload codificado (base64url) debe ser estrictamente menor que esto. */
export const MAX_ENCODED_LENGTH = 1500;
/** Tope de texto aceptado al decodificar (evita trabajo inútil con basura enorme). */
const MAX_INPUT_LENGTH = 6000;
export const WARN_TOO_BIG = 'Lista grande: usa archivo o pegar';
export const WARN_NOT_TRANSFERABLE = 'Lista de archivo, texto o demo: usa archivo o pegar';

const MAX_URL = 1200;
const MAX_HOST = 260;
const MAX_CRED = 200;
const MAX_NAME = 60;

export interface UrlPayload {
  v: 1;
  t: 'url';
  u: string;
  n?: string;
}
export interface XtreamPayload {
  v: 1;
  t: 'xtream';
  h: string;
  u: string;
  p: string;
  n?: string;
}
export type TransferPayload = UrlPayload | XtreamPayload;

/* ───────── Versión 2 (U6): enlaces dirigidos a un aparato ─────────
 * Mismo contenedor (`#cfg=` + base64url de JSON) que la versión 1, que sigue siendo válida tal cual.
 *   { v:2, a:'add'|'update'|'remove', d:'K7QD-M2XP'|'*', … }
 *     d  destino: id de aparato o "*" (cualquiera; pide confirmación igual)
 *     r  ref estable de la lista (opcional en add; sirve para localizar en update/remove)
 *     t  'url' | 'xtream' + datos de la lista nueva: u (URL / usuario), h (servidor), p (contraseña), n (nombre)
 *     ml / mh+mu  cómo localizar la lista existente sin ref: URL actual, o servidor+usuario actuales (Xtream)
 *   { v:2, a:'device', i:'K7QD-M2XP', n?:'Fire TV salón' }   QR "de este aparato": solo id + nombre, nunca credenciales.
 */
export const PAYLOAD_VERSION_2 = 2;
export type DirectedAction = 'add' | 'update' | 'remove';
export interface DirectedPayload {
  v: 2;
  a: DirectedAction;
  d: string;
  r?: string;
  t?: 'url' | 'xtream';
  u?: string;
  h?: string;
  p?: string;
  n?: string;
  ml?: string;
  mh?: string;
  mu?: string;
}
export interface DevicePayload {
  v: 2;
  a: 'device';
  i: string;
  n?: string;
}
/**
 * Enlace "sigue este archivo de configuración remota": lo genera el panel de control (ui/panelView.ts). Al abrirlo en
 * un aparato, tras confirmarlo, deja `ru` (https) como su dirección de configuración remota. No lleva listas ni claves.
 */
export interface RemotePayload {
  v: 2;
  a: 'remote';
  ru: string;
  n?: string;
  /** Contraseña del archivo (opcional; solo si el usuario la incluye en el enlace desde el panel). Va en el fragmento #. */
  rp?: string;
}
export type AnyPayload = TransferPayload | DirectedPayload | DevicePayload | RemotePayload;

/* ───────────────────────── UTF-8 y base64url sin TextEncoder/btoa ───────────────────────── */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function utf8Encode(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
        i++;
      }
    }
    if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd; // sustituto suelto
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

/** UTF-8 estricto: null si hay secuencias inválidas, sobrelargas, sustitutos o fuera de rango. */
export function utf8Decode(bytes: number[]): string | null {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i++];
    let cp: number;
    let extra: number;
    let min: number;
    if (b < 0x80) {
      out += String.fromCharCode(b);
      continue;
    } else if (b >= 0xc2 && b <= 0xdf) {
      cp = b & 0x1f;
      extra = 1;
      min = 0x80;
    } else if (b >= 0xe0 && b <= 0xef) {
      cp = b & 0x0f;
      extra = 2;
      min = 0x800;
    } else if (b >= 0xf0 && b <= 0xf4) {
      cp = b & 0x07;
      extra = 3;
      min = 0x10000;
    } else return null;
    if (i + extra > bytes.length) return null;
    for (let k = 0; k < extra; k++) {
      const n = bytes[i++];
      if ((n & 0xc0) !== 0x80) return null;
      cp = (cp << 6) | (n & 0x3f);
    }
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
    if (cp >= 0x10000) {
      const x = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (x >> 10), 0xdc00 + (x & 0x3ff));
    } else out += String.fromCharCode(cp);
  }
  return out;
}

export function base64urlEncode(bytes: number[]): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63];
  }
  return out;
}

/** null si el texto no es base64url válido (sin relleno `=`). */
export function base64urlDecode(text: string): number[] | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < text.length; i++) {
    acc = (acc << 6) | B64.indexOf(text.charAt(i));
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
      acc &= (1 << bits) - 1;
    }
  }
  return out;
}

/* ───────────────────────── Validación ───────────────────────── */

// Controles C0/C1, DEL, separadores de línea y marcas bidireccionales (suplantación visual del host).
// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const HOST_RE = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)(:\d{1,5})?$/;

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string' || v.length === 0 || v.length > max || BAD_CHARS.test(v)) return null;
  return v;
}

export interface ParsedHttpUrl {
  scheme: 'http' | 'https';
  /** Nombre de host en minúsculas; los IPv6 llevan corchetes. */
  hostname: string;
  /** Puerto explícito (vacío si falta o es el predeterminado del esquema). */
  port: string;
  /** hostname + (":" + port si lo hay): lo que se muestra al usuario. */
  host: string;
}

const FORBIDDEN_HOST_CHARS = /[\s#%\/:<>?@\[\\\]^|]/;

/**
 * Parser propio de URL http(s) para WebViews sin constructor `URL`; replica WHATWG en lo que importa para saber
 * a qué host se conectará el navegador: tras el esquema valen `/` y `\` indistintamente, la autoridad acaba en
 * el primer `/`, `\`, `?` o `#`, la información de usuario llega hasta la ÚLTIMA `@`, IPv6 entre corchetes y puerto
 * decimal 0-65535 (el predeterminado del esquema se omite). Devuelve null ante cualquier duda.
 */
export function parseHttpUrlFallback(url: string): ParsedHttpUrl | null {
  if (typeof url !== 'string' || BAD_CHARS.test(url) || /\s/.test(url)) return null;
  const m = /^(https?):[\/\\]*([^\/\\?#]*)/i.exec(url);
  if (!m) return null;
  const scheme = m[1].toLowerCase() as 'http' | 'https';
  let auth = m[2];
  const at = auth.lastIndexOf('@');
  if (at >= 0) auth = auth.slice(at + 1);
  let hostname: string;
  let portText = '';
  if (auth.charAt(0) === '[') {
    const close = auth.indexOf(']');
    if (close < 0) return null;
    hostname = auth.slice(0, close + 1).toLowerCase();
    const rest = auth.slice(close + 1);
    if (rest !== '') {
      if (rest.charAt(0) !== ':') return null;
      portText = rest.slice(1);
    }
    if (!/^\[[0-9a-f:.]+\]$/.test(hostname)) return null;
  } else {
    const colon = auth.indexOf(':');
    hostname = (colon >= 0 ? auth.slice(0, colon) : auth).toLowerCase();
    if (colon >= 0) portText = auth.slice(colon + 1);
    if (hostname === '' || FORBIDDEN_HOST_CHARS.test(hostname)) return null;
  }
  let port = '';
  if (portText !== '') {
    if (!/^\d{1,5}$/.test(portText) || parseInt(portText, 10) > 65535) return null;
    port = String(parseInt(portText, 10));
    if ((scheme === 'http' && port === '80') || (scheme === 'https' && port === '443')) port = '';
  }
  return { scheme, hostname, port, host: hostname + (port ? ':' + port : '') };
}

let nativeUrlOk: boolean | null = null;
function hasNativeUrl(): boolean {
  if (nativeUrlOk === null) {
    try {
      nativeUrlOk = typeof URL === 'function' && new URL('http://a.test:81/x').host === 'a.test:81';
    } catch (_e) {
      nativeUrlOk = false;
    }
  }
  return nativeUrlOk;
}

/** Descompone una URL http(s) con el `URL` del navegador (o el parser propio si no existe). null si no es válida. */
export function parseHttpUrl(url: string): ParsedHttpUrl | null {
  if (typeof url !== 'string' || BAD_CHARS.test(url) || /\s/.test(url) || !/^https?:/i.test(url)) return null;
  if (!hasNativeUrl()) return parseHttpUrlFallback(url);
  try {
    const u = new URL(url);
    const scheme = u.protocol === 'https:' ? 'https' : u.protocol === 'http:' ? 'http' : null;
    if (!scheme || u.hostname === '') return null;
    let hostname = u.hostname.toLowerCase();
    if (hostname.indexOf(':') >= 0 && hostname.charAt(0) !== '[') hostname = '[' + hostname + ']';
    const port = u.port || '';
    return { scheme, hostname, port, host: hostname + (port ? ':' + port : '') };
  } catch (_e) {
    return null;
  }
}

/** Host (con puerto opcional) al que se conectaría el navegador con esa URL http(s), o null. Nunca incluye usuario:contraseña@. */
export function hostOfUrl(url: string): string | null {
  const p = parseHttpUrl(url);
  if (!p) return null;
  return HOST_RE.test(p.host) ? p.host : null;
}

/**
 * true si es una URL http(s) razonable: host válido, sin espacios ni controles, no demasiado larga, sin `\` (el
 * navegador la trata como `/` y el host real cambia), sin credenciales incrustadas `usuario:clave@` (ningún flujo
 * las necesita: las listas con login usan Xtream o parámetros de la URL) y con el host que ve el usuario.
 */
export function isHttpUrl(v: unknown, max: number = MAX_URL): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) return false;
  if (!/^https?:\/\/\S+$/i.test(v) || BAD_CHARS.test(v) || v.indexOf('\\') >= 0) return false;
  const auth = /^https?:\/\/([^\/?#]*)/i.exec(v);
  if (!auth || auth[1].indexOf('@') >= 0) return false;
  return hostOfUrl(v) !== null;
}

function validName(v: unknown): string | undefined | null {
  if (v === undefined) return undefined;
  const s = cleanText(v, MAX_NAME);
  return s === null ? null : s;
}

const REF_RE = /^[A-Za-z0-9._-]{1,40}$/;

/** Referencia estable de lista: 1-40 caracteres de [A-Za-z0-9._-]. */
export function isValidRef(v: unknown): v is string {
  return typeof v === 'string' && REF_RE.test(v);
}

/** Servidor Xtream válido (con http(s):// opcional) o null. */
function validHostText(v: unknown): string | null {
  const hostRaw = cleanText(v, MAX_HOST);
  if (hostRaw === null) return null;
  const hm = /^(https?:\/\/)?(.+)$/i.exec(hostRaw);
  return hm && HOST_RE.test(hm[2]) ? hostRaw : null;
}

/** Valida cualquier valor desconocido como payload. Copia solo los campos conocidos (sin `__proto__`, etc.). */
export function validatePayload(raw: unknown): TransferPayload | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const has = (k: string): boolean => Object.prototype.hasOwnProperty.call(raw, k);
  const get = (k: string): unknown => (has(k) ? (raw as { [k: string]: unknown })[k] : undefined);
  if (get('v') !== PAYLOAD_VERSION) return null;
  const n = validName(get('n'));
  if (n === null) return null;
  const t = get('t');
  if (t === 'url') {
    const u = get('u');
    if (!isHttpUrl(u)) return null;
    const out: UrlPayload = { v: 1, t: 'url', u };
    if (n !== undefined) out.n = n;
    return out;
  }
  if (t === 'xtream') {
    const hostRaw = cleanText(get('h'), MAX_HOST);
    const user = cleanText(get('u'), MAX_CRED);
    const pass = cleanText(get('p'), MAX_CRED);
    if (hostRaw === null || user === null || pass === null) return null;
    if (user.trim() === '' || pass.trim() === '') return null;
    const hm = /^(https?:\/\/)?(.+)$/i.exec(hostRaw);
    if (!hm || !HOST_RE.test(hm[2])) return null;
    const out: XtreamPayload = { v: 1, t: 'xtream', h: hostRaw, u: user, p: pass };
    if (n !== undefined) out.n = n;
    return out;
  }
  return null;
}

/* ───────────────────────── Versión 2: validación ───────────────────────── */

function ownGetter(raw: object): (k: string) => unknown {
  return (k: string) => (Object.prototype.hasOwnProperty.call(raw, k) ? (raw as { [k: string]: unknown })[k] : undefined);
}

function optText(get: (k: string) => unknown, k: string, max: number): string | undefined | null {
  const v = get(k);
  if (v === undefined) return undefined;
  return cleanText(v, max);
}

/** Valida un payload v2 (dirigido o de aparato). Copia solo los campos conocidos. null ante cualquier duda. */
export function validateV2(raw: unknown): DirectedPayload | DevicePayload | RemotePayload | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const get = ownGetter(raw);
  if (get('v') !== PAYLOAD_VERSION_2) return null;
  const a = get('a');
  const n = validName(get('n'));
  if (n === null) return null;
  if (a === 'device') {
    const id = formatDeviceId(get('i'));
    if (!id) return null;
    const out: DevicePayload = { v: 2, a: 'device', i: id };
    if (n !== undefined) out.n = n;
    return out;
  }
  if (a === 'remote') {
    const ru = get('ru');
    // Solo https: el archivo remoto puede llevar contraseñas y no debe viajar sin cifrar.
    if (typeof ru !== 'string' || !/^https:\/\//i.test(ru) || !isHttpUrl(ru, 2000)) return null;
    const out: RemotePayload = { v: 2, a: 'remote', ru };
    if (n !== undefined) out.n = n;
    const rp = get('rp');
    if (rp !== undefined) {
      if (typeof rp !== 'string' || rp.length === 0 || rp.length > 200 || /[\u0000-\u001f\u007f]/.test(rp)) return null;
      out.rp = rp;
    }
    return out;
  }
  if (a !== 'add' && a !== 'update' && a !== 'remove') return null;
  const d = normalizeTarget(get('d'));
  if (!d) return null;
  const out: DirectedPayload = { v: 2, a, d };
  if (get('r') !== undefined) {
    if (!isValidRef(get('r'))) return null;
    out.r = get('r') as string;
  }
  // Cómo localizar la lista existente (update/remove).
  const ml = get('ml');
  const mh = optText(get, 'mh', MAX_HOST);
  const mu = optText(get, 'mu', MAX_CRED);
  if (ml !== undefined) {
    if (!isHttpUrl(ml)) return null;
    out.ml = ml;
  }
  if (mh === null || mu === null) return null;
  if (mh !== undefined || mu !== undefined) {
    if (mh === undefined || mu === undefined || validHostText(mh) === null || mu.trim() === '') return null;
    out.mh = mh;
    out.mu = mu;
  }
  const hasMatch = out.r !== undefined || out.ml !== undefined || out.mh !== undefined;
  // Datos de la lista (add siempre; update si cambia el origen).
  const t = get('t');
  let hasSource = false;
  if (t !== undefined) {
    if (t === 'url') {
      const u = get('u');
      if (!isHttpUrl(u)) return null;
      out.t = 'url';
      out.u = u;
    } else if (t === 'xtream') {
      const host = validHostText(get('h'));
      const user = cleanText(get('u'), MAX_CRED);
      const pass = cleanText(get('p'), MAX_CRED);
      if (host === null || user === null || pass === null || user.trim() === '' || pass.trim() === '') return null;
      out.t = 'xtream';
      out.h = host;
      out.u = user;
      out.p = pass;
    } else return null;
    hasSource = true;
  }
  if (n !== undefined) out.n = n;
  if (a === 'add') {
    if (!hasSource) return null;
    if (out.ml !== undefined || out.mh !== undefined) return null;
  } else if (a === 'update') {
    if (!hasMatch) return null;
    if (!hasSource && out.n === undefined) return null;
  } else {
    if (!hasMatch) return null;
    // remove no lleva datos de lista (ni credenciales de más en el enlace).
    if (hasSource || out.n !== undefined) return null;
  }
  return out;
}

/** Valida un payload de cualquier versión (1 o 2). */
export function validateAnyPayload(raw: unknown): AnyPayload | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const v = ownGetter(raw)('v');
  if (v === PAYLOAD_VERSION) return validatePayload(raw);
  if (v === PAYLOAD_VERSION_2) return validateV2(raw);
  return null;
}

/** true si es un payload v2 dirigido (add/update/remove). */
export function isDirected(p: AnyPayload | null): p is DirectedPayload {
  return !!p && p.v === 2 && p.a !== 'device' && p.a !== 'remote';
}

export function isDevicePayload(p: AnyPayload | null): p is DevicePayload {
  return !!p && p.v === 2 && p.a === 'device';
}

/* ───────────────────────── Codificar / decodificar ───────────────────────── */

export function encodePayload(p: AnyPayload): string {
  return base64urlEncode(utf8Encode(JSON.stringify(p)));
}

/** base64url → payload validado; null ante cualquier entrada inválida u hostil. */
export function decodePayload(text: string): TransferPayload | null {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_INPUT_LENGTH) return null;
  const bytes = base64urlDecode(text);
  if (!bytes) return null;
  const json = utf8Decode(bytes);
  if (json === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (_e) {
    return null;
  }
  return validatePayload(parsed);
}

/** base64url → payload v1 o v2 validado; null ante cualquier entrada inválida u hostil. */
export function decodeAnyPayload(text: string): AnyPayload | null {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_INPUT_LENGTH) return null;
  const bytes = base64urlDecode(text);
  if (!bytes) return null;
  const json = utf8Decode(bytes);
  if (json === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (_e) {
    return null;
  }
  return validateAnyPayload(parsed);
}

export interface TransferLink {
  /** Enlace final: con `#cfg=` si el payload cabe; si no, solo la URL de la app. */
  link: string;
  /** true si el enlace lleva el payload. */
  included: boolean;
  /** Aviso para el usuario cuando no se incluye (o null). */
  warning: string | null;
}

function stripFragment(url: string): string {
  const i = url.indexOf('#');
  return i >= 0 ? url.slice(0, i) : url;
}

/** Construye `appUrl#cfg=…`. Payload codificado ≥ 1.500 caracteres (o ausente): solo la URL de la app + aviso. */
export function buildTransferLink(appUrl: string, payload: AnyPayload | null, notTransferable?: boolean): TransferLink {
  const base = stripFragment((appUrl || '').trim());
  if (!payload) {
    return { link: base, included: false, warning: notTransferable ? WARN_NOT_TRANSFERABLE : null };
  }
  const enc = encodePayload(payload);
  if (enc.length >= MAX_ENCODED_LENGTH) return { link: base, included: false, warning: WARN_TOO_BIG };
  return { link: base + '#cfg=' + enc, included: true, warning: null };
}

/** Acepta el enlace completo, el fragmento (`#cfg=…` o `cfg=…`) o solo el base64url. */
export function parseTransferLink(text: string): TransferPayload | null {
  if (typeof text !== 'string') return null;
  let t = text.trim();
  if (t === '' || t.length > MAX_INPUT_LENGTH + 2000) return null;
  const i = t.indexOf('#cfg=');
  if (i >= 0) t = t.slice(i + 5);
  else if (/^#?cfg=/.test(t)) t = t.replace(/^#?cfg=/, '');
  else if (t.charAt(0) === '#') t = t.slice(1);
  // Si algún cliente añadió más parámetros tras el payload.
  const cut = /[&\s]/.exec(t);
  if (cut) t = t.slice(0, cut.index);
  return decodePayload(t);
}

/** Como parseTransferLink pero acepta también los enlaces v2 (dirigidos y de aparato). */
export function parseAnyLink(text: string): AnyPayload | null {
  if (typeof text !== 'string') return null;
  let t = text.trim();
  if (t === '' || t.length > MAX_INPUT_LENGTH + 2000) return null;
  const i = t.indexOf('#cfg=');
  if (i >= 0) t = t.slice(i + 5);
  else if (/^#?cfg=/.test(t)) t = t.replace(/^#?cfg=/, '');
  else if (t.charAt(0) === '#') t = t.slice(1);
  const cut = /[&\s]/.exec(t);
  if (cut) t = t.slice(0, cut.index);
  return decodeAnyPayload(t);
}

/** Payload de una lista guardada, o null si no se puede traspasar (archivo, texto, demo). */
export function payloadFromPlaylist(p: Playlist): TransferPayload | null {
  if (p.isDemo || p.kind === 'demo') return null;
  if (p.kind === 'xtream' && p.xtream) {
    return validatePayload({ v: 1, t: 'xtream', h: p.xtream.host, u: p.xtream.username, p: p.xtream.password });
  }
  if (p.kind === 'url' && p.sourceUrl) return validatePayload({ v: 1, t: 'url', u: p.sourceUrl });
  return null;
}

/** Host para mostrar al usuario (nunca usuario ni contraseña). */
export function displayHost(p: TransferPayload): string {
  if (p.t === 'xtream') return p.h.replace(/^https?:\/\//i, '');
  return hostOfUrl(p.u) || '';
}

/* ───────────────────────── URL pública de la app ───────────────────────── */

export type HostScope = 'public' | 'private' | 'local';

function ipv4Octets(host: string): number[] | null {
  const m = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(host);
  if (!m) return null;
  const o = [+m[1], +m[2], +m[3], +m[4]];
  return o[0] > 255 || o[1] > 255 || o[2] > 255 || o[3] > 255 ? null : o;
}

/**
 * Clasifica el host de una URL. Solo cuentan como locales o privados: `localhost`, `*.localhost`, `*.local` (mDNS),
 * IPv4 literales COMPLETOS (4 octetos 0-255 sin ceros a la izquierda) en 127/8 y 0.0.0.0 (local) o 10/8, 172.16/12,
 * 192.168/16 y 169.254/16 (privada), e IPv6 ::1 (local), fc00::/7 y fe80::/10 (privada). Todo lo demás (incluidos
 * `127.evil.invalid`, IPv4 con formas raras e IPv4 mapeadas en IPv6) es público.
 */
export function hostScope(url: string): HostScope {
  const host = (hostOfUrl(url) || '').replace(/:\d+$/, '');
  if (host.charAt(0) === '[') {
    const v6 = host.slice(1, -1);
    if (v6 === '::1') return 'local';
    if (/^f[cd][0-9a-f]{2}:/.test(v6) || /^fe[89ab][0-9a-f]:/.test(v6)) return 'private';
    return 'public';
  }
  if (host === 'localhost' || /\.localhost$/.test(host)) return 'local';
  const o = ipv4Octets(host);
  if (o) {
    if (o[0] === 127 || (o[0] === 0 && o[1] === 0 && o[2] === 0 && o[3] === 0)) return 'local';
    if (o[0] === 10 || (o[0] === 192 && o[1] === 168) || (o[0] === 169 && o[1] === 254) || (o[0] === 172 && o[1] >= 16 && o[1] <= 31)) return 'private';
    return 'public';
  }
  if (/\.local$/.test(host)) return 'private';
  return 'public';
}

export type PublicUrlCheck = { ok: true; url: string } | { ok: false; reason: string };

/** Valida el texto escrito por el usuario como URL pública de la app. Vacío = ok con url '' (modo automático). */
export function normalizePublicUrl(raw: string): PublicUrlCheck {
  const t = (raw || '').trim();
  if (t === '') return { ok: true, url: '' };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : 'https://' + t;
  if (!/^https?:\/\//i.test(withScheme)) return { ok: false, reason: 'La dirección debe empezar por http:// o https://' };
  const noHash = stripFragment(withScheme);
  if (!isHttpUrl(noHash, 2000)) return { ok: false, reason: 'La dirección no es válida. Ejemplo: https://midominio.com/tinta-tv/' };
  return { ok: true, url: noHash };
}
