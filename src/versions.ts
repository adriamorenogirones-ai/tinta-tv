/**
 * Versiones de un mismo canal («DAZN LaLiga SD», «DAZN LaLiga HD», «DAZN LaLiga HD (BK-1)»…): lógica pura.
 *   - versionKey: qué canales son EL MISMO canal. Ante la duda, distintos: nunca se salta a otro canal.
 *   - Historial por versión (lo que se aprende viendo la tele y con «Comprobar versiones») y clasificación.
 *   - createSwitchSession: cuándo cambiar de versión. Solo si la actual está rota, cada versión una sola vez.
 */
import { guideNameKey } from './epgAuto';
import type { Channel } from './types';

/* ───────────────────────── Qué es el mismo canal ───────────────────────── */

const NOISE = '(?:u?f?hd|sd|4k|8k|uhd|fhd|hdr(?:10)?|hevc|h\\.?26[45]|x26[45]|\\d{3,4}[pi]|[2456]0 ?fps|raw|low|vip|bk[ -]?\\d*|back-?up ?\\d*|live-?e?ve+nts?|solo[- ]eventos?)';
const NOISE_ONLY = new RegExp('^(?:\\s*' + NOISE + '\\s*)+$');
const TRAILING = new RegExp('\\s+(?:raw|low|bk[ -]?\\d*|back-?up ?\\d*)(?=\\s|$)', 'g');
const SEPARATOR = /^[^a-z0-9]*#{2,}/i;

/** Clave de «mismo canal». '' = separador o nombre sin letras. */
export function versionKey(name: string): string {
  if (SEPARATOR.test(name)) return '';
  let s = name || '';
  if (typeof s.normalize === 'function') s = s.normalize('NFKD');
  s = s.toLowerCase().replace(/[\u0300-\u036f]/g, '');
  // Un paréntesis solo se ignora si habla de calidad o de copia; si dice otra cosa («Premier League»), distingue.
  s = s.replace(/\[([^\]]*)\]|\(([^)]*)\)/g, (_all, a: string, b: string) => {
    const t = a !== undefined ? a : b;
    return NOISE_ONLY.test(t) ? ' ' : ' ' + t + ' ';
  });
  return guideNameKey(s.replace(TRAILING, ' '));
}

/** Etiqueta corta para distinguir una versión de otra: «HD», «HEVC», «HD copia 1»… */
export function versionLabel(name: string): string {
  let s = name || '';
  if (typeof s.normalize === 'function') s = s.normalize('NFKD');
  s = s.toLowerCase();
  const out: string[] = [];
  if (/\b(?:uhd|4k|2160p?)\b/.test(s)) out.push('UHD');
  else if (/\b(?:fhd|1080[pi]?)\b/.test(s)) out.push('FHD');
  else if (/\b(?:hd|720p?)\b/.test(s)) out.push('HD');
  else if (/\b(?:sd|low)\b/.test(s)) out.push('SD');
  if (/\bhevc\b|\b[hx]\.?265\b/.test(s)) out.push('HEVC');
  if (/\braw\b/.test(s)) out.push('RAW');
  const bk = /\bb(?:k|ack-?up)[ -]?(\d*)/.exec(s);
  if (bk) out.push('copia' + (bk[1] ? ' ' + bk[1] : ''));
  return out.join(' ') || 'Normal';
}

/** Versiones del canal (él incluido), en el orden de la lista. Al menos [ch]. */
export function versionsOf(ch: Channel, all: Channel[]): Channel[] {
  const k = versionKey(ch.name);
  const out: Channel[] = [];
  let found = false;
  if (k.length >= 2) {
    for (let i = 0; i < all.length; i++) {
      if (all[i].listId !== ch.listId || versionKey(all[i].name) !== k) continue;
      if (all[i].url === ch.url) found = true;
      out.push(all[i]);
    }
  }
  if (!found) out.unshift(ch);
  return out;
}

/* ───────────────────────── Historial ───────────────────────── */

export interface VersionStats {
  /** Veces que dio imagen y veces que no. */
  ok: number;
  bad: number;
  /** Cortes de imagen y minutos vistos. */
  cuts: number;
  min: number;
  /** ms hasta la primera imagen (media móvil). */
  start: number;
  /** Altura de la imagen en píxeles (0 = no se sabe). */
  height: number;
  /** Velocidad de descarga respecto a la necesaria (2 = llega el doble de rápido; 0 = no se sabe). */
  speed: number;
  /** Resultado y momento del último intento. */
  lastOk: boolean;
  at: number;
}

export type StatsMap = { [id: string]: VersionStats };

export const EMPTY_STATS: VersionStats = { ok: 0, bad: 0, cuts: 0, min: 0, start: 0, height: 0, speed: 0, lastOk: false, at: 0 };
/** Al pasar de aquí se reducen los contadores a la mitad: lo reciente pesa más. */
const DECAY_AT = 12;
const DECAY_MIN = 600;
export const MAX_STATS = 600;
/** Un fallo reciente pesa mucho; pasado este tiempo, el canal puede haberse arreglado. */
export const RECENT_FAIL_MS = 6 * 3600000;

/** Identificador de una versión sin guardar su dirección (lleva usuario y contraseña). */
export function statsId(url: string): string {
  let a = 5381;
  let b = 52711;
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    a = ((a * 33) ^ c) >>> 0;
    b = ((b * 31) ^ c) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}

export type StatsEvent =
  | { type: 'ok'; startMs: number; height?: number }
  | { type: 'bad' }
  | { type: 'watched'; minutes: number; cuts: number; speed?: number; height?: number };

export function applyEvent(prev: VersionStats | undefined, ev: StatsEvent, now: number): VersionStats {
  const s: VersionStats = { ...EMPTY_STATS, ...(prev || {}) };
  if (ev.type === 'ok') {
    s.start = s.start > 0 ? Math.round(s.start * 0.6 + ev.startMs * 0.4) : Math.round(ev.startMs);
    s.ok++;
    s.lastOk = true;
    s.at = now;
  } else if (ev.type === 'bad') {
    s.bad++;
    s.lastOk = false;
    s.at = now;
  } else {
    s.min += ev.minutes;
    s.cuts += ev.cuts;
    if (ev.speed) s.speed = s.speed > 0 ? s.speed * 0.5 + ev.speed * 0.5 : ev.speed;
  }
  if (ev.type !== 'bad' && ev.height) s.height = ev.height;
  if (s.ok + s.bad > DECAY_AT) {
    s.ok /= 2;
    s.bad /= 2;
  }
  if (s.min > DECAY_MIN) {
    s.min /= 2;
    s.cuts /= 2;
  }
  return s;
}

/** Quita lo más antiguo si hay demasiadas versiones apuntadas. */
export function pruneStats(map: StatsMap, max: number = MAX_STATS): StatsMap {
  const ids = Object.keys(map);
  if (ids.length <= max) return map;
  ids.sort((x, y) => map[y].at - map[x].at);
  const out: StatsMap = {};
  for (let i = 0; i < max; i++) out[ids[i]] = map[ids[i]];
  return out;
}

/* ───────────────────────── Clasificación ───────────────────────── */

export type Verdict = 'good' | 'fair' | 'bad' | 'unknown';

export function verdictOf(s: VersionStats | undefined): Verdict {
  if (!s || s.ok + s.bad === 0) return 'unknown';
  if (!s.lastOk) return 'bad';
  const perHour = s.min >= 1 ? s.cuts / (s.min / 60) : 0;
  // Con pocos minutos vistos un solo corte no dice nada: hacen falta dos.
  if ((s.cuts >= 2 && perHour > 4) || (s.speed > 0 && s.speed < 1.3) || s.bad > s.ok) return 'fair';
  return 'good';
}

/** Puntos: primero que funcione y no se corte; la calidad de imagen solo desempata entre las que van bien. */
export function scoreOf(s: VersionStats | undefined, now: number): number {
  if (!s || s.ok + s.bad === 0) return 50;
  let p = (100 * (s.ok + 1)) / (s.ok + s.bad + 2);
  if (s.min >= 1) p -= Math.min(40, (s.cuts / Math.max(s.min / 60, 0.25)) * 4);
  if (s.speed > 0 && s.speed < 1.3) p -= 25;
  else if (s.speed > 0 && s.speed < 2) p -= 8;
  if (s.height > 0) p += Math.min(10, s.height / 216);
  p -= Math.min(6, s.start / 2000);
  if (!s.lastOk) p -= now - s.at < RECENT_FAIL_MS ? 60 : 20;
  return p;
}

/** De mejor a peor. A igualdad, el orden de la lista. */
export function rankVersions(list: Channel[], stats: StatsMap, now: number): Channel[] {
  return list
    .map((c, i) => ({ c, i, p: scoreOf(stats[statsId(c.url)], now) }))
    .sort((a, b) => b.p - a.p || a.i - b.i)
    .map((x) => x.c);
}

/* ───────────────────────── Cuándo cambiar ───────────────────────── */

export const FREEZE_LIMIT = 3;
export const FREEZE_WINDOW_MS = 5 * 60000;
/** Tanto tiempo sin un corte: lo ocurrido antes ya no cuenta y se pueden volver a probar las demás. */
export const CALM_RESET_MS = 20 * 60000;

export type SwitchAction =
  | { type: 'none' }
  /** Probar esta versión del mismo canal. */
  | { type: 'jump'; to: Channel; reason: 'dead' | 'freezing' }
  /** Las demás no dan imagen: volver a la que se cortaba, que al menos se ve. */
  | { type: 'return'; to: Channel }
  /** Ninguna funciona: parar y decirlo. */
  | { type: 'give-up'; tried: number; reason: 'dead' | 'freezing' };

export interface SwitchSession {
  current(): Channel;
  /** El reproductor se ha rendido con la versión actual (ya ha hecho sus reintentos). */
  onDead(now: number): SwitchAction;
  /** Un corte de imagen con la emisión en marcha. */
  onFreeze(now: number): SwitchAction;
  onPlaying(): void;
}

export function createSwitchSession(start: Channel, rank: (tried: Channel[]) => Channel[]): SwitchSession {
  let cur = start;
  let tried: Channel[] = [start];
  let freezes: number[] = [];
  let lastFreeze = 0;
  /** Versiones que llegaron a verse en esta sesión: a ellas se puede volver. */
  let watched: Channel[] = [];
  let finished = false;

  function has(list: Channel[], c: Channel): boolean {
    for (let i = 0; i < list.length; i++) if (list[i].url === c.url) return true;
    return false;
  }
  function next(reason: 'dead' | 'freezing'): SwitchAction {
    const rest = finished ? [] : rank(tried).filter((c) => !has(tried, c));
    if (rest.length > 0) {
      cur = rest[0];
      tried.push(cur);
      freezes = [];
      return { type: 'jump', to: cur, reason };
    }
    const already = finished;
    finished = true;
    freezes = [];
    if (reason === 'dead' && !already) {
      const back = watched.filter((c) => c.url !== cur.url);
      if (back.length > 0) {
        cur = back[0];
        return { type: 'return', to: cur };
      }
    }
    if (reason === 'freezing' && already) return { type: 'none' };
    return { type: 'give-up', tried: tried.length, reason };
  }

  return {
    current: () => cur,
    onDead: () => next('dead'),
    onFreeze(now: number): SwitchAction {
      if (lastFreeze > 0 && now - lastFreeze > CALM_RESET_MS) {
        tried = [cur];
        finished = false;
        freezes = [];
      }
      lastFreeze = now;
      freezes = freezes.filter((t) => now - t < FREEZE_WINDOW_MS);
      freezes.push(now);
      return freezes.length >= FREEZE_LIMIT ? next('freezing') : { type: 'none' };
    },
    onPlaying(): void {
      if (!has(watched, cur)) watched = watched.concat([cur]);
    },
  };
}
