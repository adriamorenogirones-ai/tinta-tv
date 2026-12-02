/**
 * Panel de control (lógica pura): gestiona desde el ordenador el JSON de configuración remota (remoteConfig.ts) guardado
 * en un Gist secreto de GitHub, usando la API de GitHub con un token clásico del usuario (permiso `gist`). Sin servidor propio.
 *
 *  - Id/URL de Gist, token y rutas: parseGistId, isPlausibleToken, isPanelRoute, rawGistUrl.
 *  - Borrador editable (DraftConfig) <-> JSON: parseConfigText / buildConfigText. Todo lo que se escribe se valida con los
 *    mismos validadores que usan los aparatos (parseRemoteConfig), así que nunca se guarda algo que luego rechacen.
 *  - Cliente de la API con transporte inyectable (pruebas sin red) y mensajes de error en castellano.
 *  - Detección de cambios ajenos (hasConflict) antes de guardar.
 *
 * El token SOLO viaja a https://api.github.com (assertGithubApi lo impide para cualquier otra dirección) y solo se guarda en
 * el localStorage de este navegador (loadCredentials/saveCredentials/forgetCredentials).
 */
import { MAX_DEVICE_NAME, WILDCARD_TARGET, formatDeviceId } from './device';
import { MAX_GROUPS_HIDDEN, MAX_REMOTE_BYTES, MAX_REMOTE_LISTS, parseRemoteConfig, parseRemoteList } from './remoteConfig';
import { buildTransferLink, isHttpUrl } from './qrPayload';
import type { RemotePayload } from './qrPayload';
import { CryptoBoxError, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, decryptText, encryptText, isEncryptedText } from './cryptoBox';

export const GITHUB_API = 'https://api.github.com';
export const GIST_FILE = 'tinta-tv.json';
export const CREDS_KEY = 'canal.panel.creds.v1';

export const MSG_SAVED = 'Guardado. Los aparatos lo aplicarán al abrir la app o en su próxima comprobación (hasta 1 h; el enlace tarda hasta 5 min en actualizarse).';

/* ───────────────────────── Ruta, id de Gist, token ───────────────────────── */

/** true si la dirección pide el panel: `#panel` (o `#panel…`) o `?panel`. Un enlace `#cfg=` manda siempre. */
export function isPanelRoute(hash: string, search: string): boolean {
  if (/^#cfg=/.test(hash)) return false;
  if (/^#panel(?:$|[/?&=])/i.test(hash)) return true;
  return /^\?(?:.*&)?panel(?:$|[=&])/i.test(search);
}

const GIST_ID_RE = /^[0-9a-f]{20,40}$/i;

export interface GistRef {
  id: string;
  /** Usuario, si venía en la URL. */
  user: string | null;
}

/** Acepta el id, https://gist.github.com/usuario/ID (con o sin #file…/raw/…), la URL raw o la de la API. null si no es un Gist. */
export function parseGistId(raw: string): GistRef | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  if (t === '' || t.length > 400) return null;
  if (GIST_ID_RE.test(t)) return { id: t.toLowerCase(), user: null };
  const m = /^(?:https?:\/\/)?(gist\.github\.com|gist\.githubusercontent\.com|api\.github\.com)\/([^?#]*)/i.exec(t);
  if (!m) return null;
  const host = m[1].toLowerCase();
  const parts = m[2].split('/').filter((x) => x !== '');
  if (host === 'api.github.com') {
    if (parts.length >= 2 && parts[0].toLowerCase() === 'gists' && GIST_ID_RE.test(parts[1])) return { id: parts[1].toLowerCase(), user: null };
    return null;
  }
  // gist.github.com/ID  o  gist.github.com/usuario/ID  (y lo mismo en githubusercontent).
  if (parts.length >= 2 && GIST_ID_RE.test(parts[1]) && /^[A-Za-z0-9-]{1,39}$/.test(parts[0])) return { id: parts[1].toLowerCase(), user: parts[0] };
  if (parts.length >= 1 && GIST_ID_RE.test(parts[0])) return { id: parts[0].toLowerCase(), user: null };
  return null;
}

/** Forma razonable de un token de GitHub (ghp_…, github_pat_…, o clásico antiguo de 40 hex). Quita espacios. */
export function cleanToken(raw: string): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, '') : '';
}
export function isPlausibleToken(raw: string): boolean {
  const t = cleanToken(raw);
  return /^[A-Za-z0-9_]{20,255}$/.test(t);
}

/** URL raw sin versión (siempre la última) del archivo del Gist: la que siguen los aparatos. */
export function rawGistUrl(user: string, id: string, file: string = GIST_FILE): string {
  return 'https://gist.githubusercontent.com/' + user + '/' + id + '/raw/' + file;
}

/** Enlace que, abierto en un aparato, le pone `rawUrl` como configuración remota (con confirmación en el aparato). */
export function deviceSetupLink(appUrl: string, rawUrl: string, label?: string, password?: string): string | null {
  const payload: RemotePayload = { v: 2, a: 'remote', ru: rawUrl };
  if (password) payload.rp = password;
  const n = (label || '').trim().slice(0, 60);
  if (n) payload.n = n;
  const t = buildTransferLink(appUrl, payload);
  return t.included ? t.link : null;
}

/* ───────────────────────── Credenciales (solo localStorage de este navegador) ───────────────────────── */

export interface Credentials {
  token: string;
  gistId: string;
  /** Contraseña del archivo; solo se guarda si el usuario marca «Recordar en este ordenador». */
  password?: string;
}

interface StorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch (_e) {
    return null;
  }
}

export function loadCredentials(store: StorageLike | null = defaultStorage()): Credentials | null {
  try {
    if (!store) return null;
    const t = store.getItem(CREDS_KEY);
    if (!t) return null;
    const o = JSON.parse(t) as { token?: unknown; gistId?: unknown; password?: unknown } | null;
    if (!o || typeof o.token !== 'string' || typeof o.gistId !== 'string') return null;
    if (!isPlausibleToken(o.token) || !GIST_ID_RE.test(o.gistId)) return null;
    const c: Credentials = { token: o.token, gistId: o.gistId };
    if (typeof o.password === 'string' && o.password.length > 0 && o.password.length <= MAX_PASSWORD_LENGTH) c.password = o.password;
    return c;
  } catch (_e) {
    return null;
  }
}

/** true si se ha podido guardar. */
export function saveCredentials(c: Credentials, store: StorageLike | null = defaultStorage()): boolean {
  try {
    if (!store) return false;
    const o: { token: string; gistId: string; password?: string } = { token: c.token, gistId: c.gistId };
    if (c.password) o.password = c.password;
    store.setItem(CREDS_KEY, JSON.stringify(o));
    return true;
  } catch (_e) {
    return false;
  }
}

export function forgetCredentials(store: StorageLike | null = defaultStorage()): void {
  try {
    if (store) store.removeItem(CREDS_KEY);
  } catch (_e) {
    /* nada que olvidar */
  }
}

/* ───────────────────────── Contraseña del archivo (cifrado) ───────────────────────── */

export type PasswordCheck = { ok: true } | { ok: false; error: string };

/** Requisitos de una contraseña NUEVA (al descifrar una existente no se exige longitud). */
export function checkNewPassword(pw: string, confirm: string): PasswordCheck {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD_LENGTH) return { ok: false, error: 'La contraseña debe tener al menos ' + MIN_PASSWORD_LENGTH + ' caracteres.' };
  if (pw.length > MAX_PASSWORD_LENGTH) return { ok: false, error: 'La contraseña es demasiado larga (máximo ' + MAX_PASSWORD_LENGTH + ' caracteres).' };
  if (pw !== confirm) return { ok: false, error: 'Las dos contraseñas no coinciden.' };
  return { ok: true };
}

export type OpenResult =
  | { ok: true; plain: string; encrypted: boolean }
  | { ok: false; reason: 'locked' | 'wrong' | 'error'; error: string };

/**
 * Convierte el texto del Gist en el JSON en claro: lo descifra si es un sobre cifrado (hace falta la contraseña) o lo
 * devuelve tal cual si está en claro (`encrypted: false`: al guardar se cifrará).
 */
export function openFileText(text: string | null, password: string | null): Promise<OpenResult> {
  if (text === null || !isEncryptedText(text)) return Promise.resolve<OpenResult>({ ok: true, plain: text || '', encrypted: false });
  if (!password) return Promise.resolve<OpenResult>({ ok: false, reason: 'locked', error: 'El archivo está cifrado: escribe su contraseña.' });
  return decryptText(text, password).then(
    (plain): OpenResult => ({ ok: true, plain, encrypted: true }),
    (e: unknown): OpenResult => {
      if (e instanceof CryptoBoxError && e.code === 'password') return { ok: false, reason: 'wrong', error: 'La contraseña no es correcta, o el archivo está dañado.' };
      return { ok: false, reason: 'error', error: e instanceof CryptoBoxError ? e.message : 'No se ha podido descifrar el archivo.' };
    },
  );
}

/** Cifra el JSON que se va a guardar. Lanza si el resultado no cabe en lo que aceptan los aparatos. */
export function sealConfigText(plain: string, password: string): Promise<string> {
  return encryptText(plain, password).then((env) => {
    if (env.length > MAX_REMOTE_BYTES) throw new Error('El archivo cifrado es demasiado grande (máximo ' + Math.round(MAX_REMOTE_BYTES / 1024) + ' KB).');
    return env;
  });
}

/* ───────────────────────── Borrador editable ───────────────────────── */

export interface DraftList {
  ref: string;
  name: string;
  type: 'url' | 'xtream';
  url: string;
  host: string;
  username: string;
  password: string;
  groupsHidden: string[];
}

export interface DraftDevice {
  /** "XXXX-XXXX" o "*". */
  id: string;
  label: string;
  lists: DraftList[];
  /** Otras claves de la sección que este panel no entiende: se conservan tal cual. */
  extra: { [k: string]: unknown };
}

export interface DraftConfig {
  devices: DraftDevice[];
  /** Claves de primer nivel desconocidas y aparatos con clave no estándar: se conservan. */
  extraTop: { [k: string]: unknown };
  extraDevices: { [k: string]: unknown };
}

export function emptyDraft(): DraftConfig {
  return { devices: [], extraTop: Object.create(null) as { [k: string]: unknown }, extraDevices: Object.create(null) as { [k: string]: unknown } };
}

export function blankList(type: 'url' | 'xtream', ref: string): DraftList {
  return { ref, name: '', type, url: '', host: '', username: '', password: '', groupsHidden: [] };
}

function isObj(v: unknown): v is { [k: string]: unknown } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function ownKey(o: { [k: string]: unknown }, k: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
}

export function isTargetId(raw: string): boolean {
  return raw === WILDCARD_TARGET || formatDeviceId(raw) !== null;
}

export type ParseResult = { ok: true; draft: DraftConfig } | { ok: false; error: string };

/**
 * Lee el texto del archivo del Gist. Vacío o inexistente = configuración vacía. Si hay algo que no se entiende devuelve
 * un error (nunca se descarta nada en silencio: guardar después borraría datos).
 */
export function parseConfigText(text: string | null): ParseResult {
  const draft = emptyDraft();
  const t = (text || '').replace(/^﻿/, '').trim();
  if (t === '') return { ok: true, draft };
  let data: unknown;
  try {
    data = JSON.parse(t);
  } catch (_e) {
    return { ok: false, error: 'El archivo «' + GIST_FILE + '» del Gist no es un JSON válido. Corrígelo en GitHub (revisa comas y comillas) y recarga.' };
  }
  if (!isObj(data)) return { ok: false, error: 'El archivo del Gist debe contener un objeto JSON.' };
  const canal = ownKey(data, 'canal');
  if (canal !== undefined && canal !== 1) return { ok: false, error: 'El archivo del Gist usa un formato ("canal") que este panel no conoce.' };
  for (const k of Object.keys(data)) {
    if (k === 'canal' || k === 'devices' || k === '__proto__') continue;
    draft.extraTop[k] = data[k];
  }
  const devices = ownKey(data, 'devices');
  if (devices === undefined) return { ok: true, draft };
  if (!isObj(devices)) return { ok: false, error: 'En el archivo del Gist, "devices" debe ser un objeto.' };
  for (const key of Object.keys(devices)) {
    if (key === '__proto__') continue;
    const sec = devices[key];
    if (!isTargetId(key)) {
      draft.extraDevices[key] = sec;
      continue;
    }
    if (!isObj(sec)) return { ok: false, error: 'La sección «' + key + '» del Gist no es un objeto.' };
    const id = key === WILDCARD_TARGET ? WILDCARD_TARGET : (formatDeviceId(key) as string);
    const dev: DraftDevice = { id, label: '', lists: [], extra: Object.create(null) as { [k: string]: unknown } };
    for (const k of Object.keys(sec)) {
      if (k === 'lists' || k === '__proto__') continue;
      if (k === 'label') {
        if (typeof sec[k] === 'string') dev.label = (sec[k] as string).slice(0, MAX_DEVICE_NAME);
        continue;
      }
      dev.extra[k] = sec[k];
    }
    const lists = ownKey(sec, 'lists');
    if (lists !== undefined) {
      if (!Array.isArray(lists)) return { ok: false, error: 'En «' + key + '», "lists" debe ser una lista.' };
      for (let i = 0; i < lists.length; i++) {
        const r = parseRemoteList(lists[i], '«' + key + '», lista ' + (i + 1));
        if (!r.ok) return { ok: false, error: r.error + ' Corrígelo en GitHub y recarga.' };
        const l = r.list;
        dev.lists.push({
          ref: l.ref,
          name: l.name,
          type: l.source.t,
          url: l.source.t === 'url' ? l.source.url : '',
          host: l.source.t === 'xtream' ? l.source.host : '',
          username: l.source.t === 'xtream' ? l.source.username : '',
          password: l.source.t === 'xtream' ? l.source.password : '',
          groupsHidden: l.groupsHidden ? l.groupsHidden.slice() : [],
        });
      }
    }
    if (draft.devices.some((d) => d.id === id)) return { ok: false, error: 'El aparato «' + id + '» aparece repetido en el archivo del Gist.' };
    draft.devices.push(dev);
  }
  return { ok: true, draft };
}

/* ───────────────────────── Validación y construcción del JSON ───────────────────────── */

const CTRL_RE = /[\u0000-\u001f\u007f]/;
const DUMMY_DEVICE = 'AAAA-AAAA';

/** Servidor Xtream razonable: `host`, `host:puerto`, con http:// o https:// opcional y sin ruta. */
export function isXtreamHost(raw: string): boolean {
  const t = raw.trim();
  if (t === '' || /\s/.test(t)) return false;
  const withScheme = /^https?:\/\//i.test(t) ? t : 'http://' + t;
  if (/^https?:\/\/[^/?#]*[/?#]./i.test(withScheme)) return false;
  return isHttpUrl(withScheme.replace(/[/]+$/, ''), 300);
}

/** Problemas de una lista, en castellano (vacío = bien). */
export function listProblems(l: DraftList): string[] {
  const out: string[] = [];
  if (l.name.trim() === '') out.push('falta el nombre');
  else if (l.name.trim().length > 60 || CTRL_RE.test(l.name)) out.push('el nombre es demasiado largo (máximo 60 caracteres)');
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(l.ref)) out.push('la referencia solo admite letras, números, punto, guion y guion bajo (máximo 40)');
  if (l.type === 'url') {
    if (l.url.trim() === '') out.push('falta la dirección de la lista');
    else if (!isHttpUrl(l.url.trim(), 2000)) out.push('la dirección debe ser una URL http:// o https:// válida y sin usuario:clave@');
  } else {
    if (l.host.trim() === '') out.push('falta el servidor');
    else if (!isXtreamHost(l.host)) out.push('el servidor no es válido (ejemplo: http://servidor.com:8080)');
    if (l.username.trim() === '') out.push('falta el usuario');
    if (l.password.trim() === '') out.push('falta la contraseña');
  }
  if (l.groupsHidden.length > MAX_GROUPS_HIDDEN) out.push('demasiados grupos ocultos (máximo ' + MAX_GROUPS_HIDDEN + ')');
  return out;
}

export function deviceTitle(d: { id: string; label: string }): string {
  if (d.id === WILDCARD_TARGET) return 'Todos los aparatos';
  return d.label ? d.label + ' (' + d.id + ')' : d.id;
}

function listToJson(l: DraftList): { [k: string]: unknown } {
  const o: { [k: string]: unknown } = { ref: l.ref, name: l.name.trim(), type: l.type };
  if (l.type === 'url') o.url = l.url.trim();
  else {
    o.host = l.host.trim();
    o.username = l.username.trim();
    o.password = l.password.trim();
  }
  if (l.groupsHidden.length) o.groupsHidden = l.groupsHidden.slice();
  return o;
}

export type BuildResult = { ok: true; text: string } | { ok: false; errors: string[] };

/**
 * Valida el borrador y lo convierte en el JSON final (formateado). Pasa por parseRemoteConfig para cada aparato: si los
 * aparatos lo rechazarían, aquí también.
 */
export function buildConfigText(draft: DraftConfig): BuildResult {
  const errors: string[] = [];
  const seen: { [id: string]: true } = Object.create(null);
  for (let i = 0; i < draft.devices.length; i++) {
    const d = draft.devices[i];
    const title = deviceTitle(d);
    if (!isTargetId(d.id)) errors.push('«' + d.id + '» no es un código de aparato válido (ejemplo: K7QD-M2XP).');
    const key = d.id === WILDCARD_TARGET ? d.id : formatDeviceId(d.id) || d.id;
    if (seen[key] === true) errors.push('El aparato «' + key + '» está repetido.');
    seen[key] = true;
    if (d.label.length > MAX_DEVICE_NAME || CTRL_RE.test(d.label)) errors.push(title + ': el nombre es demasiado largo (máximo ' + MAX_DEVICE_NAME + ' caracteres).');
    if (d.lists.length > MAX_REMOTE_LISTS) errors.push(title + ': hay ' + d.lists.length + ' listas y el máximo es ' + MAX_REMOTE_LISTS + '.');
    const refs: { [r: string]: true } = Object.create(null);
    for (let j = 0; j < d.lists.length; j++) {
      const l = d.lists[j];
      const probs = listProblems(l);
      const nm = l.name.trim() ? '«' + l.name.trim() + '»' : 'lista ' + (j + 1);
      for (let k = 0; k < probs.length; k++) errors.push(title + ', ' + nm + ': ' + probs[k] + '.');
      if (refs[l.ref] === true) errors.push(title + ', ' + nm + ': la referencia «' + l.ref + '» está repetida.');
      refs[l.ref] = true;
    }
  }
  if (errors.length) return { ok: false, errors };

  const devices: { [k: string]: unknown } = Object.create(null);
  for (let i = 0; i < draft.devices.length; i++) {
    const d = draft.devices[i];
    const sec: { [k: string]: unknown } = {};
    if (d.label.trim()) sec.label = d.label.trim();
    for (const k of Object.keys(d.extra)) if (k !== 'label' && k !== 'lists') sec[k] = d.extra[k];
    sec.lists = d.lists.map(listToJson);
    devices[d.id === WILDCARD_TARGET ? d.id : (formatDeviceId(d.id) as string)] = sec;
  }
  for (const k of Object.keys(draft.extraDevices)) if (!(k in devices)) devices[k] = draft.extraDevices[k];
  const top: { [k: string]: unknown } = { canal: 1 };
  for (const k of Object.keys(draft.extraTop)) if (k !== 'canal' && k !== 'devices') top[k] = draft.extraTop[k];
  top.devices = devices;
  const text = JSON.stringify(top, null, 2) + '\n';
  if (text.length > MAX_REMOTE_BYTES) return { ok: false, errors: ['El archivo resultante es demasiado grande (máximo ' + Math.round(MAX_REMOTE_BYTES / 1024) + ' KB).'] };
  // Misma comprobación que hará cada aparato (su sección + "*").
  const targets: string[] = [DUMMY_DEVICE];
  for (let i = 0; i < draft.devices.length; i++) if (draft.devices[i].id !== WILDCARD_TARGET) targets.push(formatDeviceId(draft.devices[i].id) as string);
  const msgs: string[] = [];
  for (let i = 0; i < targets.length; i++) {
    const r = parseRemoteConfig(text, targets[i]);
    if (!r.ok && msgs.indexOf(r.error) < 0) msgs.push(r.error);
  }
  if (msgs.length) return { ok: false, errors: msgs };
  return { ok: true, text };
}

/** Referencia estable derivada del nombre, única entre `taken` (todas las refs del archivo). */
export function generateRef(name: string, taken: string[]): string {
  let base = (name || '').toLowerCase();
  try {
    if (typeof base.normalize === 'function') base = base.normalize('NFD').replace(/[̀-ͯ]/g, '');
  } catch (_e) {
    /* sin normalize: se queda como está */
  }
  base = base.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');
  if (base === '') base = 'lista';
  if (taken.indexOf(base) < 0) return base;
  for (let n = 2; n < 1000; n++) {
    const c = base + '-' + n;
    if (taken.indexOf(c) < 0) return c;
  }
  return base + '-' + Date.now().toString(36);
}

export function allRefs(draft: DraftConfig): string[] {
  const out: string[] = [];
  for (let i = 0; i < draft.devices.length; i++) for (let j = 0; j < draft.devices[i].lists.length; j++) out.push(draft.devices[i].lists[j].ref);
  return out;
}

/* ───────────────────────── Conflictos ───────────────────────── */

/** Texto canónico para comparar (ignora espacios y orden de formato si es JSON; si no, el texto recortado). */
export function canonicalText(text: string | null): string {
  const t = (text || '').replace(/^﻿/, '').trim();
  if (t === '') return '';
  try {
    return JSON.stringify(JSON.parse(t));
  } catch (_e) {
    return t;
  }
}

/** true si el archivo de GitHub ya no es el que se cargó (otra persona u otro ordenador lo ha cambiado). */
export function hasConflict(loadedText: string | null, freshText: string | null): boolean {
  return canonicalText(loadedText) !== canonicalText(freshText);
}

/* ───────────────────────── Cliente de la API de GitHub ───────────────────────── */

export interface HttpRequest {
  method: 'GET' | 'PATCH';
  url: string;
  headers: { [k: string]: string };
  body?: string;
}
export interface HttpResponse {
  status: number;
  /** Nombres en minúsculas. */
  headers: { [k: string]: string };
  body: string;
}
export type Transport = (req: HttpRequest) => Promise<HttpResponse>;

/** El token solo puede ir a https://api.github.com/. */
export function assertGithubApi(url: string): void {
  if (typeof url !== 'string' || url.indexOf(GITHUB_API + '/') !== 0 || /[\\@\s]/.test(url.slice(GITHUB_API.length))) {
    throw new Error('Dirección no permitida: el token solo se envía a ' + GITHUB_API + '.');
  }
}

/** Transporte real (fetch). Sin cookies, sin referrer y sin seguir redirecciones. */
export const fetchTransport: Transport = (req) => {
  assertGithubApi(req.url);
  const init: RequestInit = { method: req.method, headers: req.headers, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' };
  if (req.body !== undefined) init.body = req.body;
  return fetch(req.url, init).then((res) =>
    res.text().then((body) => {
      const headers: { [k: string]: string } = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      return { status: res.status, headers, body };
    }),
  );
};

export type ErrKind = 'auth' | 'scope' | 'notfound' | 'network' | 'rate' | 'format' | 'other';
export type ApiResult<T> = { ok: true; value: T } | { ok: false; kind: ErrKind; error: string };

export interface GistInfo {
  id: string;
  owner: string;
  /** Texto de GIST_FILE, o null si el archivo aún no existe en el Gist. */
  fileText: string | null;
  /** Permisos del token si GitHub los informa (tokens clásicos); null si no. */
  scopes: string[] | null;
  updatedAt: string;
}

function authHeaders(token: string, json: boolean): { [k: string]: string } {
  const h: { [k: string]: string } = { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token, 'X-GitHub-Api-Version': '2022-11-28' };
  if (json) h['Content-Type'] = 'application/json';
  return h;
}

function apiMessage(body: string): string {
  try {
    const o = JSON.parse(body) as { message?: unknown };
    return o && typeof o.message === 'string' ? o.message : '';
  } catch (_e) {
    return '';
  }
}

function resetText(headers: { [k: string]: string }): string {
  const r = Number(headers['x-ratelimit-reset']);
  if (!isFinite(r) || r <= 0) return ' Espera unos minutos y vuelve a intentarlo.';
  const mins = Math.max(1, Math.ceil((r * 1000 - Date.now()) / 60000));
  return ' Vuelve a intentarlo en unos ' + mins + ' min.';
}

/** Traduce un error HTTP de la API a un mensaje claro. `writing` = al guardar. */
export function describeApiError(res: HttpResponse, writing: boolean): { kind: ErrKind; error: string } {
  const msg = apiMessage(res.body);
  const s = res.status;
  if (s === 429 || (s === 403 && (res.headers['x-ratelimit-remaining'] === '0' || /rate limit/i.test(msg)))) {
    return { kind: 'rate', error: 'GitHub ha limitado las peticiones (demasiadas en poco tiempo).' + resetText(res.headers) };
  }
  if (s === 401) return { kind: 'auth', error: 'GitHub no acepta el token: es incorrecto, ha caducado o se ha revocado. Crea uno nuevo con el permiso «gist».' };
  if (s === 403 || (s === 404 && writing)) {
    return { kind: 'scope', error: 'El token no tiene permiso para modificar este Gist. Comprueba que es un token clásico con el permiso «gist» y que el Gist es tuyo.' };
  }
  if (s === 404) return { kind: 'notfound', error: 'No encuentro ese Gist. Revisa el id o el enlace (y que no lo hayas borrado).' };
  if (s === 422) return { kind: 'other', error: 'GitHub no ha aceptado el contenido' + (msg ? ' («' + msg + '»)' : '') + '.' };
  if (s >= 500) return { kind: 'other', error: 'GitHub tiene problemas ahora mismo (error ' + s + '). Inténtalo de nuevo en un rato.' };
  return { kind: 'other', error: 'GitHub ha respondido con el error ' + s + (msg ? ' («' + msg + '»)' : '') + '.' };
}

const MSG_NETWORK = 'No se puede conectar con GitHub: revisa tu conexión a internet (o si algún bloqueador impide llegar a api.github.com).';

function send(transport: Transport, req: HttpRequest): Promise<{ ok: true; res: HttpResponse } | { ok: false; kind: ErrKind; error: string }> {
  let p: Promise<HttpResponse>;
  try {
    p = transport(req);
  } catch (_e) {
    p = Promise.reject(new Error('transporte'));
  }
  return p.then(
    (res) => ({ ok: true as const, res }),
    () => ({ ok: false as const, kind: 'network' as ErrKind, error: MSG_NETWORK }),
  );
}

function parseScopes(headers: { [k: string]: string }): string[] | null {
  const v = headers['x-oauth-scopes'];
  if (typeof v !== 'string') return null;
  const list = v.split(',').map((x) => x.trim()).filter((x) => x !== '');
  // Los tokens «fine-grained» (github_pat_…) devuelven la cabecera vacía: no se puede saber el permiso aquí;
  // si no puede escribir en Gists, el guardado (PATCH) dará el error.
  return list.length ? list : null;
}

/** GET /gists/{id}: valida a la vez el token, el permiso y el Gist, y devuelve el contenido del archivo. */
export function loadGist(transport: Transport, token: string, id: string, file: string = GIST_FILE): Promise<ApiResult<GistInfo>> {
  return send(transport, { method: 'GET', url: GITHUB_API + '/gists/' + id, headers: authHeaders(token, false) }).then((r): ApiResult<GistInfo> => {
    if (!r.ok) return r;
    const res = r.res;
    if (res.status < 200 || res.status >= 300) {
      const e = describeApiError(res, false);
      return { ok: false, kind: e.kind, error: e.error };
    }
    let data: unknown;
    try {
      data = JSON.parse(res.body);
    } catch (_e) {
      return { ok: false, kind: 'format', error: 'GitHub ha respondido con algo inesperado. Inténtalo de nuevo.' };
    }
    if (!isObj(data)) return { ok: false, kind: 'format', error: 'GitHub ha respondido con algo inesperado. Inténtalo de nuevo.' };
    const scopes = parseScopes(res.headers);
    if (scopes && scopes.indexOf('gist') < 0) {
      return { ok: false, kind: 'scope', error: 'El token es válido pero no tiene el permiso «gist». Crea otro marcando solo «gist».' };
    }
    const ownerObj = ownKey(data, 'owner');
    const owner = isObj(ownerObj) && typeof ownerObj.login === 'string' ? ownerObj.login : '';
    if (!/^[A-Za-z0-9-]{1,39}$/.test(owner)) return { ok: false, kind: 'format', error: 'No se ha podido saber a qué usuario pertenece el Gist.' };
    const files = ownKey(data, 'files');
    let fileText: string | null = null;
    if (isObj(files)) {
      const f = ownKey(files, file);
      if (isObj(f)) {
        if (f.truncated === true || typeof f.content !== 'string') return { ok: false, kind: 'format', error: 'El archivo «' + file + '» del Gist es demasiado grande para este panel.' };
        fileText = f.content;
      }
    }
    return { ok: true, value: { id, owner, fileText, scopes, updatedAt: typeof data.updated_at === 'string' ? data.updated_at : '' } };
  });
}

/** PATCH /gists/{id}: escribe el archivo (lo crea si no existía). Solo toca ese archivo. */
export function saveGist(transport: Transport, token: string, id: string, text: string, file: string = GIST_FILE): Promise<ApiResult<{ updatedAt: string }>> {
  const files: { [k: string]: { content: string } } = {};
  files[file] = { content: text };
  return send(transport, { method: 'PATCH', url: GITHUB_API + '/gists/' + id, headers: authHeaders(token, true), body: JSON.stringify({ files }) }).then((r): ApiResult<{ updatedAt: string }> => {
    if (!r.ok) return r;
    const res = r.res;
    if (res.status < 200 || res.status >= 300) {
      const e = describeApiError(res, true);
      return { ok: false, kind: e.kind, error: e.error };
    }
    let updatedAt = '';
    try {
      const o = JSON.parse(res.body) as { updated_at?: unknown };
      if (o && typeof o.updated_at === 'string') updatedAt = o.updated_at;
    } catch (_e) {
      /* la respuesta no se necesita */
    }
    return { ok: true, value: { updatedAt } };
  });
}
