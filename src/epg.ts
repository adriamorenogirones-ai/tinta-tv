/**
 * Guía EPG (XMLTV): importación (archivo, URL, texto; .xml y .xml.gz), almacenamiento en IndexedDB acotado a
 * ayer-hoy-mañana, consulta ahora/después por canal y extensión del reproductor.
 *
 * Qué se guarda (decisión): TODOS los programas que solapan la ventana ayer-hoy-mañana de los canales de las listas
 * cargadas, y, para no perder guía si el usuario añade otra lista después, también los de canales que ahora no están
 * en ninguna lista, hasta un tope (OTHER_BUDGET programas; con listas sin tvg-id, EMPTY_LISTS_BUDGET). Los programas de
 * canales conocidos nunca se descartan por ese tope (solo por el tope duro KNOWN_BUDGET, que se avisa como "truncada").
 * Del texto de descripción solo se conservan 140 caracteres. El tvg-id se compara sin espacios y en minúsculas.
 *
 * Zona horaria: una fecha XMLTV sin zona se interpreta como UTC (según la especificación).
 * DOMParser es síncrono: analizar el XML entero bloquea el hilo durante el tiempo que tarde el navegador en construir
 * el árbol (decenas de ms por cada MB); lo que viene después (recorrer los programas, filtrar) se hace por lotes cediendo
 * el hilo cada ~20 ms.
 */
import {
  clearEpg,
  getChannels,
  getEpgForChannel,
  getEpgMeta,
  getPlaylists,
  replaceEpg,
} from './db';
import type { EpgMeta } from './db';
import { decodeBytes, fetchText, looksLikeHtml, MAX_IMPORT_BYTES } from './importers';
import { isNativeApp } from './nativeHttp';
import { getAllChannels, subscribeState } from './state';
import { createImportError, isImportError } from './types';
import type { Channel, EpgProgramme } from './types';
import {
  epgWindow,
  fillMissingStops,
  findNowNext,
  indicatorText,
  minuteOf,
  nowNextText,
  normalizeTvgId,
  overlapsWindow,
  parseXmltvDate,
  progressFraction,
} from './epgLogic';
import type { NowNext, RawProgramme } from './epgLogic';
import { hasXmlEntityDecl } from './security';
import { registerPlayerExtension } from './ui/shared';
import './ui/epgView';

export type { NowNext } from './epgLogic';

/** Tope de texto XML a analizar (caracteres), ya descomprimido. */
export const MAX_XML_CHARS = 100 * 1024 * 1024;
/** Tope de elementos <programme> analizados (acota memoria y tiempo con una guía hostil). */
export const MAX_PROGRAMMES = 3000000;
export const KNOWN_BUDGET = 400000;
export const OTHER_BUDGET = 100000;
export const EMPTY_LISTS_BUDGET = 200000;
const DESC_MAX = 140;
const YIELD_MS = 20;
const EPG_TIMEOUT_MS = 60000;

/* ───────────────────────── Tipos públicos ───────────────────────── */

export type EpgPhase = 'reading' | 'decompressing' | 'parsing' | 'scanning' | 'saving';

export interface EpgProgress {
  phase: EpgPhase;
  /** Progreso dentro de la fase si se conoce. */
  done?: number;
  total?: number;
}

export interface EpgImportOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (p: EpgProgress) => void;
}

export interface ParseXmltvOptions extends EpgImportOptions {
  now?: number;
  /** tvg-id normalizados de las listas cargadas (prioritarios ante el tope). */
  known?: Set<string>;
}

export interface ParsedEpg {
  programmes: EpgProgramme[];
  /** Canales (tvg-id) con al menos un programa guardado. */
  channels: number;
  /** Programas presentes en el XML. */
  total: number;
  /** Programas descartados por caer fuera de la ventana o no tener fechas válidas. */
  discarded: number;
  /** true si se alcanzó algún tope y se descartaron programas válidos. */
  truncated: boolean;
}

export interface EpgImportResult {
  programmes: number;
  channels: number;
  total: number;
  truncated: boolean;
  /** Canales de la lista activa con guía tras importar. */
  matched: number;
  /** Duración total de la operación (ms). */
  ms: number;
}

export interface EpgInfo {
  loaded: boolean;
  updatedAt: number;
  source: string;
  programmes: number;
  channels: number;
  matched: number;
}

interface StoredMeta extends EpgMeta {
  /** tvg-id normalizados con guía. */
  ids: string[];
  /** Inicio de la ventana con la que se guardó (para la limpieza de caducados). */
  windowStart: number;
}

/* ───────────────────────── Utilidades ───────────────────────── */

function abortError(): Error {
  const e = new Error('Importación cancelada');
  e.name = 'AbortError';
  return e;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function yieldThread(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** Cede el hilo si llevamos más de YIELD_MS trabajando desde `since`. Devuelve el nuevo instante de referencia. */
function maybeYield(since: number, signal: AbortSignal | undefined): Promise<number> | number {
  if (signal && signal.aborted) throw abortError();
  if (nowMs() - since < YIELD_MS) return since;
  return yieldThread().then(() => {
    if (signal && signal.aborted) throw abortError();
    return nowMs();
  });
}

function hostOf(url: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^\/?#@]*@)?([^\/?#:]+)/i.exec(url);
  return m ? m[1] : '';
}

function mapStoreError(e: unknown): Error {
  const name = e && typeof e === 'object' ? (e as { name?: string }).name : '';
  if (name === 'QuotaError' || name === 'QuotaExceededError') {
    return createImportError('limit', 'No hay espacio suficiente en este dispositivo para guardar la guía. Se conserva la guía anterior. Libera espacio o prueba con una guía más pequeña.');
  }
  return e instanceof Error ? e : new Error('No se pudo guardar la guía.');
}

/* ───────────────────────── Parseo XMLTV ───────────────────────── */

interface RawEntry extends RawProgramme {
  title: string;
  desc: string;
}

function childText(el: Element, tag: string): string {
  const c = el.getElementsByTagName(tag)[0];
  return c && c.textContent ? c.textContent.trim() : '';
}

/**
 * Analiza un XMLTV con DOMParser. Lanza ImportError claros ante texto vacío, HTML, XML mal formado, XML que no es
 * XMLTV o sin programas en la ventana. Trabaja por lotes cediendo el hilo.
 */
export function parseXmltv(input: string, opts: ParseXmltvOptions = {}): Promise<ParsedEpg> {
  return Promise.resolve().then(() => parseXmltvAsync(input, opts));
}

async function parseXmltvAsync(input: string, opts: ParseXmltvOptions): Promise<ParsedEpg> {
  const signal = opts.signal;
  const report = (p: EpgProgress): void => {
    if (opts.onProgress) opts.onProgress(p);
  };
  const text = (input || '').replace(/^﻿/, '');
  if (text.trim() === '') throw createImportError('empty', 'La guía está vacía: no hay nada que importar.');
  if (looksLikeHtml(text)) {
    throw createImportError('not-m3u', 'Esto es una página web, no una guía XMLTV. Comprueba que el enlace apunte directamente al archivo .xml o .xml.gz.');
  }
  if (text.length > MAX_XML_CHARS) {
    throw createImportError('limit', 'La guía descomprimida es demasiado grande (más de ' + Math.round(MAX_XML_CHARS / (1024 * 1024)) + ' MB). Usa una guía más pequeña, por ejemplo solo de tus canales.');
  }
  if (hasXmlEntityDecl(text)) {
    throw createImportError('not-m3u', 'La guía declara entidades XML (<!ENTITY), algo que XMLTV no necesita y que se rechaza por seguridad.');
  }
  if (typeof DOMParser === 'undefined') throw createImportError('limit', 'Este dispositivo no puede analizar archivos XML.');

  report({ phase: 'parsing' });
  await yieldThread(); // deja pintar "Analizando…" antes del bloqueo síncrono de DOMParser
  if (signal && signal.aborted) throw abortError();
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(text, 'application/xml');
  } catch (_e) {
    throw createImportError('not-m3u', 'El archivo XML está dañado o incompleto y no se puede leer.');
  }
  const root = doc.documentElement;
  if (!root || root.nodeName === 'parsererror' || doc.getElementsByTagName('parsererror').length > 0) {
    throw createImportError('not-m3u', 'El archivo XML está dañado o incompleto y no se puede leer. Comprueba que se descargó entero.');
  }
  if (root.nodeName.toLowerCase() !== 'tv') {
    throw createImportError('not-m3u', 'Es un XML válido, pero no una guía XMLTV (falta la etiqueta raíz <tv>).');
  }
  const els = doc.getElementsByTagName('programme');
  const total = els.length;
  if (total === 0) throw createImportError('empty', 'La guía no contiene ningún programa (<programme>).');
  if (total > MAX_PROGRAMMES) {
    throw createImportError('limit', 'La guía tiene demasiados programas (más de ' + Math.round(MAX_PROGRAMMES / 1000000) + ' millones). Usa una guía más pequeña, por ejemplo solo de tus canales.');
  }

  const win = epgWindow(typeof opts.now === 'number' ? opts.now : Date.now());
  const byChannel = new Map<string, RawEntry[]>();
  let ref = nowMs();
  let discarded = 0;
  for (let i = 0; i < total; i++) {
    if ((i & 255) === 0) {
      const r = maybeYield(ref, signal);
      if (typeof r === 'number') ref = r;
      else {
        ref = await r;
        report({ phase: 'scanning', done: i, total });
      }
    }
    const el = els[i];
    const id = normalizeTvgId(el.getAttribute('channel'));
    const start = parseXmltvDate(el.getAttribute('start'));
    if (!id || start === null) {
      discarded++;
      continue;
    }
    const stopAttr = el.getAttribute('stop');
    const stop = stopAttr ? parseXmltvDate(stopAttr) : null;
    if (start >= win.end || (stop !== null && stop > start && stop <= win.start)) {
      discarded++;
      continue;
    }
    let list = byChannel.get(id);
    if (!list) {
      list = [];
      byChannel.set(id, list);
    }
    const desc = childText(el, 'desc');
    list.push({ start, stop, title: childText(el, 'title') || 'Sin título', desc: desc.length > DESC_MAX ? desc.slice(0, DESC_MAX - 1) + '…' : desc });
  }

  // Por canal: ordenar, rellenar stop ausente, filtrar por ventana y aplicar topes.
  const known = opts.known || new Set<string>();
  const otherBudget = known.size === 0 ? EMPTY_LISTS_BUDGET : OTHER_BUDGET;
  let otherUsed = 0;
  let knownUsed = 0;
  let truncated = false;
  const out: EpgProgramme[] = [];
  let channels = 0;
  const ids: string[] = [];
  byChannel.forEach((_v, k) => ids.push(k));
  // Los canales conocidos primero, para que el tope nunca los sacrifique.
  ids.sort((a, b) => (known.has(a) ? 0 : 1) - (known.has(b) ? 0 : 1));
  for (let i = 0; i < ids.length; i++) {
    const r = maybeYield(ref, signal);
    if (typeof r === 'number') ref = r;
    else {
      ref = await r;
      report({ phase: 'scanning', done: i, total: ids.length });
    }
    const id = ids[i];
    const isKnown = known.has(id);
    const filled = fillMissingStops(byChannel.get(id) as RawEntry[]);
    let kept = 0;
    for (let j = 0; j < filled.length; j++) {
      const p = filled[j];
      if (!overlapsWindow(p.start, p.stop, win)) {
        discarded++;
        continue;
      }
      if (isKnown ? knownUsed >= KNOWN_BUDGET : otherUsed >= otherBudget) {
        truncated = true;
        discarded++;
        continue;
      }
      if (isKnown) knownUsed++;
      else otherUsed++;
      out.push({ channelId: id, title: p.title, desc: p.desc, start: p.start, stop: p.stop });
      kept++;
    }
    // Descartados por no poder deducir su fin (último programa sin stop).
    discarded += byChannel.get(id)!.length - filled.length;
    if (kept > 0) channels++;
    byChannel.delete(id);
  }
  return { programmes: out, channels, total, discarded, truncated };
}

/* ───────────────────────── Descompresión .gz ───────────────────────── */

function isGzip(b: Uint8Array): boolean {
  return b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
}

async function gunzip(bytes: Uint8Array, signal: AbortSignal | undefined): Promise<string> {
  const DS = (typeof window !== 'undefined' ? (window as unknown as { DecompressionStream?: new (f: string) => unknown }).DecompressionStream : undefined) as
    | (new (f: string) => ReadableWritablePair<Uint8Array, Uint8Array>)
    | undefined;
  if (!DS) {
    throw createImportError(
      'limit',
      'Este dispositivo no sabe descomprimir archivos .gz. Descomprime la guía (.xml) en otro dispositivo e impórtala como archivo, o pega su contenido.',
    );
  }
  try {
    const body = new Response(new Blob([bytes as unknown as ArrayBuffer])).body;
    if (!body) throw new Error('sin flujo');
    const reader = body.pipeThrough(new DS('gzip')).getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      if (signal && signal.aborted) {
        try {
          void reader.cancel();
        } catch (_e) {
          /* ya cerrado */
        }
        throw abortError();
      }
      const r = await reader.read();
      if (r.done) break;
      size += r.value.length;
      if (size > MAX_XML_CHARS) {
        try {
          void reader.cancel();
        } catch (_e) {
          /* ya cerrado */
        }
        throw createImportError('limit', 'La guía descomprimida es demasiado grande (más de ' + Math.round(MAX_XML_CHARS / (1024 * 1024)) + ' MB). Usa una guía más pequeña.');
      }
      chunks.push(r.value);
    }
    const all = new Uint8Array(size);
    let off = 0;
    for (let i = 0; i < chunks.length; i++) {
      all.set(chunks[i], off);
      off += chunks[i].length;
    }
    return decodeBytes(all);
  } catch (e) {
    if (isImportError(e) || (e && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError')) throw e;
    throw createImportError(
      'not-m3u',
      'No se pudo descomprimir el archivo .gz: está dañado o incompleto' + (isNativeApp() ? ' (en la app Android descomprímelo antes e impórtalo como archivo .xml).' : '.'),
    );
  }
}

/* ───────────────────────── Estado en memoria ───────────────────────── */

let meta: StoredMeta | null = null;
let idSet: Set<string> = new Set<string>();
let busy = false;
const listeners: Array<() => void> = [];
const nnCache = new Map<string, { minute: number; value: NowNext }>();
const nnPending = new Map<string, Promise<NowNext>>();

function setMeta(m: StoredMeta | null): void {
  meta = m;
  idSet = new Set<string>(m && m.ids ? m.ids : []);
  nnCache.clear();
  nnPending.clear();
}

function notify(): void {
  const copy = listeners.slice();
  for (let i = 0; i < copy.length; i++) {
    try {
      copy[i]();
    } catch (_e) {
      /* un suscriptor roto no afecta a los demás */
    }
  }
}

/** Avisa al cambiar la guía (importar, borrar, limpieza) o la lista activa. Devuelve la baja. */
export function subscribeEpg(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}

function asStored(m: EpgMeta | null): StoredMeta | null {
  if (!m) return null;
  const x = m as Partial<StoredMeta>;
  return { updatedAt: m.updatedAt, source: m.source, channels: m.channels, programmes: m.programmes, ids: Array.isArray(x.ids) ? x.ids : [], windowStart: typeof x.windowStart === 'number' ? x.windowStart : 0 };
}

let loadPromise: Promise<void> | null = null;

/** Carga los metadatos guardados (idempotente). */
export function loadEpg(): Promise<void> {
  if (!loadPromise) {
    loadPromise = getEpgMeta().then(
      (m) => {
        setMeta(asStored(m));
        notify();
      },
      () => {
        loadPromise = null;
      },
    );
  }
  return loadPromise;
}

export function isEpgBusy(): boolean {
  return busy;
}

/* ───────────────────────── Consultas ───────────────────────── */

function matchedCount(): number {
  if (!meta) return 0;
  const chs = getAllChannels();
  let n = 0;
  for (let i = 0; i < chs.length; i++) {
    const id = normalizeTvgId(chs[i].tvgId);
    if (id && idSet.has(id)) n++;
  }
  return n;
}

export function getEpgInfo(): EpgInfo {
  return {
    loaded: meta !== null,
    updatedAt: meta ? meta.updatedAt : 0,
    source: meta ? meta.source : '',
    programmes: meta ? meta.programmes : 0,
    channels: meta ? meta.channels : 0,
    matched: matchedCount(),
  };
}

/** "EPG: X canales con guía": canales de la lista activa cuyo tvg-id tiene guía. */
export function getEpgIndicator(): string {
  return indicatorText(matchedCount(), meta !== null);
}

/**
 * Ahora / después de un canal. Caché por canal y por minuto; sin tvg-id, sin guía o sin coincidencia devuelve
 * `{now: null, next: null}` sin consultar la base de datos.
 */
export function getNowNext(channel: Pick<Channel, 'tvgId'>, at?: number): Promise<NowNext> {
  const empty: NowNext = { now: null, next: null };
  const id = normalizeTvgId(channel.tvgId);
  if (!id || !meta || !idSet.has(id)) return Promise.resolve(empty);
  const t = typeof at === 'number' ? at : Date.now();
  const minute = minuteOf(t);
  const hit = nnCache.get(id);
  if (hit && hit.minute === minute) return Promise.resolve(hit.value);
  const key = id + '|' + minute;
  const pending = nnPending.get(key);
  if (pending) return pending;
  const p = getEpgForChannel(id).then(
    (list) => {
      const value = findNowNext(list, t);
      if (nnCache.size > 400) nnCache.clear();
      nnCache.set(id, { minute, value });
      nnPending.delete(key);
      return value;
    },
    () => {
      nnPending.delete(key);
      return empty;
    },
  );
  nnPending.set(key, p);
  return p;
}

/**
 * Consulta síncrona de ahora/después: devuelve el resultado si ya se sabe (sin guía para ese canal, o en la caché del
 * minuto actual) y null si hay que preguntar a la base de datos con getNowNext. Pensada para filas de lista.
 */
export function peekNowNext(channel: Pick<Channel, 'tvgId'>, at?: number): NowNext | null {
  const id = normalizeTvgId(channel.tvgId);
  if (!id || !meta || !idSet.has(id)) return { now: null, next: null };
  const hit = nnCache.get(id);
  if (hit && hit.minute === minuteOf(typeof at === 'number' ? at : Date.now())) return hit.value;
  return null;
}

/* ───────────────────────── Importación ───────────────────────── */

async function knownIds(): Promise<Set<string>> {
  const set = new Set<string>();
  try {
    const lists = await getPlaylists();
    for (let i = 0; i < lists.length; i++) {
      const chs = await getChannels(lists[i].id);
      for (let j = 0; j < chs.length; j++) {
        const id = normalizeTvgId(chs[j].tvgId);
        if (id) set.add(id);
      }
    }
  } catch (_e) {
    /* sin ids conocidos: se aplica el tope general */
  }
  return set;
}

async function importXml(text: string, source: string, opts: EpgImportOptions): Promise<EpgImportResult> {
  if (busy) throw new Error('Ya hay una importación de guía en curso. Espera a que termine.');
  busy = true;
  const t0 = nowMs();
  try {
    const known = await knownIds();
    const parsed = await parseXmltv(text, { signal: opts.signal, onProgress: opts.onProgress, known });
    if (parsed.programmes.length === 0) {
      throw createImportError(
        'empty',
        'La guía tiene ' + parsed.total + (parsed.total === 1 ? ' programa' : ' programas') + ', pero ninguno cae entre ayer y mañana, así que no se ha guardado nada. Se conserva la guía anterior. Descarga una guía actualizada.',
      );
    }
    if (opts.signal && opts.signal.aborted) throw abortError();
    if (opts.onProgress) opts.onProgress({ phase: 'saving', total: parsed.programmes.length });
    await yieldThread();
    const idList: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < parsed.programmes.length; i++) {
      const id = parsed.programmes[i].channelId;
      if (!seen.has(id)) {
        seen.add(id);
        idList.push(id);
      }
    }
    const now = Date.now();
    const m: StoredMeta = { updatedAt: now, source, channels: parsed.channels, programmes: parsed.programmes.length, ids: idList, windowStart: epgWindow(now).start };
    try {
      await replaceEpg(parsed.programmes, m);
    } catch (e) {
      throw mapStoreError(e);
    }
    setMeta(m);
    notify();
    return { programmes: parsed.programmes.length, channels: parsed.channels, total: parsed.total, truncated: parsed.truncated, matched: matchedCount(), ms: Math.round(nowMs() - t0) };
  } finally {
    busy = false;
  }
}

/** Importa una guía pegada como texto (XML, no comprimido). */
export function importEpgFromText(text: string, opts: EpgImportOptions = {}): Promise<EpgImportResult> {
  return importXml(text, 'Texto pegado', opts);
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

/** Importa un archivo .xml o .xml.gz (se detecta por el contenido, no por la extensión). */
export function importEpgFromFile(file: File, opts: EpgImportOptions = {}): Promise<EpgImportResult> {
  if (file.size === 0) return Promise.reject(createImportError('empty', 'El archivo está vacío.'));
  if (file.size > MAX_IMPORT_BYTES) {
    return Promise.reject(createImportError('limit', 'El archivo es demasiado grande (máximo ' + Math.round(MAX_IMPORT_BYTES / (1024 * 1024)) + ' MB comprimido).'));
  }
  return readFileBytes(file).then((buf) => {
    const bytes = new Uint8Array(buf);
    if (opts.onProgress) opts.onProgress({ phase: isGzip(bytes) ? 'decompressing' : 'reading' });
    const text = isGzip(bytes) ? gunzip(bytes, opts.signal) : Promise.resolve(decodeBytes(bytes));
    return text.then((t) => importXml(t, file.name || 'Archivo', opts));
  });
}

/**
 * Importa desde una URL con el mismo manejo de CORS, timeout y errores que las listas (fetchText). Un .xml.gz se
 * descarga como texto latin1 (byte a byte) y se vuelve a bytes; en la app Android el texto nativo puede corromperlo.
 */
export function importEpgFromUrl(url: string, opts: EpgImportOptions = {}): Promise<EpgImportResult> {
  if (opts.onProgress) opts.onProgress({ phase: 'reading' });
  return fetchText(url, { timeoutMs: opts.timeoutMs || EPG_TIMEOUT_MS, signal: opts.signal }).then((text) => {
    if (text.charCodeAt(0) === 0x1f && text.charCodeAt(1) === 0x8b) {
      if (opts.onProgress) opts.onProgress({ phase: 'decompressing' });
      const bytes = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 255;
      return gunzip(bytes, opts.signal).then((t) => importXml(t, hostOf(url) || 'URL', opts));
    }
    return importXml(text, hostOf(url) || 'URL', opts);
  });
}

/* ───────────────────────── Borrado y limpieza ───────────────────────── */

export function removeEpg(): Promise<void> {
  return clearEpg().then(() => {
    setMeta(null);
    notify();
  });
}

/** Quita lo anterior a la ventana actual (ayer 00:00). Solo actúa si cambió el día desde que se guardó. */
export async function purgeExpired(now?: number): Promise<number> {
  if (busy || !meta || meta.ids.length === 0) return 0;
  const win = epgWindow(typeof now === 'number' ? now : Date.now());
  if (meta.windowStart >= win.start) return 0;
  busy = true;
  try {
    const ids = meta.ids.slice();
    const kept: EpgProgramme[] = [];
    const keptIds: string[] = [];
    let removed = 0;
    for (let i = 0; i < ids.length; i += 100) {
      const lists = await Promise.all(ids.slice(i, i + 100).map((id) => getEpgForChannel(id)));
      for (let j = 0; j < lists.length; j++) {
        let any = false;
        for (let k = 0; k < lists[j].length; k++) {
          const p = lists[j][k];
          if (p.stop > win.start) {
            kept.push(p);
            any = true;
          } else removed++;
        }
        if (any) keptIds.push(ids[i + j]);
      }
      await yieldThread();
    }
    if (kept.length === 0) {
      await clearEpg();
      setMeta(null);
    } else {
      const m: StoredMeta = { updatedAt: (meta as StoredMeta).updatedAt, source: (meta as StoredMeta).source, channels: keptIds.length, programmes: kept.length, ids: keptIds, windowStart: win.start };
      await replaceEpg(kept, m);
      setMeta(m);
    }
    notify();
    return removed;
  } catch (_e) {
    return 0;
  } finally {
    busy = false;
  }
}

/* ───────────────────────── Extensión del reproductor ───────────────────────── */

registerPlayerExtension((api) => {
  const slot = api.nowNextSlot;
  let disposed = false;
  let seq = 0;
  let lastText = '';
  let lastPct = -1;
  let timer = 0;

  function paint(nn: NowNext): void {
    const text = nowNextText(nn);
    const pct = nn.now ? Math.round(progressFraction(nn.now, Date.now()) * 100) : -1;
    if (text === lastText && pct === lastPct && (text === '' || slot.firstChild)) return;
    lastText = text;
    lastPct = pct;
    slot.textContent = '';
    if (!text) return;
    const line = document.createElement('span');
    line.textContent = text;
    line.style.display = 'block';
    line.style.overflow = 'hidden';
    line.style.textOverflow = 'ellipsis';
    slot.appendChild(line);
    if (pct >= 0) {
      const bar = document.createElement('span');
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', '100');
      bar.setAttribute('aria-valuenow', String(pct));
      bar.setAttribute('aria-label', 'Progreso del programa actual');
      bar.style.display = 'block';
      bar.style.height = '3px';
      bar.style.maxWidth = '280px';
      bar.style.marginTop = '4px';
      bar.style.borderRadius = '2px';
      bar.style.background = 'rgba(255,255,255,0.2)';
      const fill = document.createElement('span');
      fill.style.display = 'block';
      fill.style.height = '100%';
      fill.style.width = pct + '%';
      fill.style.borderRadius = '2px';
      fill.style.background = '#C8A15A';
      bar.appendChild(fill);
      slot.appendChild(bar);
    }
  }

  function render(): void {
    if (disposed) return;
    const mine = ++seq;
    const ch = api.getChannel();
    getNowNext(ch).then((nn) => {
      if (disposed || mine !== seq) return;
      paint(nn);
    });
  }

  const offChannel = api.onChannel(() => {
    lastText = '';
    lastPct = -1;
    slot.textContent = '';
    render();
  });
  const offEpg = subscribeEpg(render);
  timer = window.setInterval(render, 30000);
  void loadEpg().then(render);
  render();
  return () => {
    disposed = true;
    seq++;
    window.clearInterval(timer);
    offChannel();
    offEpg();
    slot.textContent = '';
  };
});

/* ───────────────────────── Arranque ───────────────────────── */

subscribeState((ev) => {
  if (ev === 'active' || ev === 'lists') notify();
});

void loadEpg().then(() => {
  // Limpieza de programas caducados al arrancar, sin competir con el primer pintado.
  setTimeout(() => {
    void purgeExpired();
  }, 3000);
});
