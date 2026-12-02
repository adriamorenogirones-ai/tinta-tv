/**
 * Descarga de texto con HTTP nativo en la app Capacitor (Android). Evita CORS y el bloqueo de
 * contenido mixto. Solo se usa con la plataforma nativa y SIN activar el parche global de fetch.
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { createImportError } from './types';

export interface NativeTextResponse {
  status: number;
  text: string;
  /** URL final tras redirecciones, si el plugin la informa. */
  url: string;
  /**
   * Solo con `wantData`: el cuerpo tal como lo entrega el plugin cuando ya es un objeto/lista (CapacitorHttp
   * parsea en Java toda respuesta con Content-Type JSON, sea cual sea responseType). Evita volver a serializarlo.
   */
  data?: unknown;
}

export interface NativeGetOptions {
  /** Tiempo máximo de conexión (ms). Por defecto, el mismo que el total. */
  connectTimeoutMs?: number;
  /** Tiempo máximo sin recibir datos (ms): en HttpURLConnection es por lectura, no total. Por defecto, el total. */
  readTimeoutMs?: number;
  /** Devolver `data` tal cual si es un objeto, sin convertirlo a texto. */
  wantData?: boolean;
}

/** true solo dentro del APK (WebView de Capacitor). */
export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch (e) {
    return false;
  }
}

function stringify(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data === null || data === undefined) return '';
  try {
    return JSON.stringify(data);
  } catch (e) {
    return '';
  }
}

/** GET de texto con CapacitorHttp. Errores de red → ImportError (nunca incluyen la URL). */
export function nativeGetText(url: string, timeoutMs: number, opts: NativeGetOptions = {}): Promise<NativeTextResponse> {
  let call: Promise<{ status: number; data: unknown; url?: string }>;
  try {
    call = CapacitorHttp.get({
      url,
      responseType: 'text',
      connectTimeout: opts.connectTimeoutMs || timeoutMs,
      readTimeout: opts.readTimeoutMs || timeoutMs,
      headers: { Accept: '*/*' },
    }) as Promise<{ status: number; data: unknown; url?: string }>;
  } catch (e) {
    call = Promise.reject(e);
  }
  return call.then(
    (r) => {
      const url2 = typeof r.url === 'string' ? r.url : url;
      if (opts.wantData && r.data !== null && typeof r.data === 'object') return { status: r.status, text: '', url: url2, data: r.data };
      return { status: r.status, text: stringify(r.data), url: url2 };
    },
    (err: unknown) => {
      const msg = err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string' ? (err as { message: string }).message : '';
      if (/time.?out|timed out/i.test(msg)) {
        throw createImportError('timeout', 'El servidor tarda demasiado en responder.');
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw createImportError('offline', 'Sin conexión a internet.');
      }
      throw createImportError('http', 'No se pudo conectar con el servidor. Revisa la dirección y tu conexión.');
    },
  );
}
