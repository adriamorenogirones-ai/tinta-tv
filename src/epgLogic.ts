/**
 * Lógica pura de la guía EPG (sin DOM ni IndexedDB, probada con vitest): fechas XMLTV, ventana ayer-hoy-mañana,
 * ahora/después, formatos y textos.
 */
import type { EpgProgramme } from './types';

/** Normaliza un tvg-id para comparar: sin espacios y en minúsculas. */
export function normalizeTvgId(id: string | null | undefined): string {
  return (id || '').replace(/\s+/g, '').toLowerCase();
}

/**
 * Fecha XMLTV `YYYYMMDDHHMMSS ±HHMM` → epoch ms. Admite formas parciales (`YYYYMMDD`, `YYYYMMDDHHMM`),
 * zona con o sin espacio, `Z` y la ausencia de zona (según la especificación XMLTV se interpreta como UTC).
 * Devuelve null si no es una fecha válida.
 */
export function parseXmltvDate(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = /^\s*(\d{4})(\d{2})(\d{2})(?:(\d{2})(?:(\d{2})(\d{2})?)?)?(?:\.\d+)?\s*(?:(Z)|([+-])(\d{2}):?(\d{2}))?\s*$/i.exec(raw);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = m[4] !== undefined ? Number(m[4]) : 0;
  const min = m[5] !== undefined ? Number(m[5]) : 0;
  const sec = m[6] !== undefined ? Number(m[6]) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || min > 59 || sec > 59) return null;
  const t = Date.UTC(year, month - 1, day, hour, min, sec);
  const chk = new Date(t);
  // Date.UTC desborda (31 de febrero): rechazarlo.
  if (chk.getUTCMonth() !== month - 1 || chk.getUTCDate() !== day) return null;
  let offsetMin = 0;
  if (m[8]) {
    const oh = Number(m[9]);
    const om = Number(m[10]);
    if (oh > 14 || om > 59) return null;
    offsetMin = (oh * 60 + om) * (m[8] === '-' ? -1 : 1);
  }
  return t - offsetMin * 60000;
}

export interface EpgWindow {
  start: number;
  end: number;
}

/**
 * Ventana de conservación: desde las 00:00 locales de ayer hasta las 00:00 locales de pasado mañana
 * (ayer, hoy y mañana). Se construye con el calendario local, así que los cambios de hora (23 h / 25 h) cuadran.
 */
export function epgWindow(now: number): EpgWindow {
  const d = new Date(now);
  const y = d.getFullYear();
  const mo = d.getMonth();
  const da = d.getDate();
  return { start: new Date(y, mo, da - 1, 0, 0, 0, 0).getTime(), end: new Date(y, mo, da + 2, 0, 0, 0, 0).getTime() };
}

/** true si el programa [start, stop) solapa la ventana. */
export function overlapsWindow(start: number, stop: number, win: EpgWindow): boolean {
  return stop > win.start && start < win.end;
}

export interface RawProgramme {
  start: number;
  /** null/NaN = el origen no trae `stop`. */
  stop: number | null;
}

/**
 * Rellena los `stop` ausentes de UN canal con el `start` del siguiente programa. Ordena por inicio y devuelve
 * solo los programas con duración válida (el último sin `stop` y sin sucesor se descarta: no se inventa su duración).
 */
export function fillMissingStops<T extends RawProgramme>(list: T[]): Array<T & { stop: number }> {
  const sorted = list.slice().sort((a, b) => a.start - b.start);
  const out: Array<T & { stop: number }> = [];
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    let stop = p.stop;
    if (stop === null || stop === undefined || !isFinite(stop) || stop <= p.start) {
      stop = null;
      for (let j = i + 1; j < sorted.length; j++) {
        if (sorted[j].start > p.start) {
          stop = sorted[j].start;
          break;
        }
      }
    }
    if (stop === null) continue;
    if (stop > p.start) {
      p.stop = stop;
      out.push(p as T & { stop: number });
    }
  }
  return out;
}

export interface NowNext {
  now: EpgProgramme | null;
  next: EpgProgramme | null;
}

/** Programa en emisión (`start <= now < stop`) y el siguiente que empieza después. Acepta la lista sin ordenar. */
export function findNowNext(programmes: EpgProgramme[], now: number): NowNext {
  let cur: EpgProgramme | null = null;
  for (let i = 0; i < programmes.length; i++) {
    const p = programmes[i];
    if (p.start <= now && now < p.stop && (cur === null || p.start > cur.start)) cur = p;
  }
  let next: EpgProgramme | null = null;
  for (let i = 0; i < programmes.length; i++) {
    const p = programmes[i];
    if (p.start > now && (cur === null || p.start >= cur.stop) && (next === null || p.start < next.start)) next = p;
  }
  return { now: cur, next };
}

function two(n: number): string {
  return (n < 10 ? '0' : '') + n;
}

/** HH:MM en hora local. */
export function formatHm(ms: number): string {
  const d = new Date(ms);
  return two(d.getHours()) + ':' + two(d.getMinutes());
}

/** `21:00–22:00` (guion largo). */
export function formatRange(start: number, stop: number): string {
  return formatHm(start) + '–' + formatHm(stop);
}

/** 0..1 de lo que lleva emitido el programa. */
export function progressFraction(p: EpgProgramme, now: number): number {
  const len = p.stop - p.start;
  if (len <= 0) return 0;
  return Math.max(0, Math.min(1, (now - p.start) / len));
}

/** `Ahora: Título 21:00–22:00 · Después: Otro 22:00–23:30`. Cadena vacía si no hay nada. */
export function nowNextText(nn: NowNext): string {
  const parts: string[] = [];
  if (nn.now) parts.push('Ahora: ' + nn.now.title + ' ' + formatRange(nn.now.start, nn.now.stop));
  if (nn.next) parts.push('Después: ' + nn.next.title + ' ' + formatRange(nn.next.start, nn.next.stop));
  return parts.join(' · ');
}

/** `1 canal con guía` / `12 canales con guía`; sin guía cargada: `Sin guía todavía`. */
export function indicatorText(count: number, loaded: boolean): string {
  if (!loaded) return 'Sin guía todavía';
  const n = String(count).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return n + ' ' + (count === 1 ? 'canal' : 'canales') + ' con guía';
}

/** Clave de caché por minuto. */
export function minuteOf(ms: number): number {
  return Math.floor(ms / 60000);
}

export interface GuideDay {
  /** Días respecto a hoy: -1 ayer, 0 hoy, 1 mañana. */
  offset: number;
  start: number;
  items: EpgProgramme[];
}

/** Programas de un canal repartidos por día (ayer, hoy y mañana); un día sin programas no sale. El que cruza la medianoche va en los dos. */
export function guideDays(programmes: EpgProgramme[], now: number): GuideDay[] {
  const d = new Date(now);
  const at = (n: number): number => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
  const out: GuideDay[] = [];
  for (let o = -1; o <= 1; o++) {
    const start = at(o);
    const end = at(o + 1);
    const items = programmes.filter((p) => p.start < end && p.stop > start);
    if (items.length > 0) out.push({ offset: o, start, items });
  }
  return out;
}
