/**
 * Lógica pura de la interfaz de TV (sin DOM, probada con vitest): fecha de la pantalla de inicio, "actualizada hace",
 * filtro de categorías, textos ahora/siguiente con progreso y salto por número de canal con el teclado numérico.
 */
import { formatRange, progressFraction } from './epgLogic';
import type { NowNext } from './epgLogic';

const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

function two(n: number): string {
  return (n < 10 ? '0' : '') + n;
}

/** `14:05 · miércoles 2 dic` (hora y fecha locales). */
export function formatHomeDate(d: Date): string {
  return two(d.getHours()) + ':' + two(d.getMinutes()) + ' · ' + DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()];
}

/** `Actualizada hace 5 min`. Cadena vacía si no hay dato fiable (0, futuro o no numérico). */
export function updatedAgoText(updatedAt: number, now: number): string {
  if (!isFinite(updatedAt) || updatedAt <= 0 || updatedAt > now + 60000) return '';
  const min = Math.floor((now - updatedAt) / 60000);
  if (min < 1) return 'Actualizada hace un momento';
  if (min < 60) return 'Actualizada hace ' + min + ' min';
  const h = Math.floor(min / 60);
  if (h < 24) return 'Actualizada hace ' + h + (h === 1 ? ' hora' : ' horas');
  const d = Math.floor(h / 24);
  return 'Actualizada hace ' + d + (d === 1 ? ' día' : ' días');
}

/** Minúsculas y sin acentos (misma idea que la búsqueda de canales). */
export function fold(s: string): string {
  let t = s.toLowerCase();
  try {
    t = t.normalize('NFD').replace(/[̀-ͯ]/g, '');
  } catch (_e) {
    /* WebView sin normalize: se compara tal cual */
  }
  return t;
}

/** Filtra las categorías por su etiqueta (todos los términos, sin acentos ni mayúsculas). Consulta vacía = todas. */
export function filterCategories<T extends { label: string }>(items: T[], query: string): T[] {
  const terms = fold(query).split(/\s+/).filter((x) => x !== '');
  if (terms.length === 0) return items;
  const out: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const label = fold(items[i].label);
    let ok = true;
    for (let k = 0; k < terms.length && ok; k++) if (label.indexOf(terms[k]) < 0) ok = false;
    if (ok) out.push(items[i]);
  }
  return out;
}

/** Línea de fila de canal: `Ahora: Título` o null si la guía no dice nada. */
export function nowLineText(nn: NowNext): string | null {
  return nn.now ? 'Ahora: ' + nn.now.title : null;
}

export interface BandInfo {
  hasGuide: boolean;
  nowTitle: string;
  nowRange: string;
  /** 0-100 entero. */
  pct: number;
  nextTitle: string;
  nextRange: string;
}

/** Datos de la banda informativa del reproductor y del panel de vista previa. */
export function describeNowNext(nn: NowNext, at: number): BandInfo {
  const now = nn.now;
  const next = nn.next;
  return {
    hasGuide: !!(now || next),
    nowTitle: now ? now.title : '',
    nowRange: now ? formatRange(now.start, now.stop) : '',
    pct: now ? Math.round(progressFraction(now, at) * 100) : 0,
    nextTitle: next ? next.title : '',
    nextRange: next ? formatRange(next.start, next.stop) : '',
  };
}

/** Máximo de cifras del número de canal tecleado. */
export const MAX_DIGITS = 4;

/** Añade una cifra al número tecleado: ignora lo que no sea 0-9, el cero inicial y las cifras de más. */
export function appendDigit(buf: string, key: string): string {
  if (key.length !== 1 || key < '0' || key > '9') return buf;
  if (buf === '' && key === '0') return buf;
  if (buf.length >= MAX_DIGITS) return buf;
  return buf + key;
}

/** Índice (base 0) del canal con ese número (base 1) en una lista de `count` canales; -1 si no existe. */
export function channelIndexForNumber(buf: string, count: number): number {
  if (!/^[1-9][0-9]{0,3}$/.test(buf)) return -1;
  const n = parseInt(buf, 10);
  return n >= 1 && n <= count ? n - 1 : -1;
}

/** Cifra de una tecla del teclado numérico ('0'-'9', también el bloque numérico por keyCode) o null. */
export function digitOfKey(ev: { key?: string; keyCode?: number }): string | null {
  const k = ev.key;
  if (typeof k === 'string' && k.length === 1) return k >= '0' && k <= '9' ? k : null;
  const c = ev.keyCode || 0;
  if (c >= 48 && c <= 57) return String(c - 48);
  if (c >= 96 && c <= 105) return String(c - 96);
  return null;
}
