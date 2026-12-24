/**
 * Lógica pura del reproductor (sin DOM ni hls.js): reintentos con presupuesto de tiempo,
 * elección de motor, URLs candidatas (Xtream) y mensajes de error en español.
 */
import type { PlayerEngine } from './types';

/** Espera antes de cada reintento (índice = nº de fallos previos - 1). */
export const BACKOFF_MS: number[] = [1000, 3000, 8000, 8000, 8000];
/** Un intento con menos tiempo que esto no merece la pena: se recorta el reintento (un error de red tarda ~0,1-1 s). */
export const MIN_ATTEMPT_MS = 300;
/** Margen sumado al timeout para el presupuesto total (1 s + 3 s de backoff iniciales). */
export const BUDGET_MARGIN_MS = 4000;
/** Reproducción estable necesaria para reiniciar el contador de intentos. */
export const STABLE_MS = 10000;

export interface RetrySettings {
  /** 1-5 */
  retries: number;
  /** 5-30 */
  timeoutSec: number;
}

function clampInt(v: number, min: number, max: number): number {
  if (typeof v !== 'number' || !isFinite(v)) return min;
  const n = Math.round(v);
  return n < min ? min : n > max ? max : n;
}

export function backoffFor(failedAttempt: number): number {
  const i = clampInt(failedAttempt, 0, BACKOFF_MS.length - 1);
  return BACKOFF_MS[i];
}

/**
 * Presupuesto total (ms) desde la primera carga hasta mostrar el error:
 *   max(timeout + 4 s,  suma de backoffs de los reintentos + 0,3 s)
 * Con los valores por defecto (3 reintentos, 10 s) = max(14 000, 12 300) = 14 000 ms.
 * Un fallo casi instantáneo gasta 1+3+8 = 12 s y el último intento aún dispone de 1,7-2 s
 * (un error de red real tarda 0,1-0,5 s, por eso el mínimo útil de un intento es 0,3 s).
 * Si el usuario sube timeout o reintentos, el presupuesto crece con la misma fórmula.
 */
export function totalBudgetMs(s: RetrySettings): number {
  const retries = clampInt(s.retries, 1, 5);
  const timeoutMs = clampInt(s.timeoutSec, 5, 30) * 1000;
  let backoffSum = 0;
  for (let i = 0; i < retries; i++) backoffSum += BACKOFF_MS[i];
  return Math.max(timeoutMs + BUDGET_MARGIN_MS, backoffSum + MIN_ATTEMPT_MS);
}

/** Tiempo máximo del primer intento (nunca más que el presupuesto). */
export function firstAttemptTimeoutMs(s: RetrySettings): number {
  return Math.min(clampInt(s.timeoutSec, 5, 30) * 1000, totalBudgetMs(s));
}

export type NextStep =
  | { action: 'retry'; delayMs: number; timeoutMs: number }
  | { action: 'fail' };

/**
 * Decide qué hacer tras fallar un intento.
 * `attempt` = índice del intento que acaba de fallar (0 = carga inicial),
 * `elapsed` = ms desde la primera carga. El timeout del reintento se recorta
 * para que, si se cuelga, el error salga igualmente dentro del presupuesto.
 */
export function nextStep(p: { attempt: number; elapsed: number; settings: RetrySettings }): NextStep {
  const retries = clampInt(p.settings.retries, 1, 5);
  if (p.attempt >= retries) return { action: 'fail' };
  const delayMs = backoffFor(p.attempt);
  const remaining = totalBudgetMs(p.settings) - (Math.max(0, p.elapsed) + delayMs);
  if (remaining < MIN_ATTEMPT_MS) return { action: 'fail' };
  const timeoutMs = Math.min(clampInt(p.settings.timeoutSec, 5, 30) * 1000, remaining);
  return { action: 'retry', delayMs, timeoutMs };
}

/**
 * Timeout del intento con hls.js tras fallar el nativo (sin gastar reintento, dentro del presupuesto).
 * null = ya no queda tiempo suficiente.
 */
export function fallbackTimeoutMs(p: { elapsed: number; settings: RetrySettings }): number | null {
  const remaining = totalBudgetMs(p.settings) - Math.max(0, p.elapsed);
  if (remaining < MIN_ATTEMPT_MS) return null;
  return Math.min(clampInt(p.settings.timeoutSec, 5, 30) * 1000, remaining);
}

/**
 * Con nativo Y alternativa hls.js, el intento nativo no usa todo el timeout para que hls.js
 * disponga de al menos la mitad del presupuesto: min(timeout, max(5 s, timeout/2), presupuesto/2).
 * Defecto 10 s -> 5 s (a hls.js le quedan 9 s de 14); timeout 30 s -> 15 s (19 s de 34).
 * Sin alternativa (p. ej. iPhone sin MSE) se usa `timeoutMs` completo: no llames a esta función.
 */
export function nativeAttemptTimeoutMs(p: { timeoutMs: number; settings: RetrySettings }): number {
  const t = clampInt(p.settings.timeoutSec, 5, 30) * 1000;
  return Math.min(p.timeoutMs, Math.max(5000, Math.round(t / 2)), Math.floor(totalBudgetMs(p.settings) / 2));
}

/** ¿Se considera colgado un directo que no avanza? */
export function isStalled(p: { now: number; lastProgressAt: number; timeoutMs: number }): boolean {
  return p.now - p.lastProgressAt >= p.timeoutMs;
}

// ---------------------------------------------------------------- URLs

const XTREAM_RE = /^(https?:\/\/[^\/?#\s]+)\/(?:live\/)?([^\/?#\s]+)\/([^\/?#\s]+)\/(\d+)(?:\.(ts|m3u8))?$/i;
const NON_HLS_EXT = ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'mp3', 'aac', 'm4a', 'ogg', 'oga', 'ogv', 'opus', 'wav', 'flac', 'ts'];

function pathExtension(url: string): string {
  const path = url.split('#')[0].split('?')[0];
  const last = path.slice(path.lastIndexOf('/') + 1);
  const dot = last.lastIndexOf('.');
  return dot > 0 ? last.slice(dot + 1).toLowerCase() : '';
}

/**
 * URLs a probar, en orden. Forma Xtream (`host/[live/]user/pass/id[.ts]`): solo la variante
 * `/live/user/pass/id.m3u8` (el .ts no es reproducible en un <video>). Cualquier otra: tal cual.
 */
export function candidateUrls(url: string): string[] {
  const u = (url || '').trim();
  if (!u) return [];
  const m = XTREAM_RE.exec(u);
  if (m && (m[5] === undefined || m[5].toLowerCase() === 'ts' || m[5].toLowerCase() === 'm3u8')) {
    if (m[5] !== undefined && m[5].toLowerCase() === 'm3u8' && !/\/live\//i.test(u)) return [u];
    return [m[1] + '/live/' + m[2] + '/' + m[3] + '/' + m[4] + '.m3u8'];
  }
  return [u];
}

/** HLS salvo extensión claramente no HLS (mp4, mp3, aac...). Sin extensión = HLS. */
export function isHlsUrl(url: string): boolean {
  const ext = pathExtension(url);
  if (ext === '') return true;
  if (ext === 'm3u8' || ext === 'm3u') return true;
  return NON_HLS_EXT.indexOf(ext) < 0;
}

export function isMixedContent(pageProtocol: string, url: string): boolean {
  return pageProtocol === 'https:' && /^http:\/\//i.test(url.trim());
}

/** Motor: HLS nativo SIEMPRE primero; hls.js solo si no hay nativo y hay MSE; no HLS = <video> directo. */
export function chooseEngine(p: { nativeHls: boolean; hlsSupported: boolean; isHlsUrl: boolean }): PlayerEngine {
  if (!p.isHlsUrl) return 'native';
  if (p.nativeHls) return 'native';
  if (p.hlsSupported) return 'hlsjs';
  return 'none';
}

/** Si el nativo falla y hay MSE, probar hls.js una vez sin gastar reintento. */
export function shouldFallbackToHlsjs(p: {
  engine: PlayerEngine;
  isHlsUrl: boolean;
  hlsSupported: boolean;
  triedHlsjs: boolean;
}): boolean {
  return p.engine === 'native' && p.isHlsUrl && p.hlsSupported && !p.triedHlsjs;
}

/**
 * En la app Android (Fire TV, Android TV, móvil) el HLS "nativo" del WebView es el reproductor
 * antiguo de Android: en Fire TV Stick 4K (WebView 118) responde «maybe» a canPlayType pero no
 * reproduce los directos Xtream (MEDIA_ERR_SRC_NOT_SUPPORTED). Allí hls.js va primero y el nativo
 * queda de alternativa. Fuera de la app (Safari, iPhone, navegadores) no cambia nada.
 */
export function preferHlsjsFirst(p: { nativeApp: boolean; ua: string; hlsSupported: boolean }): boolean {
  return p.nativeApp && p.hlsSupported && /Android/i.test(p.ua || '');
}

/** hls.js (elegido primero) no llegó a reproducir: probar una vez el HLS nativo si existe. */
export function shouldFallbackToNative(p: {
  engine: PlayerEngine;
  isHlsUrl: boolean;
  nativeHls: boolean;
  preferHls: boolean;
  triedNative: boolean;
}): boolean {
  return p.engine === 'hlsjs' && p.preferHls && p.isHlsUrl && p.nativeHls && !p.triedNative;
}

/**
 * Fallo de red con la emisión ya en marcha: hls.js reanuda la descarga sin desmontar el vídeo
 * (lo ya guardado sigue reproduciéndose). Como mucho MAX_SOFT_RECOVERIES seguidos; tras 10 s
 * estables el contador vuelve a 0.
 */
export const MAX_SOFT_RECOVERIES = 3;
/** Durante una recuperación suave, si la imagen no avanza en este tiempo se hace el reintento completo. */
export const SOFT_RECOVERY_STALL_MS = 8000;

export function shouldSoftRecover(p: { fatalType: string; playing: boolean; recoveries: number }): boolean {
  return p.fatalType === 'networkError' && p.playing && p.recoveries < MAX_SOFT_RECOVERIES;
}

/**
 * Tras un corte (cambio de wifi, VPN que se reconecta), una descarga puede quedarse colgada a medias en
 * el camino viejo sin dar error: hls.js no pide nada más y la reserva se agota. Si la reserva baja
 * de LOADER_KICK_AHEAD_S y no llega ningún fragmento en LOADER_STALL_MS, se reinicia la descarga
 * (sin tocar lo que se está viendo), como mucho una vez cada LOADER_STALL_MS.
 */
export const LOADER_KICK_AHEAD_S = 25;
export const LOADER_STALL_MS = 15000;

export function shouldKickLoader(p: { aheadSec: number; sinceFragMs: number; sinceKickMs: number }): boolean {
  return p.aheadSec < LOADER_KICK_AHEAD_S && p.sinceFragMs >= LOADER_STALL_MS && p.sinceKickMs >= LOADER_STALL_MS;
}

/** Espera máxima al primer byte de un fragmento o de la lista en directo (ya en reproducción hay reserva). */
export const LIVE_TTFB_MS = 10000;

export function liveLoadTimeouts(timeoutMs: number): { ttfbMs: number; fragLoadMs: number; playlistLoadMs: number } {
  const t = Math.max(1000, timeoutMs || 0);
  return {
    ttfbMs: Math.min(t, LIVE_TTFB_MS),
    fragLoadMs: Math.min(t * 2, 30000),
    playlistLoadMs: Math.min(t, 15000),
  };
}

/** hls.js con worker solo si hay Worker/Blob y el Chromium no es muy antiguo (<70) en WebView. */
export function shouldEnableWorker(ua: string, hasWorker: boolean): boolean {
  if (!hasWorker) return false;
  const m = /Chrome\/(\d+)/.exec(ua || '');
  if (m) return parseInt(m[1], 10) >= 70;
  return !/\bwv\b|Android [1-5]\./.test(ua || '');
}

// ---------------------------------------------------------------- errores

export type FailureKind =
  | 'network'
  | 'http'
  | 'timeout'
  | 'stall'
  | 'format'
  | 'decode'
  | 'mixed'
  | 'unsupported'
  | 'offline';

/** Causas que no se arreglan reintentando. */
export function isRetryable(kind: FailureKind): boolean {
  return kind !== 'mixed' && kind !== 'unsupported';
}

export const AUTOPLAY_MESSAGE = 'El navegador ha bloqueado el inicio automático. Pulsa Reproducir.';

export function failureMessage(kind: FailureKind, httpStatus?: number): string {
  switch (kind) {
    case 'network':
      return 'No se pudo conectar con el servidor del canal. Revisa tu conexión o puede que el canal esté caído.';
    case 'http':
      return 'El servidor respondió con el error ' + (httpStatus ? httpStatus : 'HTTP') + '. El canal puede estar caído o la dirección ser incorrecta.';
    case 'timeout':
      return 'El canal no responde (tiempo de espera agotado).';
    case 'stall':
      return 'La emisión se ha cortado: no llegan datos.';
    case 'format':
      return 'Formato no soportado o stream no disponible en este dispositivo.';
    case 'decode':
      return 'Este dispositivo no puede decodificar el vídeo del canal.';
    case 'mixed':
      return 'Este canal usa http:// y la página está en https://, así que el navegador lo bloquea (contenido mixto). Prueba otro canal https o usa la app instalada (APK).';
    case 'unsupported':
      return 'Este dispositivo no puede reproducir este stream';
    case 'offline':
      return 'Sin conexión a internet. Se reintentará al recuperarla.';
  }
}

/** Código de MediaError del <video> → causa. 4 (SRC_NOT_SUPPORTED) también lo da un 404. */
export function kindFromMediaError(code: number | undefined): FailureKind {
  if (code === 2) return 'network';
  if (code === 3) return 'decode';
  if (code === 4) return 'format';
  return 'network';
}

/** Error de hls.js (type/details como cadenas) → causa. */
export function kindFromHls(type: string, details: string, httpCode?: number): { kind: FailureKind; status?: number } {
  if (httpCode !== undefined && httpCode >= 400) return { kind: 'http', status: httpCode };
  if (/TimeOut$/i.test(details)) return { kind: 'timeout' };
  if (
    details === 'manifestParsingError' ||
    details === 'manifestIncompatibleCodecsError' ||
    details === 'levelEmptyError' ||
    details === 'fragParsingError' ||
    details === 'bufferAddCodecError'
  ) {
    return { kind: 'format' };
  }
  if (type === 'mediaError') return { kind: 'decode' };
  return { kind: 'network' };
}

/**
 * Texto de progreso del estado de carga. Un único formato durante toda la secuencia de reintentos:
 * "Cargando…" en la carga inicial y "Reintentando k de N…" (N = reintentos del ajuste) tanto en la espera como en
 * la carga de cada reintento, incluido el último. Otros estados: cadena vacía.
 */
export function progressText(status: string, attempt: number, maxAttempts: number): string {
  if (status === 'loading' && attempt <= 0) return 'Cargando…';
  if (status === 'loading' || status === 'retrying') return 'Reintentando ' + attempt + ' de ' + maxAttempts + '…';
  return '';
}

/**
 * ¿Se pueden esconder las barras del reproductor? Emitiendo, sí; y también mientras se recupera de un corte si el canal
 * ya había arrancado: si no, con una señal inestable las barras no se irían nunca.
 */
export function canHideBars(status: string, paused: boolean, started: boolean): boolean {
  if (status === 'playing') return !paused;
  return started && (status === 'loading' || status === 'retrying');
}
