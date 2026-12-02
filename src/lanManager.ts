/**
 * U7 · Gestión de listas desde el móvil (misma wifi). SOLO en el APK de Android / Fire TV.
 *
 * Puente con el plugin local LanManager (android/…/LanManagerPlugin.java). El servidor vive en Java; aquí se
 * enciende y apaga, se muestran URL y PIN (lo hace remoteView.ts) y se atienden las peticiones que el plugin
 * entrega como eventos "request": cada una se valida (lanLogic.ts), se confirma en la tele con un diálogo de un
 * toque y se aplica con las funciones de siempre (importFromUrl, importFromXtream, renameList, applyOps, deleteListWithUndo).
 *
 * El servidor nunca arranca solo: solo startLan(), que llama la página "Gestión a distancia" al pulsar el botón.
 * Se detiene con stopLan() (botón Detener, salir de la página, ocultar la app) o solo a los 10 minutos.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { importFromUrl, importFromXtream, uniqueName } from './importers';
import { handleLanRequest, parseLanEvent, pinNotice, stopReasonText } from './lanLogic';
import type { LanIO, LanReply } from './lanLogic';
import { applyOps } from './remoteConfig';
import { deleteListWithUndo, getLists, importedList, renameList } from './state';
import { isNativeApp } from './platform';
import { openDialog } from './ui/dialog';
import { toast } from './ui/toast';

interface StartInfo {
  session: number;
  ip: string;
  port: number;
  url: string;
  pin: string;
  ttlMs: number;
}

interface LanPlugin {
  start(): Promise<StartInfo>;
  stop(): Promise<void>;
  respond(options: { id: string; status: number; body: string }): Promise<{ ok: boolean }>;
  addListener(event: 'request' | 'pin' | 'stopped', cb: (data: unknown) => void): Promise<PluginListenerHandle>;
}

export type LanStatus = 'off' | 'starting' | 'on';

export interface LanState {
  status: LanStatus;
  /** http://IP:PUERTO (sin PIN). */
  url: string;
  pin: string;
  /** Instante (Date.now) en que se apaga solo. */
  expiresAt: number;
  /** Mientras Date.now() < lockedUntil hubo demasiados intentos fallidos y el PIN se ha renovado. */
  lockedUntil: number;
  /** Móviles (IP) en los que se confía durante esta sesión. */
  trusted: string[];
  /** Último error al arrancar o motivo por el que se apagó solo; '' si no hay. */
  message: string;
}

const DIALOG_TIMEOUT_MS = 60000;

let plugin: LanPlugin | null = null;
let state: LanState = initial();
let session = 0;
let handles: PluginListenerHandle[] = [];
let watchdog = 0;
let trusted: { [ip: string]: boolean } = {};
/** Peticiones del móvil que se están atendiendo (diálogo abierto o cambio en curso). */
let inflight = 0;
/** Se incrementa en cada arranque: una parada diferida no debe apagar un servidor nuevo. */
let generation = 0;
const listeners: Array<(s: LanState) => void> = [];

function initial(): LanState {
  return { status: 'off', url: '', pin: '', expiresAt: 0, lockedUntil: 0, trusted: [], message: '' };
}

function getPlugin(): LanPlugin {
  if (!plugin) plugin = registerPlugin<LanPlugin>('LanManager');
  return plugin;
}

/** true solo en el APK: en web/PWA el navegador no puede abrir un servidor. */
export function lanSupported(): boolean {
  return isNativeApp() && Capacitor.isPluginAvailable('LanManager');
}

export function getLanState(): LanState {
  return state;
}

export function subscribeLan(fn: (s: LanState) => void): () => void {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}

function set(patch: Partial<LanState>): void {
  state = { ...state, ...patch, trusted: Object.keys(trusted) };
  const copy = listeners.slice();
  for (let i = 0; i < copy.length; i++) {
    try {
      copy[i](state);
    } catch (_e) {
      /* un suscriptor roto no debe afectar a los demás */
    }
  }
}

function detach(): void {
  const hs = handles;
  handles = [];
  for (let i = 0; i < hs.length; i++) {
    try {
      const r = hs[i].remove() as unknown;
      if (r && typeof (r as Promise<void>).then === 'function') (r as Promise<void>).then(undefined, () => undefined);
    } catch (_e) {
      /* ya quitado */
    }
  }
  window.clearTimeout(watchdog);
  watchdog = 0;
}

function goOff(message: string): void {
  detach();
  session = 0;
  trusted = {};
  set({ status: 'off', url: '', pin: '', expiresAt: 0, lockedUntil: 0, message });
}

/* ───────────────────────── Encender y apagar ───────────────────────── */

export function startLan(): Promise<void> {
  if (!lanSupported()) {
    set({ message: 'Esta función solo existe en la app de Android o Fire TV.' });
    return Promise.resolve();
  }
  if (state.status !== 'off') return Promise.resolve();
  generation++;
  trusted = {};
  set({ status: 'starting', message: '' });
  const p = getPlugin();
  const adds: Array<Promise<PluginListenerHandle>> = [
    p.addListener('request', (d) => onRequest(d)),
    p.addListener('pin', (d) => onPin(d)),
    p.addListener('stopped', (d) => onStopped(d)),
  ];
  return Promise.all(adds)
    .then((hs) => {
      handles = hs;
      if (state.status !== 'starting') {
        detach();
        return Promise.reject(new Error(''));
      }
      return p.start();
    })
    .then(
      (info) => {
        if (state.status !== 'starting') {
          // Se pidió parar mientras arrancaba.
          p.stop().then(undefined, () => undefined);
          return;
        }
        session = info.session;
        const expiresAt = Date.now() + info.ttlMs;
        window.clearTimeout(watchdog);
        watchdog = window.setTimeout(() => {
          if (state.status === 'on') goOff(stopReasonText('timeout'));
        }, info.ttlMs + 3000);
        set({ status: 'on', url: info.url, pin: info.pin, expiresAt, lockedUntil: 0, message: '' });
      },
      (e: unknown) => {
        if (state.status !== 'starting') return;
        detach();
        const msg = e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' ? (e as Error).message : '';
        goOff(msg ? msg : 'No se pudo activar la gestión desde el móvil.');
      },
    );
}

/**
 * Apaga la gestión. La interfaz pasa a "apagado" al instante. Con `graceful` (al salir de la página), si el móvil está esperando la respuesta a un cambio que
 * ya se está aplicando (p. ej. borrar la última lista cierra esta página), el servidor se apaga justo después de
 * contestarle, para que no vea un error en un cambio que sí se hizo.
 */
export function stopLan(graceful: boolean = false): void {
  if (state.status === 'off') return;
  goOff('');
  const gen = generation;
  const stopNative = (tries: number): void => {
    if (gen !== generation || !plugin) return;
    if (graceful && inflight > 0 && tries < 240) {
      window.setTimeout(() => stopNative(tries + 1), 500);
      return;
    }
    plugin.stop().then(undefined, () => undefined);
  };
  stopNative(0);
}

export function clearLanTrust(): void {
  trusted = {};
  set({});
}

/* ───────────────────────── Eventos del plugin ───────────────────────── */

function onPin(d: unknown): void {
  const o = d as { session?: unknown; pin?: unknown; lockSeconds?: unknown };
  if (state.status !== 'on' || o.session !== session || typeof o.pin !== 'string' || !/^\d{6}$/.test(o.pin)) return;
  const notice = pinNotice(o.lockSeconds);
  trusted = {};
  set({ pin: o.pin, lockedUntil: notice.lockSeconds > 0 ? Date.now() + notice.lockSeconds * 1000 : 0 });
  toast(notice.message, { kind: 'warn', duration: 8000 });
}

function onStopped(d: unknown): void {
  const o = d as { session?: unknown; reason?: unknown };
  if (o.session !== session || state.status === 'off') return;
  goOff(stopReasonText(typeof o.reason === 'string' ? o.reason : ''));
}

const realIO: LanIO = {
  getLists: () => getLists(),
  addUrl: (url, name) => importFromUrl(url, { name: name || undefined }).then((r) => importedList(r.playlist).then(() => r.playlist)),
  addXtream: (creds, name) => importFromXtream(creds, name || undefined).then((r) => importedList(r.playlist).then(() => r.playlist)),
  rename: (id, name) =>
    renameList(
      id,
      uniqueName(
        name,
        getLists().filter((x) => x.id !== id),
      ),
    ).then(() => undefined),
  updateXtream: (list, c) =>
    applyOps([
      {
        type: 'update',
        origin: 'link',
        id: list.id,
        oldName: list.name,
        source: { t: 'xtream', host: c.host, username: c.username, password: c.password },
        changes: ['credenciales'],
      },
    ]).then((res) => {
      if (res.failed.length > 0) throw new Error(res.failed[0]);
    }),
  remove: (id) => deleteListWithUndo(id),
};

/** Diálogo de un toque: Rechazar / Aceptar / Aceptar y confiar en este móvil. Sin respuesta en 60 s se rechaza. */
function ask(title: string, message: string, ip: string): Promise<boolean> {
  if (trusted[ip] === true) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let timer = 0;
    const handle = openDialog({
      title,
      body: message,
      buttons: [
        { label: 'Rechazar', value: 'no' },
        { label: 'Aceptar', value: 'yes', kind: 'primary' },
        { label: 'Aceptar y confiar en este móvil durante esta sesión', value: 'trust' },
      ],
      onClose: (r) => {
        window.clearTimeout(timer);
        if (r === 'trust') {
          trusted[ip] = true;
          set({});
        }
        resolve(r === 'yes' || r === 'trust');
      },
    });
    timer = window.setTimeout(() => handle.close('no'), DIALOG_TIMEOUT_MS);
  });
}

function send(id: string, r: LanReply): void {
  if (!plugin) return;
  plugin.respond({ id, status: r.status, body: r.body }).then(undefined, () => undefined);
}

function onRequest(raw: unknown): void {
  const parsed = parseLanEvent(raw);
  if (!parsed.ok) {
    if (parsed.id) send(parsed.id, { status: 400, body: JSON.stringify({ ok: false, error: parsed.error }) });
    return;
  }
  const ev = parsed.event;
  if (state.status !== 'on') {
    send(ev.id, { status: 503, body: JSON.stringify({ ok: false, error: 'La gestión desde el móvil está detenida.' }) });
    return;
  }
  inflight++;
  handleLanRequest(ev, realIO, ask).then(
    (r) => {
      inflight--;
      send(ev.id, r);
    },
    () => {
      inflight--;
    },
  );
}

/* Si la app se oculta o la página se descarga, el servidor se apaga (el plugin también lo hace por su lado). */
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => stopLan());
}
