/**
 * U7 · Lógica pura de la gestión de listas desde el móvil (sin DOM ni Capacitor, probada en tests/lanLogic.test.ts).
 *
 * El plugin nativo (LanServer.java) ya filtra lo que llega del móvil, pero aquí se valida TODO otra vez: la parte web es
 * quien cambia datos y no confía en nadie. Cada petición pasa por parseLanEvent → handleLanRequest, que pide
 * confirmación (si no es de solo lectura) y aplica el cambio con las funciones existentes inyectadas en `LanIO`.
 *
 * Contraseñas: nunca salen en una respuesta, un mensaje, un diálogo ni un registro.
 */
import { hostOfUrl as realHostOfUrl, isHttpUrl } from './qrPayload';
import { redactUrlsInText } from './security';
import type { Playlist, XtreamCreds } from './types';

export const LAN_MAX_NAME = 60;
export const LAN_MAX_URL = 2000;
export const LAN_MAX_HOST = 200;
export const LAN_MAX_CRED = 100;
export const LAN_MAX_ID = 80;

export type LanSource = { t: 'url'; url: string } | { t: 'xtream'; creds: XtreamCreds };

export type LanRequest =
  | { action: 'list' }
  | { action: 'add'; source: LanSource; name: string }
  | { action: 'rename'; id: string; name: string }
  | { action: 'credentials'; id: string; creds: XtreamCreds }
  | { action: 'delete'; id: string };

export interface LanEvent {
  id: string;
  ip: string;
  req: LanRequest;
}

export type LanParse = { ok: true; event: LanEvent } | { ok: false; id: string; error: string };

/** Fila que se envía al móvil: nada de URL de origen ni credenciales. */
export interface LanListRow {
  id: string;
  name: string;
  kind: string;
  channels: number;
}

export interface LanReply {
  status: number;
  body: string;
}

const CONTROL_CLASS = '\\u0000-\\u001f\\u007f-\\u009f\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069';
const CONTROL_RE = new RegExp('[' + CONTROL_CLASS + ']', 'g');
const HAS_CONTROL_RE = new RegExp('[' + CONTROL_CLASS + ']');
const ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const REQ_ID_RE = /^[0-9a-f]{8,64}$/;
const HOST_RE = /^(?:https?:\/\/)?(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)(?::\d{1,5})?\/?$/;
const IP_RE = /^[0-9a-fA-F:.]{3,45}$/;

/** Quita controles y marcas bidireccionales, colapsa espacios y recorta. */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const t = value.replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max).trim() : t;
}

/** IP para mostrar: solo caracteres de una dirección IP; si no, "desconocido". */
export function cleanIp(ip: unknown): string {
  return typeof ip === 'string' && IP_RE.test(ip) ? ip : 'desconocido';
}

function creds(o: { [k: string]: unknown }): XtreamCreds | null {
  const host = typeof o.host === 'string' ? o.host.trim() : '';
  const username = typeof o.username === 'string' ? o.username.trim() : '';
  const password = typeof o.password === 'string' ? o.password.trim() : '';
  if (!host || host.length > LAN_MAX_HOST || !HOST_RE.test(host)) return null;
  if (!username || username.length > LAN_MAX_CRED || !password || password.length > LAN_MAX_CRED) return null;
  if (HAS_CONTROL_RE.test(username) || HAS_CONTROL_RE.test(password) || HAS_CONTROL_RE.test(host)) return null;
  return { host, username, password };
}

function isObj(v: unknown): v is { [k: string]: unknown } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Valida el evento "request" del plugin: { id, action, ip, payload }. Nunca lanza.
 * Si el id es válido pero la petición no, devuelve ok:false con ese id para poder contestar al móvil.
 */
export function parseLanEvent(raw: unknown): LanParse {
  if (!isObj(raw) || typeof raw.id !== 'string' || !REQ_ID_RE.test(raw.id)) return { ok: false, id: '', error: 'Petición no válida.' };
  const id = raw.id;
  const bad = (error: string): LanParse => ({ ok: false, id, error });
  const ip = cleanIp(raw.ip);
  const p = isObj(raw.payload) ? raw.payload : {};
  switch (raw.action) {
    case 'list':
      return { ok: true, event: { id, ip, req: { action: 'list' } } };
    case 'add': {
      const name = cleanText(p.name, LAN_MAX_NAME);
      if (p.type === 'url') {
        const url = typeof p.url === 'string' ? p.url.trim() : '';
        if (!url || url.length > LAN_MAX_URL || !isHttpUrl(url, LAN_MAX_URL)) return bad('La dirección debe empezar por http:// o https://, sin espacios, sin «\\» y sin usuario:contraseña@ delante del servidor.');
        return { ok: true, event: { id, ip, req: { action: 'add', name, source: { t: 'url', url } } } };
      }
      if (p.type === 'xtream') {
        const c = creds(p);
        if (!c) return bad('Revisa el servidor (servidor.com:8080), el usuario y la contraseña.');
        return { ok: true, event: { id, ip, req: { action: 'add', name, source: { t: 'xtream', creds: c } } } };
      }
      return bad('Tipo de lista no válido.');
    }
    case 'rename': {
      const lid = typeof p.id === 'string' ? p.id : '';
      const name = cleanText(p.name, LAN_MAX_NAME);
      if (!ID_RE.test(lid) || !name) return bad('Escribe un nombre para la lista.');
      return { ok: true, event: { id, ip, req: { action: 'rename', id: lid, name } } };
    }
    case 'credentials': {
      const lid = typeof p.id === 'string' ? p.id : '';
      const c = creds(p);
      if (!ID_RE.test(lid)) return bad('Lista no válida.');
      if (!c) return bad('Revisa el servidor (servidor.com:8080), el usuario y la contraseña.');
      return { ok: true, event: { id, ip, req: { action: 'credentials', id: lid, creds: c } } };
    }
    case 'delete': {
      const lid = typeof p.id === 'string' ? p.id : '';
      if (!ID_RE.test(lid)) return bad('Lista no válida.');
      return { ok: true, event: { id, ip, req: { action: 'delete', id: lid } } };
    }
    default:
      return bad('Acción no admitida.');
  }
}

/** Host de una URL http(s) para mostrarlo ("servidor.com:8080"); '' si no se reconoce. */
export function hostOfUrl(url: string): string {
  const host = realHostOfUrl(url);
  return host ? cleanText(host, 80) : '';
}

export function listRows(lists: Playlist[]): LanListRow[] {
  const rows: LanListRow[] = [];
  for (let i = 0; i < lists.length; i++) {
    const p = lists[i];
    rows.push({ id: p.id, name: cleanText(p.name, LAN_MAX_NAME) || 'Lista', kind: p.kind, channels: Math.max(0, p.channelCount | 0) });
  }
  return rows;
}

function findList(lists: Playlist[], id: string): Playlist | null {
  for (let i = 0; i < lists.length; i++) if (lists[i].id === id) return lists[i];
  return null;
}

/** Texto del diálogo de confirmación (sin contraseñas). null si la petición no cambia nada. */
export function describeLanRequest(req: LanRequest, ip: string, lists: Playlist[]): string | null {
  const who = 'El móvil ' + cleanIp(ip) + ' quiere ';
  switch (req.action) {
    case 'list':
      return null;
    case 'add': {
      if (req.source.t === 'url') {
        const host = hostOfUrl(req.source.url);
        return who + 'añadir ' + (req.name ? 'la lista «' + req.name + '»' : 'una lista') + (host ? ' desde ' + host : '') + '. ¿Aceptar?';
      }
      return who + 'añadir ' + (req.name ? 'la lista «' + req.name + '»' : 'una lista') + ' del servidor ' + cleanText(req.source.creds.host, 80) + ' (usuario ' + cleanText(req.source.creds.username, 40) + '). ¿Aceptar?';
    }
    case 'rename': {
      const cur = findList(lists, req.id);
      return who + 'renombrar ' + (cur ? '«' + cleanText(cur.name, LAN_MAX_NAME) + '»' : 'una lista') + ' como «' + req.name + '». ¿Aceptar?';
    }
    case 'credentials': {
      const cur = findList(lists, req.id);
      return who + 'cambiar el servidor, el usuario y la contraseña de ' + (cur ? '«' + cleanText(cur.name, LAN_MAX_NAME) + '»' : 'una lista') + ' (nuevo servidor ' + cleanText(req.creds.host, 80) + ', usuario ' + cleanText(req.creds.username, 40) + '). ¿Aceptar?';
    }
    case 'delete': {
      const cur = findList(lists, req.id);
      return who + 'borrar ' + (cur ? 'la lista «' + cleanText(cur.name, LAN_MAX_NAME) + '»' : 'una lista') + '. Se podrá deshacer unos segundos. ¿Aceptar?';
    }
  }
}

/** Título corto del diálogo. */
export function lanDialogTitle(req: LanRequest): string {
  switch (req.action) {
    case 'add':
      return 'Añadir lista desde el móvil';
    case 'rename':
      return 'Renombrar lista desde el móvil';
    case 'credentials':
      return 'Cambiar credenciales desde el móvil';
    case 'delete':
      return 'Borrar lista desde el móvil';
    default:
      return 'Petición del móvil';
  }
}

/* ───────────────────────── Aplicación ───────────────────────── */

/** Operaciones reales, inyectadas (lanManager.ts las enlaza con importers/state/remoteConfig). */
export interface LanIO {
  getLists(): Playlist[];
  addUrl(url: string, name: string): Promise<Playlist>;
  addXtream(creds: XtreamCreds, name: string): Promise<Playlist>;
  rename(id: string, name: string): Promise<void>;
  updateXtream(list: Playlist, creds: XtreamCreds): Promise<void>;
  remove(id: string): Promise<void>;
}

/** Pregunta en la tele. Devuelve true si el usuario acepta. `ip` permite recordar "confiar en este móvil". */
export type LanAsk = (title: string, message: string, ip: string) => Promise<boolean>;

function reply(status: number, obj: { [k: string]: unknown }): LanReply {
  return { status, body: JSON.stringify(obj) };
}

/** Mensaje de error apto para el móvil: sin URLs con credenciales, sin saltos ni textos larguísimos. */
export function friendlyError(e: unknown): string {
  const kind = e && typeof e === 'object' ? (e as { kind?: unknown }).kind : undefined;
  if (kind === 'not-m3u') return 'El contenido de esa dirección no parece una lista M3U.';
  const m = e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' ? (e as Error).message : '';
  const t = cleanText(redactUrlsInText(m), 200);
  return t || 'No se ha podido completar la operación.';
}

function snapshot(io: LanIO, extra: { [k: string]: unknown }): LanReply {
  return reply(200, { ok: true, ...extra, lists: listRows(io.getLists()), max: 10 });
}

/**
 * Atiende una petición ya validada. Contesta SIEMPRE (nunca rechaza la promesa): el móvil está esperando.
 * Solo-lectura ("list") no pide confirmación; todo lo demás sí, a través de `ask`.
 */
export function handleLanRequest(ev: LanEvent, io: LanIO, ask: LanAsk): Promise<LanReply> {
  const req = ev.req;
  try {
    if (req.action === 'list') return Promise.resolve(snapshot(io, {}));
    const lists = io.getLists();
    if (req.action !== 'add') {
      const cur = findList(lists, req.id);
      if (!cur) return Promise.resolve(reply(404, { ok: false, error: 'Esa lista ya no existe.' }));
      if (req.action === 'credentials' && cur.kind !== 'xtream') return Promise.resolve(reply(400, { ok: false, error: 'Solo se pueden cambiar las credenciales de las listas Xtream.' }));
    }
    const text = describeLanRequest(req, ev.ip, lists) as string;
    return ask(lanDialogTitle(req), text, ev.ip).then(
      (yes) => {
        if (!yes) return reply(403, { ok: false, error: 'Se ha rechazado en la tele.' });
        return apply(req, io).then(
          (message) => snapshot(io, { message }),
          (e: unknown) => reply(422, { ok: false, error: friendlyError(e) }),
        );
      },
      () => reply(500, { ok: false, error: 'No se ha podido preguntar en la tele.' }),
    );
  } catch (e) {
    return Promise.resolve(reply(500, { ok: false, error: friendlyError(e) }));
  }
}

function apply(req: LanRequest, io: LanIO): Promise<string> {
  switch (req.action) {
    case 'add': {
      const p = req.source.t === 'url' ? io.addUrl(req.source.url, req.name) : io.addXtream(req.source.creds, req.name);
      return p.then((pl) => 'Lista «' + cleanText(pl.name, LAN_MAX_NAME) + '» añadida (' + Math.max(0, pl.channelCount | 0) + ' canales).');
    }
    case 'rename':
      return io.rename(req.id, req.name).then(() => 'Lista renombrada.');
    case 'credentials': {
      const cur = findList(io.getLists(), req.id);
      if (!cur) return Promise.reject(new Error('Esa lista ya no existe.'));
      return io.updateXtream(cur, req.creds).then(() => 'Credenciales actualizadas.');
    }
    case 'delete':
      return io.remove(req.id).then(() => 'Lista borrada.');
    default:
      return Promise.reject(new Error('Acción no admitida.'));
  }
}

/* ───────────────────────── Presentación ───────────────────────── */

/** "12345678" → "123 456" (el PIN se muestra en grande). */
export function formatPin(pin: string): string {
  return /^\d{6}$/.test(pin) ? pin.slice(0, 3) + ' ' + pin.slice(3) : pin;
}

/** Segundos restantes → "9:41". */
export function formatRemaining(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m + ':' + (r < 10 ? '0' : '') + r;
}

/** Texto en castellano para el motivo de parada que informa el plugin. */
export function stopReasonText(reason: string): string {
  switch (reason) {
    case 'timeout':
      return 'Se ha apagado solo tras 10 minutos.';
    case 'background':
      return 'Se ha apagado porque la app pasó a segundo plano.';
    case 'error':
      return 'Se ha apagado por un error de red.';
    default:
      return 'Se ha apagado.';
  }
}

/**
 * Qué mostrar cuando el servidor nativo avisa de un PIN nuevo. `lockSeconds` 0 = lo ha rotado el tope global de
 * fallos (30 en 10 minutos desde cualquier equipo): nadie queda bloqueado, hay que usar el PIN nuevo. Un valor
 * entre 1 y 600 = bloqueo de esos segundos. Cualquier otra cosa se trata como 60.
 */
export function pinNotice(lockSeconds: unknown): { lockSeconds: number; message: string } {
  if (lockSeconds === 0) {
    return {
      lockSeconds: 0,
      message: 'Muchos PIN fallidos desde la red: hay un PIN nuevo en pantalla y se han cerrado las sesiones. Entra de nuevo con el PIN nuevo.',
    };
  }
  const secs = typeof lockSeconds === 'number' && lockSeconds > 0 && lockSeconds <= 600 ? lockSeconds : 60;
  return { lockSeconds: secs, message: 'Demasiados intentos fallidos: hay un PIN nuevo y el móvil debe esperar ' + secs + ' segundos.' };
}
