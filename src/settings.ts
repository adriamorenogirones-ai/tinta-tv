/** Ajustes ligeros en localStorage: carga con saneado campo a campo, guardado tolerante a fallos y suscripción. */
import { DEFAULT_SETTINGS } from './types';
import type { LastChannel, Settings } from './types';

export const SETTINGS_KEY = 'canal.settings.v1';

const MODES = ['auto', 'tv', 'mobile'];
const THEMES = ['dark', 'contrast', 'system'];
const FONTS = ['normal', 'large'];
const SORTS = ['name', 'group', 'recent'];
const ASPECTS = ['fit', 'fill', '16:9'];

const MAX_URL = 2000;
const MAX_NAME = 300;
const MAX_ID = 200;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pickEnum<T extends string>(v: unknown, allowed: string[], def: T): T {
  return typeof v === 'string' && allowed.indexOf(v) >= 0 ? (v as T) : def;
}

function pickBool(v: unknown, def: boolean): boolean {
  return typeof v === 'boolean' ? v : def;
}

function pickNumber(v: unknown, min: number, max: number, def: number, integer: boolean): number {
  if (typeof v !== 'number' || !isFinite(v)) return def;
  let n = integer ? Math.round(v) : v;
  if (n < min) n = min;
  if (n > max) n = max;
  return n;
}

function pickString(v: unknown, max: number, def: string): string {
  if (typeof v !== 'string') return def;
  const s = v.trim();
  return s.length > max ? def : s;
}

/** Lista corta de identificadores simples, sin repetidos. */
function pickIds(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (let i = 0; i < v.length && out.length < 60; i++) {
    const x: unknown = v[i];
    if (typeof x === 'string' && /^[a-z0-9-]{1,30}$/.test(x) && out.indexOf(x) < 0) out.push(x);
  }
  return out;
}

function sanitizeLastChannel(v: unknown): LastChannel | null {
  if (!isRecord(v)) return null;
  const listId = typeof v.listId === 'string' ? v.listId : '';
  const url = typeof v.url === 'string' ? v.url : '';
  const name = typeof v.name === 'string' ? v.name : '';
  if (!listId || listId.length > MAX_ID || !url || url.length > MAX_URL) return null;
  return { listId, url, name: name.length > MAX_NAME ? name.slice(0, MAX_NAME) : name };
}

/** Pura: convierte cualquier valor en unos Settings válidos (campo a campo, con límites). */
export function sanitizeSettings(raw: unknown): Settings {
  const d = DEFAULT_SETTINGS;
  if (!isRecord(raw)) return { ...d, lastChannel: null, sports: [] };
  const active = raw.activeListId;
  return {
    mode: pickEnum(raw.mode, MODES, d.mode),
    theme: pickEnum(raw.theme, THEMES, d.theme),
    fontSize: pickEnum(raw.fontSize, FONTS, d.fontSize),
    autoplayLast: pickBool(raw.autoplayLast, d.autoplayLast),
    retries: pickNumber(raw.retries, 1, 5, d.retries, true),
    timeoutSec: pickNumber(raw.timeoutSec, 5, 30, d.timeoutSec, true),
    sort: pickEnum(raw.sort, SORTS, d.sort),
    publicUrl: pickString(raw.publicUrl, MAX_URL, d.publicUrl),
    volume: pickNumber(raw.volume, 0, 1, d.volume, false),
    muted: pickBool(raw.muted, d.muted),
    aspect: pickEnum(raw.aspect, ASPECTS, d.aspect),
    activeListId: typeof active === 'string' && active.length > 0 && active.length <= MAX_ID ? active : null,
    lastChannel: sanitizeLastChannel(raw.lastChannel),
    remoteUrl: pickString(raw.remoteUrl, MAX_URL, d.remoteUrl),
    remoteIntervalMin: pickNumber(raw.remoteIntervalMin, 15, 360, d.remoteIntervalMin, true),
    remoteConfirm: pickBool(raw.remoteConfirm, d.remoteConfirm),
    autoGuide: pickBool(raw.autoGuide, d.autoGuide),
    autoVersion: pickBool(raw.autoVersion, d.autoVersion),
    autoLists: pickBool(raw.autoLists, d.autoLists),
    sports: pickIds(raw.sports),
    sportsReplays: pickBool(raw.sportsReplays, d.sportsReplays),
  };
}

type Listener = (settings: Settings, previous: Settings) => void;

const listeners: Listener[] = [];
let memoryCopy: string | null = null;
let current: Settings | null = null;

function readStored(): unknown {
  let text: string | null = null;
  try {
    text = localStorage.getItem(SETTINGS_KEY);
  } catch (e) {
    text = memoryCopy;
  }
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

function persist(s: Settings): void {
  const text = JSON.stringify(s);
  memoryCopy = text;
  try {
    localStorage.setItem(SETTINGS_KEY, text);
  } catch (e) {
    /* modo privado o cuota llena: los ajustes siguen vivos en memoria durante la sesión */
  }
}

function same(a: Settings, b: Settings): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function notify(next: Settings, prev: Settings): void {
  const copy = listeners.slice();
  for (let i = 0; i < copy.length; i++) {
    try {
      copy[i](next, prev);
    } catch (e) {
      if (typeof console !== 'undefined') console.error('Error en un suscriptor de ajustes', e);
    }
  }
}

function commit(next: Settings): Settings {
  const prev = getSettings();
  if (same(prev, next)) return prev;
  current = next;
  persist(next);
  notify(next, prev);
  return next;
}

/** Ajustes actuales (objeto inmutable por convención: no lo modifiques, usa updateSettings). */
export function getSettings(): Settings {
  if (!current) current = sanitizeSettings(readStored());
  return current;
}

/** Aplica un cambio parcial, lo sanea, lo guarda y avisa a los suscriptores si algo cambió. */
export function updateSettings(patch: Partial<Settings>): Settings {
  return commit(sanitizeSettings({ ...getSettings(), ...patch }));
}

/** Sustituye todos los ajustes (p. ej. al importar una copia de seguridad). */
export function replaceSettings(raw: unknown): Settings {
  return commit(sanitizeSettings(raw));
}

/** Vuelve a los valores por defecto y borra lo guardado. */
export function resetSettings(): Settings {
  const prev = getSettings();
  const next = sanitizeSettings(null);
  current = next;
  memoryCopy = null;
  try {
    localStorage.removeItem(SETTINGS_KEY);
  } catch (e) {
    /* sin localStorage: nada que borrar */
  }
  if (!same(prev, next)) notify(next, prev);
  return next;
}

/** Se suscribe a cambios; devuelve la función para cancelar. */
export function subscribe(listener: Listener): () => void {
  listeners.push(listener);
  return () => {
    const i = listeners.indexOf(listener);
    if (i >= 0) listeners.splice(i, 1);
  };
}

// Sincroniza con otras pestañas/ventanas que cambien los ajustes.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (ev: StorageEvent) => {
    if (ev.key !== null && ev.key !== SETTINGS_KEY) return;
    const prev = getSettings();
    const next = sanitizeSettings(readStored());
    if (same(prev, next)) return;
    current = next;
    notify(next, prev);
  });
}
