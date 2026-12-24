/**
 * Importación de listas: normalización de enlaces de nube, descarga de texto con timeout y
 * errores tipados (fetchText, reutilizable para XMLTV), Xtream Codes y funciones de alto nivel.
 *
 * Privacidad: las credenciales Xtream solo viven en IndexedDB (Playlist.xtream). Ningún mensaje
 * de error, log ni almacenamiento ligero contiene URLs con usuario/contraseña.
 */
import { MAX_LISTS, createImportError, isImportError } from './types';
import type { Channel, ListAccount } from './types';
import type { ImportError, ImportErrorKind, ParseReport, ParsedChannel, Playlist, PlaylistKind, XtreamCreds } from './types';
import { parseM3U, toChannels } from './parser';
import { addPlaylistWithChannels, getPlaylists, replaceChannels } from './db';
import { DEMO_M3U, DEMO_NAME, DEMO_URL, ensureDemoFallback, newListId, saveDemoFromText } from './demo';
import { isNativeApp, nativeGetText } from './nativeHttp';
import { buildApiUrl, buildGetPhpUrl, categoryOrder, chooseExt, convertLiveStreams, isNotApiError, parseAccountInfo, parseCategories } from './xtream';
import type { XtreamAccount, XtreamExt, XtreamTarget } from './xtream';
import { suspiciousShrink } from './relink';

export { DEMO_URL, ensureDemoFallback };

/** Tamaño máximo aceptado para una descarga o un archivo (bytes). */
export const MAX_IMPORT_BYTES = 60 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 15000;
/** Xtream: tamaño máximo de una respuesta JSON (get_live_streams de ~30.000 canales ocupa 8-15 MB). */
export const XTREAM_MAX_BYTES = 40 * 1024 * 1024;
/** Xtream: tiempo de conexión / respuesta de la cuenta. */
export const XTREAM_CONNECT_MS = 20000;
/** Xtream: tiempo total de las descargas grandes (canales, o get.php). */
export const XTREAM_TOTAL_MS = 120000;
const XTREAM_CATEGORIES_MS = 30000;
const XTREAM_INFO_MAX_BYTES = 2 * 1024 * 1024;
const XTREAM_CATEGORIES_MAX_BYTES = 8 * 1024 * 1024;
export const DEMO_REMOTE_TIMEOUT_MS = 8000;

export const MSG_CORS = 'Tu proveedor bloquea la descarga desde navegador: importa el archivo o pega el texto';
export const MSG_DRIVE_HTML = 'Ese enlace de Drive no es de descarga directa';

export interface ImportResult {
  playlist: Playlist;
  report: ParseReport;
  /** Solo importDemo: true si se usó la lista embebida porque la remota falló. */
  usedFallback?: boolean;
  /** refreshList: la lista descargada es idéntica a la que había. */
  unchanged?: boolean;
  /** Aviso para mostrar tras importar (p. ej. Xtream sin HLS o importado por get.php). */
  notice?: string;
}

export type Alternative = 'file' | 'text' | 'retry' | 'xtream' | 'url';

export interface FetchTextOptions {
  /** Tiempo máximo total (conexión + cuerpo). Por defecto 15000. */
  timeoutMs?: number;
  /** Cancelación externa: rechaza con un Error de nombre 'AbortError' (no es un ImportError). */
  signal?: AbortSignal;
  /** Tamaño máximo del cuerpo (bytes). Por defecto MAX_IMPORT_BYTES. */
  maxBytes?: number;
  /** Tiempo de conexión (solo HTTP nativo, que lo distingue del total). Por defecto, el total. */
  connectTimeoutMs?: number;
  /** Bytes recibidos hasta ahora (solo navegador; el HTTP nativo entrega el cuerpo de golpe). */
  onBytes?: (bytes: number) => void;
}

export interface ImportOptions {
  name?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Texto de progreso en castellano ("Descargando canales… 4,2 MB"). */
  onProgress?: (text: string) => void;
  /** refreshList: rechaza una lista con menos de la mitad de canales que la guardada (actualización automática). */
  guardShrink?: boolean;
}

/* ───────────────────────── Errores ───────────────────────── */

/** Informe del parser adjunto a un error de "0 canales" (para mostrar las líneas problemáticas). */
export function getImportReport(e: unknown): ParseReport | null {
  if (typeof e === 'object' && e !== null) {
    const r = (e as { report?: unknown }).report;
    if (r && typeof r === 'object') return r as ParseReport;
  }
  return null;
}

function withReport(e: ImportError, report: ParseReport): ImportError {
  (e as unknown as { report: ParseReport }).report = report;
  return e;
}

function abortError(): Error {
  const e = new Error('Descarga cancelada');
  e.name = 'AbortError';
  return e;
}

function httpError(status: number): ImportError {
  let msg: string;
  if (status === 401 || status === 403) {
    msg = 'El servidor ha rechazado la petición (error ' + status + '). Revisa el enlace, el usuario y la contraseña, o si tu suscripción sigue activa.';
  } else if (status === 404 || status === 410) {
    msg = 'El servidor no encuentra esa lista (error ' + status + '). Revisa la dirección.';
  } else if (status === 429) {
    msg = 'El servidor limita las peticiones (error 429). Espera un momento y reintenta.';
  } else if (status >= 500) {
    msg = 'El servidor tiene un problema (error ' + status + '). Prueba más tarde.';
  } else {
    msg = 'El servidor ha respondido con el error ' + status + '.';
  }
  return createImportError('http', msg, status);
}

function tooBigError(max: number = MAX_IMPORT_BYTES): ImportError {
  return createImportError('limit', 'El archivo es demasiado grande (máximo ' + Math.round(max / (1024 * 1024)) + ' MB).');
}

function offlineError(): ImportError {
  return createImportError('offline', 'Sin conexión a internet. Conéctate o importa un archivo o texto.');
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** Acciones alternativas que la UI debe ofrecer para cada tipo de error. Nunca vacío. */
export function alternativesFor(kind: ImportErrorKind): Alternative[] {
  switch (kind) {
    case 'cors':
      return ['file', 'text'];
    case 'timeout':
      return ['retry', 'file', 'text'];
    case 'http':
      return ['retry', 'url', 'file', 'text'];
    case 'drive-html':
      return ['url', 'file', 'text'];
    case 'not-m3u':
      return ['url', 'file', 'text', 'xtream'];
    case 'empty':
      return ['file', 'text', 'url'];
    case 'mixed-content':
      return ['url', 'file', 'text'];
    case 'offline':
      return ['retry', 'file', 'text'];
    case 'limit':
      return ['file', 'text'];
    case 'invalid-url':
      return ['url', 'file', 'text'];
    case 'auth':
      return ['xtream', 'url', 'file', 'text'];
    default:
      return ['retry', 'file', 'text'];
  }
}

/** Consejo breve en castellano para mostrar bajo el mensaje de error. */
export function errorHint(kind: ImportErrorKind): string {
  switch (kind) {
    case 'cors':
      return 'Descarga la lista en otro dispositivo y súbela como archivo, o copia su contenido y pégalo.';
    case 'timeout':
      return 'Comprueba tu conexión y vuelve a intentarlo; si la lista es muy grande, usa un archivo.';
    case 'http':
      return 'Revisa que el enlace siga activo y que no haga falta iniciar sesión.';
    case 'drive-html':
      return 'En Drive: Compartir > "Cualquier persona con el enlace", o descarga el archivo e impórtalo.';
    case 'not-m3u':
      return 'El enlace debe apuntar directamente a un archivo .m3u o .m3u8, no a una página web.';
    case 'empty':
      return 'Prueba con otro archivo o pega el contenido de la lista.';
    case 'mixed-content':
      return 'Pide a tu proveedor una dirección https, o usa esta lista en la app de Android / Fire TV.';
    case 'offline':
      return 'Cuando vuelva la conexión podrás reintentarlo.';
    case 'limit':
      return 'Reduce el tamaño o borra listas que no uses.';
    case 'invalid-url':
      return 'Escribe una dirección completa, por ejemplo https://servidor.com/lista.m3u';
    case 'auth':
      return 'Comprueba el usuario y la contraseña, o consulta con tu proveedor si la suscripción sigue activa.';
    default:
      return '';
  }
}

/* ───────────────────────── URLs de nube ───────────────────────── */

interface UrlParts {
  scheme: string;
  host: string;
  path: string;
  query: string;
}

const URL_RE = /^(https?):\/\/([^\/?#]*)([^?#]*)(?:\?([^#]*))?(?:#.*)?$/i;

function splitUrl(u: string): UrlParts | null {
  const m = URL_RE.exec(u);
  if (!m) return null;
  let host = m[2];
  const at = host.lastIndexOf('@');
  if (at >= 0) host = host.slice(at + 1);
  const colon = host.lastIndexOf(':');
  if (colon > 0 && host.charAt(host.length - 1) !== ']') host = host.slice(0, colon);
  return { scheme: m[1].toLowerCase(), host: host.toLowerCase(), path: m[3] || '/', query: m[4] || '' };
}

function queryParam(query: string, key: string): string | null {
  const parts = query ? query.split('&') : [];
  for (let i = 0; i < parts.length; i++) {
    const eq = parts[i].indexOf('=');
    const k = eq >= 0 ? parts[i].slice(0, eq) : parts[i];
    if (k === key) {
      const v = eq >= 0 ? parts[i].slice(eq + 1) : '';
      try {
        return decodeURIComponent(v);
      } catch (e) {
        return v;
      }
    }
  }
  return null;
}

/** Sustituye (o añade) `key=value` conservando el orden y el resto de parámetros tal cual; quita `drop`. */
function setQueryParam(query: string, key: string, value: string, drop: string[]): string {
  const parts = query ? query.split('&') : [];
  const out: string[] = [];
  let done = false;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '') continue;
    const eq = parts[i].indexOf('=');
    const k = eq >= 0 ? parts[i].slice(0, eq) : parts[i];
    if (k === key) {
      if (!done) {
        out.push(key + '=' + value);
        done = true;
      }
    } else if (drop.indexOf(k) < 0) out.push(parts[i]);
  }
  if (!done) out.push(key + '=' + value);
  return out.join('&');
}

/** Añade https:// si el usuario escribió "servidor.com/lista.m3u" sin esquema. */
function ensureScheme(u: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) return u;
  if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?::\d+)?(?:[\/?#]|$)/i.test(u)) return 'https://' + u;
  return u;
}

/**
 * Convierte enlaces "de página" de Dropbox, GitHub, Gist y Google Drive en enlaces de descarga
 * directa. Cualquier otra URL se devuelve igual (recortada).
 */
export function normalizeCloudUrl(url: string): string {
  const trimmed = ensureScheme((url || '').trim());
  const p = splitUrl(trimmed);
  if (!p) return trimmed;
  const host = p.host;
  const segs = p.path.split('/').filter((s) => s !== '');

  if (host === 'www.dropbox.com' || host === 'dropbox.com') {
    const q = setQueryParam(p.query, 'dl', '1', ['raw']);
    return 'https://' + (host === 'dropbox.com' ? 'www.dropbox.com' : host) + p.path + '?' + q;
  }

  if (host === 'github.com' || host === 'www.github.com') {
    if (segs.length >= 5 && (segs[2] === 'blob' || segs[2] === 'raw')) {
      return 'https://raw.githubusercontent.com/' + segs[0] + '/' + segs[1] + '/' + segs.slice(3).join('/');
    }
    return trimmed;
  }

  if (host === 'gist.github.com') {
    if (segs.length === 2) return 'https://gist.githubusercontent.com/' + segs[0] + '/' + segs[1] + '/raw';
    if (segs.length >= 3 && segs[2] === 'raw') return 'https://gist.githubusercontent.com/' + segs[0] + '/' + segs[1] + '/raw' + (segs.length > 3 ? '/' + segs.slice(3).join('/') : '');
    return trimmed;
  }

  if (host === 'drive.google.com') {
    let id: string | null = null;
    const fm = /^\/file\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)/.exec(p.path);
    if (fm) id = fm[1];
    else if (p.path === '/open' || p.path === '/uc') {
      const q = queryParam(p.query, 'id');
      if (q && /^[A-Za-z0-9_-]+$/.test(q)) id = q;
    }
    if (id) return 'https://drive.google.com/uc?export=download&id=' + id;
  }
  return trimmed;
}

/** URL lista para descargar: con esquema, normalizada y validada. Lanza ImportError 'invalid-url'. */
export function prepareUrl(raw: string): string {
  const t = (raw || '').trim();
  if (t === '') throw createImportError('invalid-url', 'Escribe la dirección de la lista.');
  const n = normalizeCloudUrl(t);
  const p = splitUrl(n);
  if (!p || p.host === '' || /\s/.test(n)) {
    throw createImportError('invalid-url', 'La dirección no es válida: debe empezar por http:// o https://');
  }
  return n;
}

/** true si la página es https y la URL es http (el navegador bloquearía la petición). */
export function isMixedContent(url: string, pageProtocol?: string): boolean {
  if (isNativeApp()) return false;
  const proto = pageProtocol !== undefined ? pageProtocol : typeof location !== 'undefined' ? location.protocol : '';
  if (proto !== 'https:') return false;
  const p = splitUrl((url || '').trim());
  if (!p || p.scheme !== 'http') return false;
  if (p.host === 'localhost' || p.host === '127.0.0.1' || p.host === '[::1]' || /\.localhost$/.test(p.host)) return false;
  return true;
}

/* ───────────────────────── Descarga ───────────────────────── */

function utf8DecodeManual(b: Uint8Array): string | null {
  const parts: string[] = [];
  let chunk: number[] = [];
  const flush = (): void => {
    if (chunk.length) {
      parts.push(String.fromCharCode.apply(null, chunk));
      chunk = [];
    }
  };
  const n = b.length;
  let i = 0;
  if (n >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3;
  while (i < n) {
    const c = b[i++];
    let cp: number;
    if (c < 0x80) cp = c;
    else {
      let extra: number;
      let min: number;
      if (c >= 0xc2 && c <= 0xdf) {
        extra = 1;
        cp = c & 0x1f;
        min = 0x80;
      } else if (c >= 0xe0 && c <= 0xef) {
        extra = 2;
        cp = c & 0x0f;
        min = 0x800;
      } else if (c >= 0xf0 && c <= 0xf4) {
        extra = 3;
        cp = c & 0x07;
        min = 0x10000;
      } else return null;
      if (i + extra > n) return null;
      for (let k = 0; k < extra; k++) {
        const d = b[i++];
        if ((d & 0xc0) !== 0x80) return null;
        cp = (cp << 6) | (d & 0x3f);
      }
      if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
    }
    if (cp >= 0x10000) {
      cp -= 0x10000;
      chunk.push(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else chunk.push(cp);
    if (chunk.length >= 4096) flush();
  }
  flush();
  return parts.join('');
}

function latin1Decode(b: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < b.length; i += 8192) {
    parts.push(String.fromCharCode.apply(null, Array.prototype.slice.call(b.subarray(i, Math.min(b.length, i + 8192))) as number[]));
  }
  return parts.join('');
}

/**
 * Bytes → texto: UTF-8 estricto y, si hay secuencias inválidas (caracteres de sustitución),
 * latin1. Funciona sin TextDecoder (`useTextDecoder=false` fuerza esa vía, para pruebas).
 */
export function decodeBytes(bytes: ArrayBuffer | Uint8Array, useTextDecoder: boolean = true): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (useTextDecoder && typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(b);
    } catch (e) {
      return latin1Decode(b);
    }
  }
  const s = utf8DecodeManual(b);
  return s === null ? latin1Decode(b) : s;
}

/** true si el texto es una página HTML (no XML/XMLTV ni M3U). */
export function looksLikeHtml(text: string): boolean {
  const head = text.slice(0, 2048).replace(/^[\s﻿]+/, '').toLowerCase();
  if (head.charAt(0) !== '<') return false;
  return head.indexOf('<!doctype html') === 0 || head.indexOf('<html') === 0 || /^<(head|body|meta|title|script|!--)/.test(head) || head.indexOf('<html') >= 0;
}

const DRIVE_HOST_RE = /(^|\.)(drive|docs|accounts|drive\.usercontent)\.google\.com$|(^|\.)googleusercontent\.com$/;

function isDriveHost(url: string): boolean {
  const p = splitUrl(url);
  return !!p && DRIVE_HOST_RE.test(p.host);
}

function mapFetchError(e: unknown): Error {
  if (isImportError(e)) return e;
  if (e && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError') return e as Error;
  if (isOffline()) return offlineError();
  return createImportError('cors', MSG_CORS);
}

interface DownloadExtra {
  maxBytes: number;
  connectMs: number;
  onBytes?: (bytes: number) => void;
  /** Conservar el objeto que entrega el HTTP nativo en vez de convertirlo a texto. */
  wantData?: boolean;
}

interface Downloaded {
  text: string;
  finalUrl: string;
  data?: unknown;
}

/** Lee el cuerpo por trozos (con progreso y tope de tamaño) o de golpe si el navegador no lo permite. */
function readBody(res: Response, max: number, onBytes?: (bytes: number) => void): Promise<ArrayBuffer | Uint8Array> {
  const body = res.body as { getReader?: () => { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): unknown } } | null | undefined;
  if (!onBytes || !body || typeof body.getReader !== 'function') {
    return res.arrayBuffer().then((buf) => {
      if (buf.byteLength > max) throw tooBigError(max);
      if (onBytes) onBytes(buf.byteLength);
      return buf;
    });
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const pump = (): Promise<ArrayBuffer | Uint8Array> =>
    reader.read().then((r) => {
      if (r.done) {
        if (chunks.length === 1) return chunks[0];
        const all = new Uint8Array(total);
        let off = 0;
        for (let i = 0; i < chunks.length; i++) {
          all.set(chunks[i], off);
          off += chunks[i].length;
        }
        chunks.length = 0;
        return all;
      }
      const v = r.value as Uint8Array;
      total += v.length;
      if (total > max) {
        try {
          reader.cancel();
        } catch (e) {
          /* ya cancelado */
        }
        throw tooBigError(max);
      }
      chunks.push(v);
      onBytes(total);
      return pump();
    });
  return pump();
}

function download(url: string, ctrl: AbortController | null, timeoutMs: number, x: DownloadExtra): Promise<Downloaded> {
  if (isNativeApp()) {
    return nativeGetText(url, timeoutMs, { connectTimeoutMs: x.connectMs, readTimeoutMs: timeoutMs, wantData: x.wantData }).then((r) => {
      if (r.status >= 400) throw httpError(r.status);
      if (r.text.length > x.maxBytes) throw tooBigError(x.maxBytes);
      return { text: r.text, finalUrl: r.url, data: r.data };
    });
  }
  let req: Promise<Response>;
  try {
    const init: RequestInit = { cache: 'no-store', credentials: 'omit', redirect: 'follow' };
    if (ctrl) init.signal = ctrl.signal;
    req = fetch(url, init);
  } catch (e) {
    req = Promise.reject(e);
  }
  return req
    .then((res) => {
      if (!res.ok) throw httpError(res.status);
      const len = res.headers ? Number(res.headers.get('content-length')) : 0;
      if (len > x.maxBytes) throw tooBigError(x.maxBytes);
      return readBody(res, x.maxBytes, x.onBytes).then((buf) => ({ text: decodeBytes(buf), finalUrl: res.url || url }));
    })
    .catch((e) => {
      throw mapFetchError(e);
    });
}

/** Ejecuta `start` con un tope de tiempo que cubre también el cuerpo, y cancelación externa. */
function withTimeout<T>(ms: number, signal: AbortSignal | undefined, start: (ctrl: AbortController | null) => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const abortFetch = (): void => {
      try {
        if (ctrl) ctrl.abort();
      } catch (e) {
        /* nada que cancelar */
      }
    };
    const onExternalAbort = (): void => settle(() => reject(abortError()));
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onExternalAbort);
      fn();
      abortFetch();
    };
    if (signal) {
      if (signal.aborted) {
        reject(abortError());
        return;
      }
      if (typeof signal.addEventListener === 'function') signal.addEventListener('abort', onExternalAbort);
    }
    timer = setTimeout(() => settle(() => reject(createImportError('timeout', 'La descarga tarda demasiado (más de ' + Math.round(ms / 1000) + ' s).'))), ms);
    let p: Promise<T>;
    try {
      p = start(ctrl);
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(
      (v) => settle(() => resolve(v)),
      (e) => settle(() => reject(e)),
    );
  });
}

function guardUrl(url: string): { target: string } | { error: Error } {
  let target: string;
  try {
    target = prepareUrl(url);
  } catch (e) {
    return { error: e as Error };
  }
  if (isOffline()) return { error: offlineError() };
  if (isMixedContent(target)) {
    return {
      error: createImportError(
        'mixed-content',
        'Esta página usa https y esa lista es http: el navegador (Safari, Chrome…) bloquea la descarga y también los vídeos http.',
      ),
    };
  }
  return { target };
}

function extraOf(opts: FetchTextOptions, timeoutMs: number, wantData: boolean): DownloadExtra {
  const max = typeof opts.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : MAX_IMPORT_BYTES;
  const c = typeof opts.connectTimeoutMs === 'number' && opts.connectTimeoutMs > 0 ? Math.min(opts.connectTimeoutMs, timeoutMs) : timeoutMs;
  return { maxBytes: max, connectMs: c, onBytes: opts.onBytes, wantData };
}

function checkTextBody(d: Downloaded, target: string): string {
  if (d.text.trim() === '') throw createImportError('empty', 'La dirección no devuelve ningún contenido.');
  if (looksLikeHtml(d.text)) {
    if (isDriveHost(target) || isDriveHost(d.finalUrl)) throw createImportError('drive-html', MSG_DRIVE_HTML);
    throw createImportError('not-m3u', 'La dirección devuelve una página web, no un archivo de lista.');
  }
  return d.text;
}

/**
 * Descarga texto de una URL. Normaliza enlaces de nube, aplica timeout total, límite de tamaño y
 * decodifica UTF-8/latin1. Rechaza SIEMPRE con ImportError (salvo cancelación externa: AbortError).
 * No interpreta el contenido salvo para detectar páginas HTML; sirve para M3U y XMLTV.
 */
export function fetchText(url: string, opts: FetchTextOptions = {}): Promise<string> {
  const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const g = guardUrl(url);
  if ('error' in g) return Promise.reject(g.error);
  const target = g.target;
  const extra = extraOf(opts, timeoutMs, false);
  return withTimeout(timeoutMs, opts.signal, (ctrl) => download(target, ctrl, timeoutMs, extra)).then((d) => checkTextBody(d, target));
}

/**
 * Descarga y parsea JSON una sola vez (mismos tiempos, tope y errores que fetchText). En la app nativa
 * CapacitorHttp ya entrega el JSON parseado (lo hace en Java según el Content-Type): se usa tal cual.
 * Una respuesta que no es JSON rechaza con ImportError 'not-m3u'.
 */
export function fetchJson(url: string, opts: FetchTextOptions = {}): Promise<unknown> {
  const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const g = guardUrl(url);
  if ('error' in g) return Promise.reject(g.error);
  const target = g.target;
  const extra = extraOf(opts, timeoutMs, true);
  return withTimeout(timeoutMs, opts.signal, (ctrl) => download(target, ctrl, timeoutMs, extra)).then((d) => {
    if (d.data !== undefined) return d.data;
    const text = checkTextBody(d, target);
    try {
      return JSON.parse(text) as unknown;
    } catch (e) {
      throw createImportError('not-m3u', 'El servidor no ha devuelto datos válidos.');
    }
  });
}

/* ───────────────────────── Xtream Codes ───────────────────────── */

function cleanXtreamHost(host: string): { scheme: 'http' | 'https'; hostPort: string } {
  let h = (host || '').trim();
  let scheme: 'http' | 'https' = 'http';
  const m = /^(https?):\/\//i.exec(h);
  if (m) {
    scheme = m[1].toLowerCase() === 'https' ? 'https' : 'http';
    h = h.slice(m[0].length);
  }
  h = h.replace(/[\/?#].*$/, '');
  if (h === '' || /[\s@\\]/.test(h) || !/^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+)(:\d{1,5})?$/.test(h)) {
    throw createImportError('invalid-url', 'La dirección del servidor no es válida. Ejemplo: servidor.com:8080');
  }
  return { scheme, hostPort: h };
}

function xtreamTarget(creds: XtreamCreds): XtreamTarget {
  const h = cleanXtreamHost(creds.host);
  const user = (creds.username || '').trim();
  const pass = (creds.password || '').trim();
  if (user === '' || pass === '') throw createImportError('invalid-url', 'Faltan el usuario o la contraseña.');
  return { scheme: h.scheme, hostPort: h.hostPort, username: user, password: pass };
}

/** Servidor y credenciales validados, para el catálogo de películas y series (vod.ts). */
export function xtreamTargetOf(creds: XtreamCreds): XtreamTarget {
  return xtreamTarget(creds);
}

/** URL de get.php (método clásico). http por defecto; https solo si el usuario lo escribe. Salida HLS por defecto. */
export function buildXtreamUrl(creds: XtreamCreds, output: XtreamExt = 'm3u8'): string {
  return buildGetPhpUrl(xtreamTarget(creds), output);
}

/** Inverso de buildXtreamUrl: null si la URL no es un get.php con usuario y contraseña. */
export function parseXtreamUrl(url: string): XtreamCreds | null {
  const p = splitUrl(ensureScheme((url || '').trim()));
  if (!p || p.path !== '/get.php') return null;
  const user = queryParam(p.query, 'username');
  const pass = queryParam(p.query, 'password');
  if (!user || !pass) return null;
  const m = URL_RE.exec(ensureScheme(url.trim()));
  if (!m) return null;
  let hostPort = m[2];
  const at = hostPort.lastIndexOf('@');
  if (at >= 0) hostPort = hostPort.slice(at + 1);
  return { host: (p.scheme === 'https' ? 'https://' : '') + hostPort, username: user, password: pass };
}

/* ───────────────────────── Alto nivel ───────────────────────── */

function assertCanAdd(): Promise<void> {
  return getPlaylists().then((lists) => {
    if (lists.length >= MAX_LISTS) {
      throw createImportError('limit', 'Has alcanzado el máximo de ' + MAX_LISTS + ' listas. Borra alguna para añadir otra.');
    }
  });
}

function parseOrFail(text: string): { channels: ReturnType<typeof parseM3U>['channels']; report: ParseReport } {
  const parsed = parseM3U(text);
  if (parsed.channels.length > 0) return parsed;
  const empty = text.trim() === '';
  const reason = parsed.report.issues.length > 0 && parsed.report.issues[0].reason ? parsed.report.issues[0].reason : 'No se ha encontrado ningún canal.';
  const err = createImportError(empty ? 'empty' : 'not-m3u', empty ? 'No hay contenido que importar.' : reason);
  throw withReport(err, parsed.report);
}

interface NewListSpec {
  name: string;
  kind: PlaylistKind;
  sourceUrl?: string;
  xtream?: XtreamCreds;
  account?: ListAccount;
}

function saveNewList(text: string, spec: NewListSpec): Promise<ImportResult> {
  let parsed: ReturnType<typeof parseOrFail>;
  try {
    parsed = parseOrFail(text);
  } catch (e) {
    return Promise.reject(e);
  }
  return getPlaylists().then((lists) => saveParsed(parsed, spec, uniqueName(spec.name, lists)));
}

/** Nombre único entre las listas existentes: "Nombre (2)", "Nombre (3)"... Solo la demo puede llamarse "Demo". */
export function uniqueName(wanted: string, lists: Array<{ name: string }>): string {
  let base = wanted.trim() || 'Lista';
  if (base.toLowerCase() === 'demo') base = 'Demo (importada)';
  const taken: { [k: string]: boolean } = {};
  for (let i = 0; i < lists.length; i++) taken[lists[i].name.toLowerCase()] = true;
  if (!taken[base.toLowerCase()]) return base;
  for (let n = 2; n < 1000; n++) {
    const suffix = ' (' + n + ')';
    const cand = (base.length + suffix.length > 60 ? base.slice(0, 60 - suffix.length).trim() : base) + suffix;
    if (!taken[cand.toLowerCase()]) return cand;
  }
  return base;
}

function saveParsed(parsed: ReturnType<typeof parseOrFail>, spec: NewListSpec, name: string): Promise<ImportResult> {
  const now = Date.now();
  const id = newListId();
  const playlist: Playlist = {
    id,
    name,
    kind: spec.kind,
    createdAt: now,
    updatedAt: now,
    channelCount: parsed.channels.length,
    isDemo: false,
  };
  if (spec.sourceUrl) playlist.sourceUrl = spec.sourceUrl;
  if (spec.xtream) playlist.xtream = spec.xtream;
  if (spec.account) playlist.account = spec.account;
  return addPlaylistWithChannels(playlist, toChannels(id, parsed.channels)).then((saved) => ({ playlist: saved, report: parsed.report }));
}

function cleanName(name: string | undefined, fallback: string): string {
  const n = (name || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  const out = n !== '' ? n : fallback;
  return out.length > 60 ? out.slice(0, 60).trim() : out;
}

function hostOf(url: string): string {
  const p = splitUrl(url);
  return p ? p.host : '';
}

/** Un texto pegado que es solo una URL http(s). */
function asSingleUrl(text: string): string | null {
  const t = text.trim();
  return /^https?:\/\/\S+$/i.test(t) ? t : null;
}

function readFileBytes(file: File): Promise<ArrayBuffer> {
  if (typeof (file as { arrayBuffer?: unknown }).arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result as ArrayBuffer);
    fr.onerror = () => reject(createImportError('empty', 'No se pudo leer el archivo.'));
    fr.readAsArrayBuffer(file);
  });
}

export function importFromText(text: string, name?: string, opts?: ImportOptions): Promise<ImportResult> {
  const url = asSingleUrl(text || '');
  if (url) return importFromUrl(url, { name: name, timeoutMs: opts && opts.timeoutMs, signal: opts && opts.signal });
  if ((text || '').trim() === '') return Promise.reject(createImportError('empty', 'No hay texto que importar. Pega el contenido de la lista.'));
  return assertCanAdd().then(() => saveNewList(text, { name: cleanName(name, 'Lista pegada'), kind: 'text' }));
}

export function importFromFile(file: File, name?: string): Promise<ImportResult> {
  if (file.size > MAX_IMPORT_BYTES) return Promise.reject(tooBigError());
  if (file.size === 0) return Promise.reject(createImportError('empty', 'El archivo está vacío.'));
  const base = (file.name || '').replace(/\.[A-Za-z0-9]{1,5}$/, '');
  return assertCanAdd()
    .then(() => readFileBytes(file))
    .then((buf) => saveNewList(decodeBytes(buf), { name: cleanName(name, cleanName(base, 'Lista importada')), kind: 'file' }));
}

export function importFromUrl(url: string, opts: ImportOptions = {}): Promise<ImportResult> {
  let target: string;
  try {
    target = prepareUrl(url);
  } catch (e) {
    return Promise.reject(e);
  }
  const creds = parseXtreamUrl(target);
  if (creds) return importFromXtream(creds, opts.name, opts);
  return assertCanAdd()
    .then(() => fetchText(target, { timeoutMs: opts.timeoutMs, signal: opts.signal }))
    .then((text) => saveNewList(text, { name: cleanName(opts.name, hostOf(target) ? hostOf(target) + ' (URL)' : 'Lista'), kind: 'url', sourceUrl: target }));
}

/* ───────────────────────── Importación Xtream (API JSON, con caída a get.php) ───────────────────────── */

interface XtreamLoaded {
  channels: ParsedChannel[];
  report: ParseReport;
  notice?: string;
  account?: ListAccount;
}

function mb(bytes: number): string {
  return (Math.round(bytes / 104857.6) / 10).toFixed(1).replace('.', ',') + ' MB';
}

function isAbortErr(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError';
}

function xtreamTimeout(what: string, ms: number): ImportError {
  return createImportError('timeout', what + ' (más de ' + Math.round(ms / 1000) + ' s). Comprueba la dirección y el puerto del servidor y tu conexión.');
}

/** Errores tras los que no sirve probar otro método: la causa es del servidor, de la red o de la cuenta. */
function isHardXtreamError(e: unknown): boolean {
  if (!isImportError(e)) return !isNotApiError(e);
  return e.kind === 'auth' || e.kind === 'timeout' || e.kind === 'offline' || e.kind === 'cors' || e.kind === 'mixed-content' || e.kind === 'invalid-url' || e.kind === 'limit';
}

/** Mensaje claro cuando ya no hay más métodos que probar. Nunca incluye usuario, contraseña ni URL. */
function blockedError(e: unknown): Error {
  if (isImportError(e) && e.kind === 'http' && (e.status === 401 || e.status === 403)) {
    return createImportError('auth', 'El servidor rechaza el acceso (error ' + e.status + '). Revisa el usuario y la contraseña, o puede que tu proveedor bloquee esta app.', e.status);
  }
  return e as Error;
}

function xtreamHardError(e: unknown, what: string, ms: number): Error {
  if (isImportError(e) && e.kind === 'timeout') return xtreamTimeout(what, ms);
  if (isImportError(e) && e.kind === 'limit') {
    return createImportError('limit', 'La respuesta del servidor es demasiado grande (más de ' + Math.round(XTREAM_MAX_BYTES / (1024 * 1024)) + ' MB). Prueba con la lista M3U que te dé tu proveedor.');
  }
  return e as Error;
}

/** Método clásico: get.php en HLS y, si el servidor lo rechaza, en ts. */
function loadXtreamGetPhp(t: XtreamTarget, opts: ImportOptions): Promise<XtreamLoaded> {
  const outputs: XtreamExt[] = ['m3u8', 'ts'];
  const total = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? Math.max(opts.timeoutMs, XTREAM_TOTAL_MS) : XTREAM_TOTAL_MS;
  const attempt = (i: number): Promise<XtreamLoaded> => {
    const output = outputs[i];
    if (opts.onProgress) opts.onProgress('Descargando la lista M3U del servidor…');
    return fetchText(buildGetPhpUrl(t, output), {
      timeoutMs: total,
      connectTimeoutMs: XTREAM_CONNECT_MS,
      signal: opts.signal,
      onBytes: opts.onProgress ? (n) => opts.onProgress!('Descargando la lista M3U… ' + mb(n)) : undefined,
    })
      .then((text) => {
        if (opts.onProgress) opts.onProgress('Procesando la lista…');
        const parsed = parseOrFail(text);
        const notice =
          output === 'ts'
            ? 'El servidor no ofrece listas HLS (.m3u8): los canales usan MPEG-TS (.ts), que puede no reproducirse en todos los dispositivos.'
            : 'La API del servidor no está disponible: se ha importado con la lista M3U clásica.';
        return { channels: parsed.channels, report: parsed.report, notice };
      })
      .catch((e: unknown) => {
        if (isAbortErr(e)) throw e;
        const retry = i + 1 < outputs.length && (!isImportError(e) || e.kind === 'http' || e.kind === 'not-m3u' || e.kind === 'empty');
        if (retry) return attempt(i + 1);
        if (isImportError(e) && e.kind === 'timeout') throw xtreamTimeout('El servidor tarda demasiado en enviar la lista', total);
        if (isImportError(e) && e.kind === 'limit') throw xtreamHardError(e, '', total);
        throw blockedError(e);
      });
  };
  return attempt(0);
}

/**
 * Carga los canales Xtream: 1) player_api.php (cuenta, categorías, canales en JSON, HLS);
 * 2) si el servidor no tiene API o la bloquea, get.php con output=m3u8; 3) por último output=ts.
 */
function loadXtream(creds: XtreamCreds, opts: ImportOptions): Promise<XtreamLoaded> {
  let t: XtreamTarget;
  try {
    t = xtreamTarget(creds);
  } catch (e) {
    return Promise.reject(e);
  }
  const say = (text: string): void => {
    if (opts.onProgress) opts.onProgress(text);
  };
  const total = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? Math.max(opts.timeoutMs, XTREAM_TOTAL_MS) : XTREAM_TOTAL_MS;
  const fallback = (e: unknown): Promise<XtreamLoaded> => {
    if (isAbortErr(e) || isHardXtreamError(e)) throw e;
    return loadXtreamGetPhp(t, opts);
  };

  say('Conectando con el servidor…');
  return fetchJson(buildApiUrl(t), { timeoutMs: XTREAM_CONNECT_MS, connectTimeoutMs: XTREAM_CONNECT_MS, maxBytes: XTREAM_INFO_MAX_BYTES, signal: opts.signal })
    .then((info) => parseAccountInfo(info, Math.floor(Date.now() / 1000)))
    .then(
      (account) => {
        say('Descargando categorías…');
        return fetchJson(buildApiUrl(t, 'get_live_categories'), {
          timeoutMs: XTREAM_CATEGORIES_MS,
          connectTimeoutMs: XTREAM_CONNECT_MS,
          maxBytes: XTREAM_CATEGORIES_MAX_BYTES,
          signal: opts.signal,
        }).then(
          (c) => ({ cats: parseCategories(c), order: categoryOrder(c) }),
          (e: unknown) => {
            if (isAbortErr(e)) throw e;
            return { cats: parseCategories(null), order: [] }; // sin categorías los canales quedan sin grupo, pero se importan
          },
        ).then(({ cats, order }) => {
          say('Descargando canales…');
          return fetchJson(buildApiUrl(t, 'get_live_streams'), {
            timeoutMs: total,
            connectTimeoutMs: XTREAM_CONNECT_MS,
            maxBytes: XTREAM_MAX_BYTES,
            signal: opts.signal,
            onBytes: (n) => say('Descargando canales… ' + mb(n)),
          }).then(
            (streams) => {
              const ext = chooseExt(account);
              const n = Array.isArray(streams) ? streams.length : 0;
              say('Procesando ' + n + (n === 1 ? ' canal…' : ' canales…'));
              let conv: ReturnType<typeof convertLiveStreams>;
              try {
                conv = convertLiveStreams(streams, cats, t, ext, order);
              } catch (e) {
                return fallback(e);
              }
              if (conv.channels.length === 0) return loadXtreamGetPhp(t, opts);
              const notice = ext === 'ts' ? 'El servidor solo permite MPEG-TS (.ts), no HLS (.m3u8): puede que algunos canales no se reproduzcan en este dispositivo.' : undefined;
              return { channels: conv.channels, report: conv.report, notice, account: { expiresAt: account.expiresAt, maxConnections: account.maxConnections, checkedAt: Date.now() } };
            },
            (e: unknown) => {
              if (isAbortErr(e)) throw e;
              if (isImportError(e) && (e.kind === 'timeout' || e.kind === 'limit')) throw xtreamHardError(e, 'El servidor tarda demasiado en enviar los canales', total);
              return fallback(e);
            },
          );
        });
      },
      (e: unknown) => {
        if (isAbortErr(e) || isAuthErr(e)) throw e;
        if (isImportError(e) && e.kind === 'timeout') throw xtreamHardError(e, 'El servidor no responde', XTREAM_CONNECT_MS);
        return fallback(e);
      },
    );
}

function isAuthErr(e: unknown): boolean {
  return isImportError(e) && e.kind === 'auth';
}

function saveXtreamLoaded(loaded: XtreamLoaded, clean: XtreamCreds, name: string | undefined, fallbackName: string, opts: ImportOptions): Promise<ImportResult> {
  if (opts.onProgress) opts.onProgress('Guardando la lista…');
  return getPlaylists().then((lists) => {
    const spec: NewListSpec = { name: cleanName(name, fallbackName), kind: 'xtream', xtream: clean, account: loaded.account };
    return saveParsed({ channels: loaded.channels, report: loaded.report }, spec, uniqueName(spec.name, lists)).then((r) => {
      if (loaded.notice) r.notice = loaded.notice;
      return r;
    });
  });
}

export function importFromXtream(creds: XtreamCreds, name?: string, opts: ImportOptions = {}): Promise<ImportResult> {
  let host: string;
  const clean: XtreamCreds = { host: (creds.host || '').trim(), username: (creds.username || '').trim(), password: (creds.password || '').trim() };
  try {
    host = xtreamTarget(clean).hostPort;
  } catch (e) {
    return Promise.reject(e);
  }
  return assertCanAdd()
    .then(() => loadXtream(clean, opts))
    .then((loaded) => saveXtreamLoaded(loaded, clean, name, cleanName(opts.name, host.replace(/:\d+$/, '') + ' (Xtream)'), opts));
}

/**
 * Demostración: intenta la lista remota (8 s) y, si falla por cualquier motivo, usa la embebida.
 * Si ya existe una lista Demo la actualiza en vez de duplicarla.
 */
export function importDemo(opts: { signal?: AbortSignal } = {}): Promise<ImportResult> {
  return fetchText(DEMO_URL, { timeoutMs: DEMO_REMOTE_TIMEOUT_MS, signal: opts.signal }).then(
    (text) =>
      saveDemoFromText(text).then(
        (r) => ({ playlist: r.playlist, report: r.report, usedFallback: false }),
        (e) => {
          if (isImportError(e) && e.kind === 'limit') throw e;
          return saveDemoFromText(DEMO_M3U).then((r) => ({ playlist: r.playlist, report: r.report, usedFallback: true }));
        },
      ),
    (e) => {
      if (e && (e as { name?: unknown }).name === 'AbortError') throw e;
      return saveDemoFromText(DEMO_M3U).then((r) => ({ playlist: r.playlist, report: r.report, usedFallback: true }));
    },
  );
}

/**
 * Vuelve a descargar una lista conservando id, nombre y favoritos (los favoritos se identifican
 * por URL). Si la nueva descarga no trae canales, no toca nada y lanza el error con su informe.
 */
export function refreshList(playlist: Playlist, opts: ImportOptions = {}): Promise<ImportResult> {
  if (playlist.isDemo || playlist.kind === 'demo') return importDemo({ signal: opts.signal });
  const checkShrink = (list: XtreamLoaded['channels']): Channel[] => {
    if (opts.guardShrink && suspiciousShrink(playlist.channelCount, list.length)) {
      throw createImportError('empty', 'El servidor ha enviado muchos menos canales que antes (' + list.length + '): se mantiene la lista que tenías. Puedes actualizarla a mano desde Listas.');
    }
    return toChannels(playlist.id, list);
  };
  const finish = (loaded: XtreamLoaded): Promise<ImportResult> =>
    replaceChannels(playlist.id, checkShrink(loaded.channels), loaded.account).then((saved) => {
      const r: ImportResult = { playlist: saved.playlist, report: loaded.report, unchanged: !saved.changed };
      if (loaded.notice) r.notice = loaded.notice;
      return r;
    });
  let xt: XtreamCreds | null = null;
  let url = '';
  try {
    if (playlist.kind === 'xtream' && playlist.xtream) xt = playlist.xtream;
    else if (playlist.kind === 'url' && playlist.sourceUrl) {
      url = prepareUrl(playlist.sourceUrl);
      xt = parseXtreamUrl(url);
    } else {
      throw createImportError('invalid-url', 'Esta lista se importó desde un archivo o texto y no se puede actualizar sola. Impórtala de nuevo.');
    }
  } catch (e) {
    return Promise.reject(e);
  }
  if (xt) return loadXtream(xt, opts).then(finish);
  return fetchText(url, { timeoutMs: opts.timeoutMs, signal: opts.signal }).then((text) => {
    const parsed = parseOrFail(text);
    return replaceChannels(playlist.id, checkShrink(parsed.channels)).then((saved) => ({ playlist: saved.playlist, report: parsed.report, unchanged: !saved.changed }));
  });
}

/** Estado de la cuenta (caducidad y conexiones). null si la lista no es Xtream. */
export function fetchXtreamAccount(playlist: Playlist): Promise<XtreamAccount | null> {
  let creds: XtreamCreds | null = playlist.xtream || null;
  if (!creds && playlist.sourceUrl) creds = parseXtreamUrl(playlist.sourceUrl);
  if (!creds) return Promise.resolve(null);
  let url: string;
  try {
    url = buildApiUrl(xtreamTarget(creds));
  } catch (_e) {
    return Promise.resolve(null);
  }
  return fetchJson(url, { timeoutMs: 8000, connectTimeoutMs: 8000, maxBytes: XTREAM_INFO_MAX_BYTES }).then((info) => parseAccountInfo(info, Math.floor(Date.now() / 1000)));
}

export { DEMO_NAME };
