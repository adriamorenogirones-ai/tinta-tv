/**
 * U6 · Gestión a distancia de listas, sin servidor propio.
 *
 * Dos vías, las dos dirigidas a UN aparato concreto (ver device.ts):
 *   1. Enlaces/QR dirigidos (payload v2 de qrPayload.ts): add | update | remove de una lista.
 *   2. Configuración remota: el aparato sigue un JSON https del usuario (Gist raw, GitHub raw, Dropbox dl=1…) y aplica
 *      altas, cambios y borrados de forma idempotente.
 *
 * Formato del JSON remoto (versión 1):
 *   {
 *     "canal": 1,
 *     "devices": {
 *       "K7QD-M2XP": { "lists": [ { "ref": "casa", "name": "Casa", "type": "url", "url": "https://…/lista.m3u" },
 *                                 { "ref": "tv2", "name": "Xtream", "type": "xtream", "host": "srv.com:8080",
 *                                   "username": "u", "password": "p", "groupsHidden": ["Adultos"] } ] },
 *       // Cada sección admite además claves informativas que se IGNORAN (p. ej. "label": "Tele del salón", que escribe el
 *       // panel de control para reconocer los aparatos).
 *       "*": { "lists": [ … ] }          // opcional: para todos los aparatos
 *     }
 *   }
 * Se aplican la sección del aparato y la de "*" (si una ref está en las dos, gana la del aparato). Si el archivo no
 * tiene ninguna de las dos secciones no se cambia nada (un id mal escrito nunca borra listas). Una sección con
 * "lists": [] sí borra todas las listas gestionadas a distancia.
 *
 * Reglas de seguridad: solo se tocan las listas con `remoteRef` y `remoteSource:'config'`; las locales y las creadas por
 * enlace dirigido nunca se borran desde el JSON. Validación estricta (tamaño, tipos, http/https, máximo 10 listas por
 * sección, solo propiedades propias). Todo lo descargado es hostil.
 *
 * AVISO: si el JSON lleva credenciales Xtream, quien tenga la URL del archivo ve las contraseñas. Usa un Gist secreto
 * (URL no listada) o un archivo que solo tú conozcas, y no compartas la dirección.
 */
import { MAX_LISTS } from './types';
import type { Playlist, XtreamCreds } from './types';
import { WILDCARD_TARGET, formatDeviceId } from './device';
import { hostOfUrl, hostScope, isHttpUrl, validatePayload } from './qrPayload';
import type { DirectedPayload } from './qrPayload';
import { getGroupPrefs, sanitizeGroupList, withGroupPrefs } from './groups';
import { importFromUrl, importFromXtream, normalizeCloudUrl, parseXtreamUrl, refreshList, uniqueName } from './importers';
import { deletePlaylist, savePlaylist } from './db';
import { getLists, reloadAll } from './state';
import { getSettings, subscribe as subscribeSettings } from './settings';
import { redactUrlsInText } from './security';
import { isNativeApp, nativeGetText } from './nativeHttp';
import { CryptoBoxError, MAX_PASSWORD_LENGTH, decryptText, isEncryptedText } from './cryptoBox';

export const REMOTE_FORMAT_VERSION = 1;
export const MAX_REMOTE_BYTES = 256 * 1024;
export const MAX_REMOTE_LISTS = 10;
export const MAX_GROUPS_HIDDEN = 200;
export const MAX_LOG = 10;
export const REMOTE_FETCH_TIMEOUT_MS = 15000;

/* ───────────────────────── Tipos ───────────────────────── */

export type Source = { t: 'url'; url: string } | { t: 'xtream'; host: string; username: string; password: string };

export interface RemoteList {
  ref: string;
  name: string;
  source: Source;
  groupsHidden?: string[];
}

export type RemoteParse = { ok: true; hasSection: boolean; lists: RemoteList[] } | { ok: false; error: string };

export type Origin = 'config' | 'link';

export interface AddOp {
  type: 'add';
  origin: Origin;
  ref?: string;
  name: string;
  source: Source;
  groupsHidden?: string[];
}
export interface UpdateOp {
  type: 'update';
  origin: Origin;
  id: string;
  oldName: string;
  ref?: string;
  name?: string;
  source?: Source;
  groupsHidden?: string[];
  /** Qué cambia, en castellano ("nombre", "credenciales"…). */
  changes: string[];
}
export interface RemoveOp {
  type: 'remove';
  id: string;
  name: string;
}
export type Op = AddOp | UpdateOp | RemoveOp;

export interface Plan {
  ops: Op[];
  /** Altas que no caben, etc. (no son errores del archivo). */
  skipped: string[];
}

export interface Summary {
  added: number;
  updated: number;
  removed: number;
}

/* ───────────────────────── Utilidades puras ───────────────────────── */

function own(o: unknown, k: string): unknown {
  return typeof o === 'object' && o !== null && Object.prototype.hasOwnProperty.call(o, k) ? (o as { [k: string]: unknown })[k] : undefined;
}

function isPlainObject(v: unknown): v is { [k: string]: unknown } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function normHost(host: string): string {
  return host.trim().toLowerCase().replace(/^http:\/\//, '').replace(/\/+$/, '');
}

/** Clave comparable del origen de una lista (misma URL o mismas credenciales ⇒ misma clave). */
export function sourceKey(src: Source): string {
  if (src.t === 'xtream') return 'x|' + normHost(src.host) + '|' + src.username + '|' + src.password;
  const n = normalizeCloudUrl(src.url);
  const x = parseXtreamUrl(n);
  if (x) return 'x|' + normHost(x.host) + '|' + x.username + '|' + x.password;
  return 'u|' + n;
}

export function sourceKeyOfList(p: Playlist): string | null {
  if (p.kind === 'xtream' && p.xtream) return 'x|' + normHost(p.xtream.host) + '|' + p.xtream.username + '|' + p.xtream.password;
  if (p.kind === 'url' && p.sourceUrl) return 'u|' + p.sourceUrl;
  return null;
}

/** Campos de Playlist que corresponden a un origen. */
export function sourceFields(src: Source): { kind: 'url' | 'xtream'; sourceUrl?: string; xtream?: XtreamCreds } {
  if (src.t === 'xtream') return { kind: 'xtream', xtream: { host: src.host.trim(), username: src.username.trim(), password: src.password.trim() } };
  const n = normalizeCloudUrl(src.url);
  const x = parseXtreamUrl(n);
  if (x) return { kind: 'xtream', xtream: x };
  return { kind: 'url', sourceUrl: n };
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const x = a.slice().sort();
  const y = b.slice().sort();
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/** Hash FNV-1a de 32 bits + longitud: para saber si el archivo remoto ha cambiado (no es criptográfico). */
export function hashText(s: string): string {
  let hsh = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    hsh ^= s.charCodeAt(i);
    hsh = (hsh + ((hsh << 1) + (hsh << 4) + (hsh << 7) + (hsh << 8) + (hsh << 24))) >>> 0;
  }
  return ('00000000' + hsh.toString(16)).slice(-8) + '-' + s.length.toString(16);
}

/* ───────────────────────── Validación del JSON remoto ───────────────────────── */

export function parseRemoteList(raw: unknown, where: string): { ok: true; list: RemoteList } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: where + ': no es un objeto.' };
  const ref = own(raw, 'ref');
  if (typeof ref !== 'string' || !/^[A-Za-z0-9._-]{1,40}$/.test(ref)) return { ok: false, error: where + ': "ref" debe tener de 1 a 40 caracteres (letras, números, punto, guion o guion bajo).' };
  const name = own(raw, 'name');
  if (typeof name !== 'string' || name.trim() === '') return { ok: false, error: where + ' («' + ref + '»): falta "name".' };
  const type = own(raw, 'type');
  let payload;
  let source: Source;
  if (type === 'url') {
    payload = validatePayload({ v: 1, t: 'url', u: own(raw, 'url'), n: name.trim() });
    if (!payload || payload.t !== 'url') return { ok: false, error: where + ' («' + ref + '»): "url" no es una dirección http/https válida o "name" no es válido (máximo 60 caracteres).' };
    source = { t: 'url', url: payload.u };
  } else if (type === 'xtream') {
    payload = validatePayload({ v: 1, t: 'xtream', h: own(raw, 'host'), u: own(raw, 'username'), p: own(raw, 'password'), n: name.trim() });
    if (!payload || payload.t !== 'xtream') return { ok: false, error: where + ' («' + ref + '»): revisa "host", "username", "password" y "name" (máximo 60 caracteres).' };
    source = { t: 'xtream', host: payload.h, username: payload.u, password: payload.p };
  } else {
    return { ok: false, error: where + ' («' + ref + '»): "type" debe ser "url" o "xtream".' };
  }
  const out: RemoteList = { ref, name: payload.n as string, source };
  const gh = own(raw, 'groupsHidden');
  if (gh !== undefined) {
    if (!Array.isArray(gh) || gh.length > MAX_GROUPS_HIDDEN) return { ok: false, error: where + ' («' + ref + '»): "groupsHidden" debe ser una lista de hasta ' + MAX_GROUPS_HIDDEN + ' nombres.' };
    for (let i = 0; i < gh.length; i++) if (typeof gh[i] !== 'string') return { ok: false, error: where + ' («' + ref + '»): "groupsHidden" solo admite texto.' };
    out.groupsHidden = sanitizeGroupList(gh);
  }
  return { ok: true, list: out };
}

function parseSection(sec: unknown, label: string): { ok: true; lists: RemoteList[] } | { ok: false; error: string } {
  if (!isPlainObject(sec)) return { ok: false, error: 'La sección «' + label + '» no es un objeto.' };
  const lists = own(sec, 'lists');
  if (lists === undefined) return { ok: true, lists: [] };
  if (!Array.isArray(lists)) return { ok: false, error: 'En «' + label + '», "lists" debe ser una lista.' };
  if (lists.length > MAX_REMOTE_LISTS) return { ok: false, error: 'En «' + label + '» hay ' + lists.length + ' listas: el máximo es ' + MAX_REMOTE_LISTS + '.' };
  const out: RemoteList[] = [];
  const seen: { [ref: string]: true } = Object.create(null);
  for (let i = 0; i < lists.length; i++) {
    const r = parseRemoteList(lists[i], '«' + label + '», lista ' + (i + 1));
    if (!r.ok) return r;
    if (seen[r.list.ref] === true) return { ok: false, error: 'En «' + label + '» la referencia «' + r.list.ref + '» está repetida.' };
    seen[r.list.ref] = true;
    out.push(r.list);
  }
  return { ok: true, lists: out };
}

/**
 * Valida el texto descargado y devuelve las listas que corresponden a este aparato (su sección + "*").
 * Cualquier fallo devuelve `ok:false` con el motivo y NO debe cambiarse nada.
 */
export function parseRemoteConfig(text: string, deviceId: string): RemoteParse {
  if (typeof text !== 'string') return { ok: false, error: 'El archivo está vacío.' };
  if (text.length > MAX_REMOTE_BYTES) return { ok: false, error: 'El archivo es demasiado grande (máximo ' + Math.round(MAX_REMOTE_BYTES / 1024) + ' KB).' };
  const t = text.replace(/^\ufeff/, '').trim();
  if (t === '') return { ok: false, error: 'El archivo está vacío.' };
  if (t.charAt(0) !== '{') return { ok: false, error: 'No es un JSON de Tinta TV (¿es una página web? Usa el enlace "raw" o de descarga directa).' };
  let data: unknown;
  try {
    data = JSON.parse(t);
  } catch (_e) {
    return { ok: false, error: 'El archivo no es un JSON válido (revisa comas y comillas).' };
  }
  if (!isPlainObject(data)) return { ok: false, error: 'El JSON debe ser un objeto.' };
  const ver = own(data, 'canal');
  if (ver !== REMOTE_FORMAT_VERSION) return { ok: false, error: ver === undefined ? 'Falta "canal": 1 en el archivo.' : typeof ver === 'string' ? '"canal" debe ser el número 1, sin comillas (en el archivo es un texto).' : 'Versión del formato no soportada ("canal": ' + String(typeof ver === 'number' ? ver : '?') + '). Usa "canal": 1.' };
  const devices = own(data, 'devices');
  if (!isPlainObject(devices)) return { ok: false, error: 'Falta "devices" (un objeto con una sección por aparato).' };
  const id = formatDeviceId(deviceId);
  if (!id) return { ok: false, error: 'Este aparato no tiene un identificador válido.' };
  const merged: { [ref: string]: RemoteList } = Object.create(null);
  const order: string[] = [];
  let hasSection = false;
  const keys = [WILDCARD_TARGET, id];
  for (let k = 0; k < keys.length; k++) {
    const sec = own(devices, keys[k]);
    if (sec === undefined) continue;
    hasSection = true;
    const r = parseSection(sec, keys[k]);
    if (!r.ok) return r;
    for (let i = 0; i < r.lists.length; i++) {
      const l = r.lists[i];
      if (merged[l.ref] === undefined) order.push(l.ref);
      merged[l.ref] = l;
    }
  }
  const lists: RemoteList[] = [];
  for (let i = 0; i < order.length; i++) lists.push(merged[order[i]]);
  if (lists.length > MAX_REMOTE_LISTS) return { ok: false, error: 'Entre la sección del aparato y "*" hay ' + lists.length + ' listas: el máximo es ' + MAX_REMOTE_LISTS + '.' };
  return { ok: true, hasSection, lists };
}

/** Plantilla de JSON con el id de este aparato ya rellenado. */
export function buildRemoteTemplate(deviceId: string): string {
  const tpl = {
    canal: REMOTE_FORMAT_VERSION,
    devices: {} as { [k: string]: unknown },
  };
  tpl.devices[deviceId] = {
    lists: [
      { ref: 'casa-m3u', name: 'Lista de casa', type: 'url', url: 'https://example.com/lista.m3u' },
      { ref: 'casa-xtream', name: 'Mi servicio Xtream', type: 'xtream', host: 'example.com:8080', username: 'usuario', password: 'contraseña', groupsHidden: ['Grupo que quiero ocultar'] },
    ],
  };
  return JSON.stringify(tpl, null, 2);
}

/* ───────────────────────── Plan de sincronización (idempotente) ───────────────────────── */

function findByRef(lists: Playlist[], ref: string): Playlist | null {
  for (let i = 0; i < lists.length; i++) if (lists[i].remoteRef === ref) return lists[i];
  return null;
}

/** Qué cambia entre una lista existente y lo pedido. Vacío = ya está igual. */
function diffList(p: Playlist, want: { name?: string; source?: Source; groupsHidden?: string[] }): string[] {
  const ch: string[] = [];
  if (want.name !== undefined && want.name !== p.name) ch.push('nombre');
  if (want.source) {
    const cur = sourceKeyOfList(p);
    if (cur === null || cur !== sourceKey(want.source)) ch.push(want.source.t === 'xtream' || (sourceFields(want.source).kind === 'xtream') ? 'credenciales' : 'dirección');
  }
  if (want.groupsHidden !== undefined && !sameSet(getGroupPrefs(p).hidden, want.groupsHidden)) ch.push('grupos ocultos');
  return ch;
}

/**
 * Compara el estado local con lo que pide el JSON. Borra SOLO listas con remoteRef + remoteSource 'config' que ya no
 * estén; nunca toca listas locales ni las de enlace dirigido. Aplicar el plan dos veces seguidas da un plan vacío.
 */
export function planSync(lists: Playlist[], remote: RemoteList[], maxLists: number = MAX_LISTS): Plan {
  const ops: Op[] = [];
  const skipped: string[] = [];
  const wanted: { [ref: string]: true } = Object.create(null);
  for (let i = 0; i < remote.length; i++) wanted[remote[i].ref] = true;
  let total = lists.length;
  // 1) Borrados (primero, para liberar sitio).
  for (let i = 0; i < lists.length; i++) {
    const p = lists[i];
    if (p.remoteRef && p.remoteSource === 'config' && wanted[p.remoteRef] !== true) {
      ops.push({ type: 'remove', id: p.id, name: p.name });
      total--;
    }
  }
  // 2) Cambios y altas.
  const adds: AddOp[] = [];
  // Nombres ya ocupados (con el mismo criterio que el resto de importaciones: "Nombre (2)").
  const assigned: Array<{ name: string }> = [];
  for (let i = 0; i < remote.length; i++) {
    const r0 = remote[i];
    let cur = findByRef(lists, r0.ref);
    // Una lista con esa ref que NO es del JSON (creada por enlace dirigido, o sin origen) no se adopta, no se toca y
    // por tanto tampoco se podrá borrar desde el JSON: se ignora la entrada y se avisa.
    for (let k = 0; k < lists.length; k++) if (lists[k].remoteRef === r0.ref && lists[k].remoteSource === 'config') cur = lists[k];
    if (cur && cur.remoteSource !== 'config') {
      skipped.push('«' + r0.name + '» (ref «' + r0.ref + '») se ignora: esa referencia ya la usa la lista «' + cur.name + '», creada por enlace o a mano, y el archivo remoto no puede gestionarla. Usa otra ref en el JSON.');
      continue;
    }
    const others: Array<{ name: string }> = [];
    for (let k = 0; k < lists.length; k++) if (lists[k] !== cur) others.push({ name: lists[k].name });
    const r: RemoteList = { ...r0, name: uniqueName(r0.name, others.concat(assigned)) };
    assigned.push({ name: r.name });
    if (cur) {
      const changes = diffList(cur, { name: r.name, source: r.source, groupsHidden: r.groupsHidden });
      if (changes.length) {
        const up: UpdateOp = { type: 'update', origin: 'config', id: cur.id, oldName: cur.name, ref: r.ref, changes };
        if (changes.indexOf('nombre') >= 0) up.name = r.name;
        if (changes.indexOf('credenciales') >= 0 || changes.indexOf('dirección') >= 0) up.source = r.source;
        if (changes.indexOf('grupos ocultos') >= 0) up.groupsHidden = r.groupsHidden;
        ops.push(up);
      }
    } else {
      const add: AddOp = { type: 'add', origin: 'config', ref: r.ref, name: r.name, source: r.source };
      if (r.groupsHidden && r.groupsHidden.length) add.groupsHidden = r.groupsHidden;
      adds.push(add);
    }
  }
  for (let i = 0; i < adds.length; i++) {
    if (total >= maxLists) {
      skipped.push('«' + adds[i].name + '» no cabe: ya hay ' + maxLists + ' listas.');
      continue;
    }
    ops.push(adds[i]);
    total++;
  }
  return { ops, skipped };
}

export function summarizeOps(ops: Op[]): Summary {
  const s: Summary = { added: 0, updated: 0, removed: 0 };
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type === 'add') s.added++;
    else if (ops[i].type === 'update') s.updated++;
    else s.removed++;
  }
  return s;
}

export function formatSummary(s: Summary): string {
  return 'Añadidas ' + s.added + ' · Actualizadas ' + s.updated + ' · Borradas ' + s.removed;
}

/** Una línea por operación, sin contraseñas ni URLs completas. */
export function describeOps(ops: Op[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];
    if (o.type === 'add') out.push('Añadir «' + o.name + '» (' + sourceLabel(o.source) + ')');
    else if (o.type === 'update') out.push('Actualizar «' + o.oldName + '»: ' + o.changes.join(', '));
    else out.push('Borrar «' + o.name + '»');
  }
  return out;
}

/** "servidor.com" o "servidor.com · Xtream" (nunca usuario, contraseña ni parámetros de la URL). */
export function sourceLabel(src: Source): string {
  if (src.t === 'xtream') return src.host.replace(/^https?:\/\//i, '') + ', Xtream, usuario ' + src.username;
  return (hostOfUrl(src.url) || 'URL') + ', URL';
}

/* ───────────────────────── Enlaces dirigidos: comprobación y plan ───────────────────────── */

export type DirectedPlan =
  | { kind: 'mismatch'; target: string; device: string }
  | { kind: 'invalid'; reason: string }
  | { kind: 'noop'; message: string }
  | { kind: 'ok'; op: Op; title: string; lines: string[]; wildcard: boolean };

/** 'match' si el destino es este aparato, 'any' si es "*", 'other' si es otro. */
export function matchTarget(target: string, deviceId: string): 'match' | 'any' | 'other' {
  if (target === WILDCARD_TARGET) return 'any';
  return formatDeviceId(target) === formatDeviceId(deviceId) ? 'match' : 'other';
}

/** Localiza la lista a la que se refiere un update/remove: por ref, por URL actual o por servidor+usuario. */
export function findListFor(p: DirectedPayload, lists: Playlist[]): Playlist | null {
  if (p.r) {
    const byRef = findByRef(lists, p.r);
    if (byRef) return byRef;
  }
  if (p.ml) {
    const key = sourceKey({ t: 'url', url: p.ml });
    for (let i = 0; i < lists.length; i++) if (sourceKeyOfList(lists[i]) === key) return lists[i];
  }
  if (p.mh && p.mu) {
    const host = normHost(p.mh);
    for (let i = 0; i < lists.length; i++) {
      const x = lists[i].xtream;
      if (lists[i].kind === 'xtream' && x && normHost(x.host) === host && x.username === p.mu) return lists[i];
    }
  }
  return null;
}

function payloadSource(p: DirectedPayload): Source | undefined {
  if (p.t === 'url' && p.u) return { t: 'url', url: p.u };
  if (p.t === 'xtream' && p.h && p.u && p.p) return { t: 'xtream', host: p.h, username: p.u, password: p.p };
  return undefined;
}

function defaultName(src: Source): string {
  if (src.t === 'xtream') return src.host.replace(/^https?:\/\//i, '').replace(/:\d+$/, '') + ' (Xtream)';
  return (hostOfUrl(src.url) || 'Lista') + ' (URL)';
}

/**
 * Decide qué hacer con un enlace dirigido. NO modifica nada. Si el destino no es este aparato devuelve 'mismatch' y
 * no hay operación que aplicar. Las líneas de `lines` se muestran en la confirmación (sin contraseñas).
 */
export function planDirected(p: DirectedPayload, lists: Playlist[], deviceId: string, maxLists: number = MAX_LISTS): DirectedPlan {
  const m = matchTarget(p.d, deviceId);
  if (m === 'other') return { kind: 'mismatch', target: p.d, device: formatDeviceId(deviceId) || deviceId };
  const wildcard = m === 'any';
  const src = payloadSource(p);

  if (p.a === 'add') {
    if (!src) return { kind: 'invalid', reason: 'El enlace no lleva los datos de la lista.' };
    const base = p.n || defaultName(src);
    let name = uniqueName(base, lists);
    if (p.r) {
      const ex = findByRef(lists, p.r);
      if (ex) {
        name = uniqueName(base, lists.filter((l) => l !== ex));
        const changes = diffList(ex, { name, source: src });
        if (changes.length === 0) return { kind: 'noop', message: 'Ya tienes la lista «' + ex.name + '» con esos mismos datos.' };
        const op: UpdateOp = { type: 'update', origin: 'link', id: ex.id, oldName: ex.name, ref: p.r, changes, name: changes.indexOf('nombre') >= 0 ? name : undefined, source: changes.indexOf('credenciales') >= 0 || changes.indexOf('dirección') >= 0 ? src : undefined };
        return { kind: 'ok', op, title: 'Actualizar «' + ex.name + '»', lines: ['Ya existe una lista con esa referencia: se actualizará (' + changes.join(', ') + ').', 'Origen: ' + sourceLabel(src)], wildcard };
      }
    }
    const key = sourceKey(src);
    for (let i = 0; i < lists.length; i++) {
      if (sourceKeyOfList(lists[i]) === key) return { kind: 'noop', message: 'Ya tienes esa lista («' + lists[i].name + '»). No se añade otra copia.' };
    }
    if (lists.length >= maxLists) return { kind: 'invalid', reason: 'Este aparato ya tiene ' + maxLists + ' listas. Borra alguna antes de añadir otra.' };
    const op: AddOp = { type: 'add', origin: 'link', name, source: src };
    if (p.r) op.ref = p.r;
    const lines = ['Nombre: ' + name, 'Origen: ' + sourceLabel(src)];
    if (p.r) lines.push('Referencia: ' + p.r);
    return { kind: 'ok', op, title: 'Añadir la lista «' + name + '»', lines, wildcard };
  }

  const cur = findListFor(p, lists);
  if (!cur) return { kind: 'invalid', reason: 'No encuentro en este aparato la lista a la que se refiere el enlace.' };

  if (p.a === 'remove') {
    const op: RemoveOp = { type: 'remove', id: cur.id, name: cur.name };
    return {
      kind: 'ok',
      op,
      title: 'Borrar la lista «' + cur.name + '»',
      lines: ['Se borrará «' + cur.name + '» con sus ' + cur.channelCount + ' canales, favoritos y recientes de este aparato.', 'No se puede deshacer.'],
      wildcard,
    };
  }

  // update
  const changes = diffList(cur, { name: p.n, source: src });
  if (changes.length === 0) return { kind: 'noop', message: 'La lista «' + cur.name + '» ya tiene esos datos. No hay nada que cambiar.' };
  const op: UpdateOp = { type: 'update', origin: 'link', id: cur.id, oldName: cur.name, changes };
  if (p.r && !cur.remoteRef) op.ref = p.r;
  if (changes.indexOf('nombre') >= 0) op.name = p.n;
  if (src && (changes.indexOf('credenciales') >= 0 || changes.indexOf('dirección') >= 0)) op.source = src;
  const lines: string[] = [];
  if (op.name !== undefined) lines.push('Nombre: «' + cur.name + '» → «' + op.name + '»');
  if (op.source) lines.push((op.source.t === 'xtream' ? 'Nuevas credenciales (la contraseña no se muestra). ' : 'Nueva dirección. ') + 'Origen: ' + sourceLabel(op.source));
  return { kind: 'ok', op, title: 'Modificar la lista «' + cur.name + '»', lines, wildcard };
}

/* ───────────────────────── Aplicación ───────────────────────── */

export interface ApplyIO {
  getLists(): Playlist[];
  importUrl(url: string, name: string): Promise<Playlist>;
  importXtream(creds: XtreamCreds, name: string): Promise<Playlist>;
  refresh(p: Playlist): Promise<Playlist>;
  save(p: Playlist): Promise<void>;
  remove(id: string): Promise<void>;
  reload(): Promise<void>;
}

export const realIO: ApplyIO = {
  getLists: () => getLists(),
  importUrl: (url, name) => importFromUrl(url, { name }).then((r) => r.playlist),
  importXtream: (creds, name) => importFromXtream(creds, name).then((r) => r.playlist),
  refresh: (p) => refreshList(p).then((r) => r.playlist),
  save: (p) => savePlaylist(p),
  remove: (id) => deletePlaylist(id).then(() => undefined),
  reload: () => reloadAll(),
};

export interface ApplyResult extends Summary {
  /** Una línea por operación (sin contraseñas). */
  lines: string[];
  failed: string[];
}

function errText(e: unknown): string {
  const m = e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' ? (e as Error).message : '';
  return redactUrlsInText(m || 'error desconocido');
}

function applyAdd(op: AddOp, io: ApplyIO): Promise<void> {
  const p = op.source.t === 'url' ? io.importUrl(op.source.url, op.name) : io.importXtream({ host: op.source.host.trim(), username: op.source.username.trim(), password: op.source.password.trim() }, op.name);
  return p.then((pl) => {
    let next: Playlist = { ...pl, name: op.name, remoteSource: op.origin };
    if (op.ref) next.remoteRef = op.ref;
    if (op.groupsHidden && op.groupsHidden.length) next = withGroupPrefs(next, { hidden: op.groupsHidden, excluded: getGroupPrefs(next).excluded });
    return io.save(next);
  });
}

function applyUpdate(op: UpdateOp, io: ApplyIO): Promise<void> {
  let cur: Playlist | null = null;
  const all = io.getLists();
  for (let i = 0; i < all.length; i++) if (all[i].id === op.id) cur = all[i];
  if (!cur) return Promise.reject(new Error('La lista ya no existe.'));
  const base: Playlist = cur;
  const fields = op.source ? sourceFields(op.source) : null;
  let step: Promise<Playlist>;
  if (fields) {
    const shape: Playlist = { ...base, kind: fields.kind };
    delete shape.sourceUrl;
    delete shape.xtream;
    if (fields.sourceUrl) shape.sourceUrl = fields.sourceUrl;
    if (fields.xtream) shape.xtream = fields.xtream;
    // Descarga con el origen nuevo: si falla no se toca nada.
    step = io.refresh(shape).then((saved) => {
      const n: Playlist = { ...saved, kind: fields.kind };
      delete n.sourceUrl;
      delete n.xtream;
      if (fields.sourceUrl) n.sourceUrl = fields.sourceUrl;
      if (fields.xtream) n.xtream = fields.xtream;
      return n;
    });
  } else {
    step = Promise.resolve({ ...base });
  }
  return step.then((n) => {
    let next = n;
    if (op.name !== undefined) next.name = op.name;
    if (op.groupsHidden !== undefined) next = withGroupPrefs(next, { hidden: op.groupsHidden, excluded: getGroupPrefs(next).excluded });
    if (op.ref) next.remoteRef = op.ref;
    if (op.ref || next.remoteRef) next.remoteSource = op.origin === 'config' ? 'config' : next.remoteSource || 'link';
    next.updatedAt = Date.now();
    return io.save(next);
  });
}

/**
 * Aplica las operaciones en orden: borrados, cambios, altas. Cada una es independiente: si una falla se anota y las
 * demás siguen. Recarga el estado una sola vez al final si algo cambió.
 */
export function applyOps(ops: Op[], io: ApplyIO = realIO): Promise<ApplyResult> {
  const res: ApplyResult = { added: 0, updated: 0, removed: 0, lines: [], failed: [] };
  const order: Op[] = [];
  const kinds: Array<Op['type']> = ['remove', 'update', 'add'];
  for (let k = 0; k < kinds.length; k++) for (let i = 0; i < ops.length; i++) if (ops[i].type === kinds[k]) order.push(ops[i]);
  let chain: Promise<void> = Promise.resolve();
  order.forEach((op) => {
    chain = chain.then(() => {
      let run: Promise<void>;
      try {
        run = op.type === 'add' ? applyAdd(op, io) : op.type === 'update' ? applyUpdate(op, io) : io.remove(op.id);
      } catch (e) {
        run = Promise.reject(e);
      }
      return run.then(
        () => {
          if (op.type === 'add') {
            res.added++;
            res.lines.push('Añadida «' + op.name + '»');
          } else if (op.type === 'update') {
            res.updated++;
            res.lines.push('Actualizada «' + op.oldName + '» (' + op.changes.join(', ') + ')');
          } else {
            res.removed++;
            res.lines.push('Borrada «' + op.name + '»');
          }
        },
        (e: unknown) => {
          const nm = op.type === 'update' ? op.oldName : op.name;
          res.failed.push('«' + nm + '»: ' + errText(e));
        },
      );
    });
  });
  return chain.then(() => {
    if (res.added + res.updated + res.removed === 0) return res;
    return io.reload().then(
      () => res,
      () => res,
    );
  });
}

/* ───────────────────────── Estado persistente y registro ───────────────────────── */

export type StatusKind = 'none' | 'ok' | 'nochange' | 'error' | 'declined' | 'pending' | 'nosection' | 'locked';

export interface LogEntry {
  t: number;
  kind: 'ok' | 'info' | 'error';
  text: string;
}

export interface RemoteStatus {
  lastCheck: number;
  lastKind: StatusKind;
  lastMessage: string;
  lastSummary: Summary | null;
  nextCheck: number;
  lastHash: string;
  declinedHash: string;
  log: LogEntry[];
  busy: boolean;
}

export const STATE_KEY = 'canal.remote.state.v1';
const KINDS: StatusKind[] = ['none', 'ok', 'nochange', 'error', 'declined', 'pending', 'nosection', 'locked'];

function emptyStatus(): RemoteStatus {
  return { lastCheck: 0, lastKind: 'none', lastMessage: '', lastSummary: null, nextCheck: 0, lastHash: '', declinedHash: '', log: [], busy: false };
}

function num(v: unknown): number {
  return typeof v === 'number' && isFinite(v) && v >= 0 ? Math.floor(v) : 0;
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

/** Saneado del estado guardado (puede venir de cualquier cosa). Exportado para pruebas. */
export function sanitizeStatus(raw: unknown): RemoteStatus {
  const out = emptyStatus();
  if (!isPlainObject(raw)) return out;
  out.lastCheck = num(raw.lastCheck);
  out.nextCheck = num(raw.nextCheck);
  out.lastKind = typeof raw.lastKind === 'string' && KINDS.indexOf(raw.lastKind as StatusKind) >= 0 ? (raw.lastKind as StatusKind) : 'none';
  out.lastMessage = str(raw.lastMessage, 400);
  out.lastHash = str(raw.lastHash, 40);
  out.declinedHash = str(raw.declinedHash, 40);
  const s = raw.lastSummary;
  if (isPlainObject(s)) out.lastSummary = { added: num(s.added), updated: num(s.updated), removed: num(s.removed) };
  if (Array.isArray(raw.log)) {
    for (let i = 0; i < raw.log.length && out.log.length < MAX_LOG; i++) {
      const e = raw.log[i];
      if (!isPlainObject(e)) continue;
      const kind = e.kind === 'ok' || e.kind === 'error' ? e.kind : 'info';
      out.log.push({ t: num(e.t), kind, text: str(e.text, 300) });
    }
  }
  return out;
}

let status: RemoteStatus | null = null;
const listeners: Array<() => void> = [];

function loadStatus(): RemoteStatus {
  if (status) return status;
  let raw: unknown = null;
  try {
    const t = localStorage.getItem(STATE_KEY);
    raw = t === null ? null : JSON.parse(t);
  } catch (_e) {
    raw = null;
  }
  status = sanitizeStatus(raw);
  return status;
}

function saveStatus(): void {
  if (!status) return;
  try {
    const copy = { ...status, busy: false };
    localStorage.setItem(STATE_KEY, JSON.stringify(copy));
  } catch (_e) {
    /* sin almacenamiento: el estado vive en memoria */
  }
  const l = listeners.slice();
  for (let i = 0; i < l.length; i++) {
    try {
      l[i]();
    } catch (_e) {
      /* un suscriptor roto no afecta a los demás */
    }
  }
}

export function getRemoteStatus(): RemoteStatus {
  return loadStatus();
}

export function subscribeRemote(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}

/** Añade al registro (los 10 últimos, el más reciente primero). Solo texto sin secretos. */
export function pushLog(kind: LogEntry['kind'], text: string, at: number = Date.now()): void {
  const s = loadStatus();
  s.log.unshift({ t: at, kind, text: text.slice(0, 300) });
  if (s.log.length > MAX_LOG) s.log.length = MAX_LOG;
}

/* ───────────────────────── Contraseña del archivo (solo en este aparato) ───────────────────────── */

/**
 * Clave propia de localStorage, FUERA de los ajustes: las copias de seguridad exportan los ajustes y nunca deben llevar
 * esta contraseña. No va al estado de la sincronización, ni al registro, ni a ningún mensaje.
 */
export const REMOTE_PW_KEY = 'canal.remote.pw.v1';
let memPassword = '';

function readStoredPassword(): string {
  try {
    const t = localStorage.getItem(REMOTE_PW_KEY);
    return typeof t === 'string' && t.length <= MAX_PASSWORD_LENGTH ? t : '';
  } catch (_e) {
    return '';
  }
}

export function getRemotePassword(): string {
  return memPassword || readStoredPassword();
}

export function hasRemotePassword(): boolean {
  return getRemotePassword() !== '';
}

/** Guarda la contraseña del archivo en este aparato (vacía = olvidarla). */
export function setRemotePassword(pw: string): void {
  const v = typeof pw === 'string' ? pw.slice(0, MAX_PASSWORD_LENGTH) : '';
  memPassword = v;
  try {
    if (v === '') localStorage.removeItem(REMOTE_PW_KEY);
    else localStorage.setItem(REMOTE_PW_KEY, v);
  } catch (_e) {
    /* sin almacenamiento: vive en memoria hasta cerrar la app */
  }
}

export const MSG_LOCKED = 'El archivo está protegido: escribe la contraseña en Gestión a distancia.';
export const MSG_WRONG_PASSWORD = 'La contraseña del archivo no es correcta: escríbela de nuevo en Gestión a distancia.';

export type ResolvedText = { ok: true; text: string } | { ok: false; kind: 'locked' | 'error'; message: string };

/** Texto en claro del archivo remoto: lo devuelve tal cual si no está cifrado, o lo descifra con la contraseña del aparato. */
export function resolveRemoteText(text: string, password: string): Promise<ResolvedText> {
  if (!isEncryptedText(text)) return Promise.resolve<ResolvedText>({ ok: true, text });
  if (!password) return Promise.resolve<ResolvedText>({ ok: false, kind: 'locked', message: MSG_LOCKED });
  return decryptText(text, password).then(
    (plain): ResolvedText => ({ ok: true, text: plain }),
    (e: unknown): ResolvedText => {
      if (e instanceof CryptoBoxError && e.code === 'password') return { ok: false, kind: 'locked', message: MSG_WRONG_PASSWORD };
      if (e instanceof CryptoBoxError) return { ok: false, kind: 'error', message: e.message };
      return { ok: false, kind: 'error', message: 'No se ha podido descifrar el archivo.' };
    },
  );
}

/* ───────────────────────── Descarga ───────────────────────── */

export type UrlCheck = { ok: true; url: string } | { ok: false; reason: string };

/** Valida la URL del JSON: https (http solo en red local o localhost, para pruebas). Normaliza Dropbox/GitHub/Gist. */
export function checkRemoteUrl(raw: string): UrlCheck {
  const t = (raw || '').trim();
  if (t === '') return { ok: false, reason: 'Escribe la dirección https del archivo JSON.' };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : 'https://' + t;
  if (!/^https?:\/\//i.test(withScheme)) return { ok: false, reason: 'La dirección debe empezar por https://' };
  const url = normalizeCloudUrl(withScheme.replace(/#.*$/, ''));
  if (!isHttpUrl(url, 2000)) return { ok: false, reason: 'La dirección no es válida. Ejemplo: https://gist.githubusercontent.com/usuario/id/raw/tinta-tv.json' };
  if (/^http:/i.test(url) && hostScope(url) === 'public') return { ok: false, reason: 'Usa https: el archivo puede contener contraseñas y no debe viajar sin cifrar.' };
  return { ok: true, url };
}

export const MSG_FETCH_NETWORK =
  'No se ha podido descargar el archivo (sin conexión, o el servidor no permite CORS). Gist raw y GitHub raw permiten CORS; Dropbox con dl=1 normalmente también. En la app Android no hay CORS.';

function fetchTextLimited(url: string): Promise<string> {
  if (isNativeApp()) {
    return nativeGetText(url, REMOTE_FETCH_TIMEOUT_MS).then((r) => {
      if (r.status >= 400) throw new Error('El servidor ha respondido con el error ' + r.status + '.');
      if (r.text.length > MAX_REMOTE_BYTES) throw new Error('El archivo es demasiado grande (máximo ' + Math.round(MAX_REMOTE_BYTES / 1024) + ' KB).');
      return r.text;
    });
  }
  return new Promise<string>((resolve, reject) => {
    let done = false;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const finish = (fn: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new Error('El servidor tarda demasiado en responder (más de ' + REMOTE_FETCH_TIMEOUT_MS / 1000 + ' s).')));
      try {
        if (ctrl) ctrl.abort();
      } catch (_e) {
        /* nada que cancelar */
      }
    }, REMOTE_FETCH_TIMEOUT_MS);
    const init: RequestInit = { cache: 'no-store', credentials: 'omit', redirect: 'follow' };
    if (ctrl) init.signal = ctrl.signal;
    let req: Promise<Response>;
    try {
      req = fetch(url, init);
    } catch (e) {
      req = Promise.reject(e);
    }
    req
      .then((res) => {
        if (!res.ok) throw new Error('El servidor ha respondido con el error ' + res.status + '.');
        const len = res.headers ? Number(res.headers.get('content-length')) : 0;
        if (len > MAX_REMOTE_BYTES) throw new Error('El archivo es demasiado grande (máximo ' + Math.round(MAX_REMOTE_BYTES / 1024) + ' KB).');
        return res.text();
      })
      .then(
        (text) => {
          if (text.length > MAX_REMOTE_BYTES) finish(() => reject(new Error('El archivo es demasiado grande (máximo ' + Math.round(MAX_REMOTE_BYTES / 1024) + ' KB).')));
          else finish(() => resolve(text));
        },
        (e: unknown) => {
          const isHttp = e && typeof e === 'object' && /^El servidor|^El archivo/.test(String((e as { message?: unknown }).message || ''));
          finish(() => reject(isHttp ? e : new Error(MSG_FETCH_NETWORK)));
        },
      );
  });
}

/* ───────────────────────── Comprobación y programación ───────────────────────── */

export type CheckMode = 'manual' | 'scheduled' | 'boot';
export type ConfirmAnswer = 'yes' | 'no' | 'later';

export interface RemoteHooks {
  /** Pide confirmación (diálogo). 'later' = no es buen momento (p. ej. reproduciendo): queda pendiente. */
  confirm(plan: Plan, mode: CheckMode): Promise<ConfirmAnswer>;
  toast(text: string, kind: 'info' | 'success' | 'error' | 'warn'): void;
  /** Id de este aparato (ya cargado). */
  deviceId(): string | null;
}

let hooks: RemoteHooks | null = null;
let running: Promise<void> | null = null;
let started = false;
let timer: number | null = null;

export function setRemoteHooks(h: RemoteHooks): void {
  hooks = h;
}

function say(text: string, kind: 'info' | 'success' | 'error' | 'warn'): void {
  if (hooks) hooks.toast(text, kind);
}

function finishCheck(kind: StatusKind, message: string, summary: Summary | null, logKind: LogEntry['kind'], logText: string | null): void {
  const s = loadStatus();
  s.lastCheck = Date.now();
  s.lastKind = kind;
  s.lastMessage = message;
  s.lastSummary = summary;
  s.busy = false;
  if (logText) pushLog(logKind, logText, s.lastCheck);
  scheduleNext();
  saveStatus();
}

function intervalMs(): number {
  return getSettings().remoteIntervalMin * 60 * 1000;
}

function scheduleNext(): void {
  const s = loadStatus();
  if (timer !== null) {
    window.clearTimeout(timer);
    timer = null;
  }
  if (!getSettings().remoteUrl) {
    s.nextCheck = 0;
    return;
  }
  s.nextCheck = Date.now() + intervalMs();
  if (started && typeof window !== 'undefined') {
    const wait = Math.max(1000, Math.min(s.nextCheck - Date.now(), 2147483000));
    timer = window.setTimeout(() => {
      timer = null;
      void checkRemoteNow('scheduled');
    }, wait);
  }
}

/**
 * Descarga el JSON, lo valida, calcula los cambios y los aplica (con confirmación si el ajuste está activo). Si algo
 * falla no cambia nada. Una sola comprobación a la vez: si hay una en curso devuelve esa misma promesa.
 */
export function checkRemoteNow(mode: CheckMode = 'manual'): Promise<void> {
  if (running) return running;
  const s = loadStatus();
  const settings = getSettings();
  const device = hooks ? hooks.deviceId() : null;
  if (!settings.remoteUrl) {
    finishCheck('none', 'No hay ninguna dirección de configuración remota.', null, 'info', null);
    return Promise.resolve();
  }
  if (!device) {
    finishCheck('error', 'Este aparato aún no tiene identificador. Inténtalo de nuevo en unos segundos.', null, 'error', null);
    return Promise.resolve();
  }
  const chk = checkRemoteUrl(settings.remoteUrl);
  if (!chk.ok) {
    finishCheck('error', chk.reason, null, 'error', 'Dirección no válida: ' + chk.reason);
    return Promise.resolve();
  }
  s.busy = true;
  saveStatus();
  const p = fetchTextLimited(chk.url)
    .then((text) => {
      const hash = hashText(text);
      const st = loadStatus();
      if (mode === 'scheduled' && hash === st.lastHash && st.lastKind !== 'error' && st.lastKind !== 'pending' && st.lastKind !== 'locked') {
        finishCheck('nochange', 'Sin cambios en el archivo.', null, 'info', null);
        return undefined;
      }
      return resolveRemoteText(text, getRemotePassword()).then((res) => {
      if (!res.ok) {
        finishCheck(res.kind === 'locked' ? 'locked' : 'error', res.message, null, 'error', res.message);
        if (mode === 'manual') say('Configuración remota: ' + res.message, 'error');
        return undefined;
      }
      const parsed = parseRemoteConfig(res.text, device);
      if (!parsed.ok) {
        finishCheck('error', parsed.error, null, 'error', 'Archivo no válido: ' + parsed.error);
        say('Configuración remota: ' + parsed.error, 'error');
        return undefined;
      }
      if (!parsed.hasSection) {
        finishCheck('nosection', 'El archivo no tiene sección para este aparato (' + device + ') ni para "*". No se cambia nada.', null, 'info', 'Sin sección para ' + device);
        st.lastHash = hash;
        return undefined;
      }
      const plan = planSync(getLists(), parsed.lists);
      if (plan.ops.length === 0) {
        st.lastHash = hash;
        st.declinedHash = '';
        finishCheck('nochange', plan.skipped.length ? plan.skipped.join(' ') : 'Todo está al día: no hay cambios.', null, 'info', plan.skipped.length ? 'Sin cambios. ' + plan.skipped.join(' ') : null);
        return undefined;
      }
      const sum = summarizeOps(plan.ops);
      const go = (): Promise<void> =>
        applyOps(plan.ops).then((r) => {
          const done: Summary = { added: r.added, updated: r.updated, removed: r.removed };
          const st2 = loadStatus();
          for (let i = 0; i < r.lines.length; i++) pushLog('ok', r.lines[i]);
          for (let i = 0; i < r.failed.length; i++) pushLog('error', 'Error en ' + r.failed[i]);
          if (r.failed.length === 0) {
            st2.lastHash = hash;
            st2.declinedHash = '';
          } else st2.lastHash = '';
          const text2 = formatSummary(done) + (r.failed.length ? ' · Con errores: ' + r.failed.length : '');
          finishCheck(r.failed.length ? 'error' : 'ok', text2 + (plan.skipped.length ? ' · ' + plan.skipped.join(' ') : ''), done, 'info', null);
          say('Listas remotas: ' + text2, r.failed.length ? 'warn' : 'success');
        });
      if (!settings.remoteConfirm) return go();
      if (mode !== 'manual' && st.declinedHash === hash) {
        finishCheck('declined', 'Hay cambios sin aplicar que rechazaste (' + formatSummary(sum) + '). Pulsa «Comprobar ahora» para revisarlos.', sum, 'info', null);
        return undefined;
      }
      if (!hooks) {
        finishCheck('pending', 'Cambios pendientes de confirmar: ' + formatSummary(sum), sum, 'info', null);
        return undefined;
      }
      return hooks.confirm(plan, mode).then((ans) => {
        if (ans === 'yes') return go();
        if (ans === 'no') {
          loadStatus().declinedHash = hash;
          finishCheck('declined', 'Rechazaste los cambios (' + formatSummary(sum) + '). No se aplica nada.', sum, 'info', 'Cambios rechazados: ' + formatSummary(sum));
        } else {
          finishCheck('pending', 'Cambios pendientes de confirmar: ' + formatSummary(sum), sum, 'info', null);
        }
        return undefined;
      });
      });
    })
    .then(
      () => undefined,
      (e: unknown) => {
        const msg = errText(e);
        finishCheck('error', msg, null, 'error', 'Error: ' + msg);
        if (mode === 'manual') say('Configuración remota: ' + msg, 'error');
      },
    )
    .then(() => {
      running = null;
      const st = loadStatus();
      st.busy = false;
      saveStatus();
    });
  running = p;
  return p;
}

/** Aplica ya un enlace dirigido confirmado y lo anota en el registro. */
export function applyDirected(plan: Extract<DirectedPlan, { kind: 'ok' }>, io: ApplyIO = realIO): Promise<ApplyResult> {
  return applyOps([plan.op], io).then((r) => {
    for (let i = 0; i < r.lines.length; i++) pushLog('ok', 'Enlace: ' + r.lines[i]);
    for (let i = 0; i < r.failed.length; i++) pushLog('error', 'Enlace: error en ' + r.failed[i]);
    saveStatus();
    return r;
  });
}

/** Arranca las comprobaciones: una poco después de abrir y luego cada N minutos. Idempotente. */
export function startRemoteSync(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  let lastUrl = getSettings().remoteUrl;
  let lastInt = getSettings().remoteIntervalMin;
  subscribeSettings((next) => {
    if (next.remoteUrl === lastUrl && next.remoteIntervalMin === lastInt) return;
    lastUrl = next.remoteUrl;
    lastInt = next.remoteIntervalMin;
    scheduleNext();
    saveStatus();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    const st = loadStatus();
    if (getSettings().remoteUrl && st.nextCheck > 0 && st.nextCheck <= Date.now() && !running) void checkRemoteNow('scheduled');
  });
  if (getSettings().remoteUrl) {
    const s = loadStatus();
    s.nextCheck = Date.now() + 4000;
    timer = window.setTimeout(() => {
      timer = null;
      void checkRemoteNow('boot');
    }, 4000);
    saveStatus();
  }
}
