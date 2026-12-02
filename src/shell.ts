/**
 * U13 · APK con la web publicada: modo de arranque, aviso de respaldo e identificador de aparato estable.
 *
 * Con `TINTA_WEB_URL` el APK abre la web publicada (https) y, si no responde, la copia instalada (ver MainActivity.java).
 * Son dos orígenes distintos (https://tu-dominio y http://localhost), cada uno con su localStorage/IndexedDB: las listas NO se
 * comparten. Lo único que se comparte es el identificador de aparato, por el plugin nativo TintaShell (SharedPreferences),
 * para que el código que el usuario anotó en su Gist sea siempre el mismo.
 *
 * Aquí hay lógica pura (probada en tests/shell.test.ts) y el puente con el plugin, que solo se toca en el APK.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { DeviceRecord, DeviceStore } from './device';
import { isNativeApp } from './platform';
import { toast } from './ui/toast';

export type ShellMode = 'bundled' | 'remote' | 'fallback';

export interface ShellInfo {
  mode: ShellMode;
  /** Host de la web publicada ('' si no hay). */
  host: string;
}

export const FALLBACK_NOTICE = 'Sin conexión con la web de Tinta TV: usando la versión instalada';

/** Respuesta del plugin → ShellInfo válida, o null. */
export function sanitizeShellInfo(raw: unknown): ShellInfo | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as { [k: string]: unknown };
  const mode = r.mode;
  if (mode !== 'bundled' && mode !== 'remote' && mode !== 'fallback') return null;
  const host = typeof r.host === 'string' && r.host.length <= 253 ? r.host : '';
  return { mode, host };
}

/** Aviso a mostrar al abrir la app: solo en respaldo (web configurada pero sin respuesta). */
export function shellNotice(info: ShellInfo | null): string | null {
  return info !== null && info.mode === 'fallback' ? FALLBACK_NOTICE : null;
}

/** true si el userAgent es el de un Android WebView (token "; wv)" o "Version/x Chrome|Mobile" sin Silk), no el de Chrome ni Silk. */
export function isAndroidWebView(ua: string): boolean {
  if (typeof ua !== 'string' || ua.indexOf('Android') < 0) return false;
  if (/;\s*wv\)/.test(ua)) return true;
  return /\bVersion\/\d+(?:\.\d+)*\s+(?:Chrome|Mobile)/.test(ua) && ua.indexOf('Silk') < 0;
}

/**
 * true si la página es la web publicada dentro del APK: hay puente nativo y la ubicación es https con un host que no es
 * localhost. Sirve para tomar `location` como dirección pública de la app (QR de traspaso).
 */
export function isRemoteShellLocation(native: boolean, protocol: string, hostname: string): boolean {
  if (!native || protocol !== 'https:') return false;
  const h = (hostname || '').toLowerCase();
  return h !== '' && h !== 'localhost' && !/\.localhost$/.test(h);
}

/** Texto JSON del plugin → registro de aparato sin validar (la validación la hace device.ts), o null. */
export function parseNativeDevice(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null) return null;
  const v = (raw as { value?: unknown }).value;
  if (typeof v !== 'string' || v === '' || v.length > 1024) return null;
  try {
    return JSON.parse(v);
  } catch (_e) {
    return null;
  }
}

/* ───────────────────────── Puente con el plugin nativo ───────────────────────── */

interface ShellPlugin {
  getInfo(): Promise<unknown>;
  getDevice(): Promise<unknown>;
  setDevice(options: { value: string }): Promise<void>;
  retryRemote(): Promise<void>;
}

let plugin: ShellPlugin | null = null;

function getPlugin(): ShellPlugin | null {
  if (!isNativeApp()) return null;
  try {
    if (!Capacitor.isPluginAvailable('TintaShell')) return null;
    if (!plugin) plugin = registerPlugin<ShellPlugin>('TintaShell');
    return plugin;
  } catch (_e) {
    return null;
  }
}

const NATIVE_TIMEOUT_MS = 1500;

/** Promesa que se resuelve con `fallback` si `p` tarda más de `ms` o falla (el arranque nunca debe esperar al puente). */
function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = window.setTimeout(() => resolve(fallback), ms);
    p.then(
      (v) => {
        window.clearTimeout(timer);
        resolve(v);
      },
      () => {
        window.clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/** Copia del registro de aparato en el almacenamiento nativo (compartida por la web publicada y la copia instalada). */
export const nativeDeviceStore: DeviceStore = {
  read(): Promise<unknown> {
    const p = getPlugin();
    if (!p) return Promise.resolve(null);
    return withTimeout(p.getDevice().then(parseNativeDevice), NATIVE_TIMEOUT_MS, null);
  },
  write(rec: DeviceRecord): Promise<void> {
    const p = getPlugin();
    if (!p) return Promise.resolve();
    return withTimeout(p.setDevice({ value: JSON.stringify(rec) }).then(() => undefined), NATIVE_TIMEOUT_MS, undefined);
  },
};

/** true si hay plugin nativo con el que guardar el identificador. */
export function nativeDeviceAvailable(): boolean {
  return getPlugin() !== null;
}

export function getShellInfo(): Promise<ShellInfo | null> {
  const p = getPlugin();
  if (!p) return Promise.resolve(null);
  return withTimeout(p.getInfo().then(sanitizeShellInfo), NATIVE_TIMEOUT_MS, null);
}

let started = false;

/** Llamar una vez al arrancar: en modo respaldo muestra el aviso (con «Reintentar») y no hace nada más. */
export function startShell(): void {
  if (started) return;
  started = true;
  const p = getPlugin();
  if (!p) return;
  getShellInfo().then((info) => {
    const msg = shellNotice(info);
    if (!msg) return;
    toast(msg, {
      kind: 'warn',
      duration: 12000,
      action: {
        label: 'Reintentar',
        onClick: () => {
          p.retryRemote().then(undefined, () => undefined);
        },
      },
    });
  });
}
