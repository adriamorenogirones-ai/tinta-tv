/**
 * Actualización automática de las listas: una vez al día, al abrir la app o mientras sigue abierta. Los favoritos y los
 * recientes se conservan aunque el proveedor cambie las direcciones (relink.ts). También sabe cuándo caduca la cuenta.
 */
import { fetchXtreamAccount, refreshList } from './importers';
import { getActiveId, getLists, refreshedList, subscribeState } from './state';
import { getSettings, subscribe as subscribeSettings } from './settings';
import { isImportError } from './types';
import type { Playlist } from './types';

/** Algo menos de un día: quien abre la app siempre a la misma hora también la actualiza a diario. */
export const LIST_REFRESH_MS = 20 * 3600000;
export const LIST_RETRY_MS = 2 * 3600000;
const FIRST_DELAY_MS = 5000;
const CHECK_MS = 15 * 60000;
/** Días antes del final de la suscripción en que se avisa. */
export const EXPIRY_WARN_DAYS = 15;
const DAY = 86400000;

export function canAutoRefresh(p: Playlist): boolean {
  return !p.isDemo && ((p.kind === 'xtream' && !!p.xtream) || (p.kind === 'url' && !!p.sourceUrl));
}

export function listDue(p: Playlist, now: number, lastFailAt: number): boolean {
  if (!canAutoRefresh(p)) return false;
  if (lastFailAt > 0 && now >= lastFailAt && now - lastFailAt < LIST_RETRY_MS) return false;
  // Las listas añadidas antes de que existiera este dato se actualizan ya, para saber cuándo caducan.
  if (p.kind === 'xtream' && !p.account) return true;
  const age = now - p.updatedAt;
  return age < 0 || age >= LIST_REFRESH_MS;
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export function shortDate(ms: number): string {
  const d = new Date(ms);
  return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
}

/** Aviso de caducidad para el inicio ('' = nada que avisar). */
export function expiryNotice(p: Playlist | null, now: number): string {
  const at = p && p.account ? p.account.expiresAt : 0;
  if (!p || at <= 0) return '';
  if (at <= now) return 'La suscripción de «' + p.name + '» caducó el ' + shortDate(at) + '.';
  const days = Math.ceil((at - now) / DAY);
  if (days > EXPIRY_WARN_DAYS) return '';
  return 'La suscripción de «' + p.name + '» caduca ' + (days <= 1 ? 'en menos de un día' : 'en ' + days + ' días') + ' (' + shortDate(at) + ').';
}

/* ───────────────────────── En marcha ───────────────────────── */

const failAt: { [id: string]: number } = {};
const problems: { [id: string]: string } = {};
const listeners: Array<() => void> = [];
let running = false;
let timer = 0;

export function subscribeListAuto(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}
function notify(): void {
  listeners.slice().forEach((fn) => fn());
}

/** Por qué no se ha podido actualizar sola una lista ('' = todo bien). */
export function listProblem(id: string): string {
  return problems[id] || '';
}

/** true si la cuenta ya está usando todas sus conexiones. Sin respuesta clara, false. */
export function accountInUse(p: Playlist): Promise<boolean> {
  const full = (): Promise<boolean> =>
    fetchXtreamAccount(p).then(
      (a) => !!a && a.maxConnections > 0 && a.activeConnections >= a.maxConnections,
      () => false,
    );
  // El servidor tarda unos segundos en soltar nuestra propia conexión: se confirma con una segunda consulta.
  return full().then((yes) => (yes ? new Promise<boolean>((resolve) => window.setTimeout(() => full().then(resolve), 4000)) : false));
}

async function check(): Promise<void> {
  if (running || !getSettings().autoLists || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  running = true;
  try {
    // La lista activa primero.
    const lists = getLists()
      .slice()
      .sort((a, b) => (a.id === getActiveId() ? -1 : 0) - (b.id === getActiveId() ? -1 : 0));
    for (let i = 0; i < lists.length; i++) {
      const p = lists[i];
      if (!listDue(p, Date.now(), failAt[p.id] || 0)) continue;
      try {
        const r = await refreshList(p, { guardShrink: true });
        delete failAt[p.id];
        delete problems[p.id];
        await refreshedList(r.playlist, r.unchanged === true);
      } catch (e) {
        failAt[p.id] = Date.now();
        problems[p.id] = isImportError(e) ? e.message : 'No se ha podido actualizar.';
      }
      notify();
    }
  } finally {
    running = false;
  }
}

function schedule(ms: number): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    void check().then(
      () => schedule(CHECK_MS),
      () => schedule(CHECK_MS),
    );
  }, ms);
}

let started = false;
/** Lo llama main.ts una vez cargadas las listas. */
export function startListAuto(): void {
  if (started) return;
  started = true;
  schedule(FIRST_DELAY_MS);
  subscribeState((ev) => {
    if (ev === 'lists' && !running) schedule(FIRST_DELAY_MS);
  });
  subscribeSettings((s, prev) => {
    if (s.autoLists && !prev.autoLists) schedule(0);
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) schedule(FIRST_DELAY_MS);
  });
}
