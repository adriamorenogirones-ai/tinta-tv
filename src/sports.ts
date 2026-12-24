/**
 * Deportes de la guía: reconoce los partidos y pruebas, a qué competición pertenecen y cuáles son en directo.
 * Lógica pura. La guía marca los directos con «DIRECTO» delante del título; el resto son repeticiones.
 */
import { fold } from './tvLogic';
import type { EpgProgramme } from './types';

export interface SportDef {
  id: string;
  label: string;
}
export interface SportSection {
  title: string;
  items: SportDef[];
}

export const SPORT_SECTIONS: SportSection[] = [
  {
    title: 'Fútbol',
    items: [
      { id: 'laliga', label: 'LaLiga' },
      { id: 'segunda', label: 'Segunda (Hypermotion)' },
      { id: 'champions', label: 'Champions League' },
      { id: 'europa', label: 'Europa y Conference' },
      { id: 'copa', label: 'Copa del Rey y Supercopa' },
      { id: 'selecciones', label: 'Selecciones' },
      { id: 'premier', label: 'Premier League' },
      { id: 'ligas', label: 'Otras ligas' },
      { id: 'futfem', label: 'Fútbol femenino' },
      { id: 'futbase', label: 'Fútbol base' },
    ],
  },
  {
    title: 'Baloncesto',
    items: [
      { id: 'acb', label: 'Liga Endesa (ACB)' },
      { id: 'euroliga', label: 'Euroliga y EuroCup' },
      { id: 'nba', label: 'NBA' },
      { id: 'basket', label: 'Otro baloncesto' },
    ],
  },
  {
    title: 'Motor',
    items: [
      { id: 'f1', label: 'Fórmula 1' },
      { id: 'motogp', label: 'MotoGP' },
      { id: 'motor', label: 'Otro motor' },
    ],
  },
  {
    title: 'Más deportes',
    items: [
      { id: 'tenis', label: 'Tenis' },
      { id: 'padel', label: 'Pádel' },
      { id: 'ciclismo', label: 'Ciclismo' },
      { id: 'golf', label: 'Golf' },
      { id: 'lucha', label: 'Boxeo y UFC' },
      { id: 'nfl', label: 'NFL' },
      { id: 'rugby', label: 'Rugby' },
      { id: 'sala', label: 'Balonmano y fútbol sala' },
      { id: 'invierno', label: 'Deportes de invierno' },
      { id: 'otros', label: 'Otros deportes' },
    ],
  },
];

const LABELS: { [id: string]: string } = {};
SPORT_SECTIONS.forEach((s) => s.items.forEach((x) => (LABELS[x.id] = x.label)));
export function sportLabel(id: string): string {
  return LABELS[id] || '';
}

/** Competición de un programa a partir de su categoría («Fútbol») y del nombre de la competición, ya sin acentos. */
export function sportIdOf(category: string, comp: string): string {
  const c = fold(category);
  const n = fold(comp);
  if (/futbol sala|futsal|balonmano/.test(c + ' ' + n) || /asobal/.test(n)) return 'sala';
  if (/americano/.test(c) || /\bnfl\b/.test(n)) return 'nfl';
  if (/futbol/.test(c)) {
    if (/futbol 7/.test(c) || /futures|juvenil|youth|sub-?\d\d|cadete|infantil/.test(n)) return 'futbase';
    if (/femenin|\bliga f\b|women|\bf$/.test(n)) return 'futfem';
    if (/hypermotion|segunda/.test(n)) return 'segunda';
    if (/laliga|la liga|primera division/.test(n)) return 'laliga';
    if (/champions|liga de campeones/.test(n)) return 'champions';
    if (/europa league|conference/.test(n)) return 'europa';
    if (/copa del rey|supercopa de espana/.test(n)) return 'copa';
    if (/premier league/.test(n)) return 'premier';
    if (/mundial|copa del mundo|eurocopa|nations|clasificacion|amistosos? internacional|copa america|copa africa/.test(n)) return 'selecciones';
    return 'ligas';
  }
  if (/baloncesto/.test(c)) {
    if (/\bnba\b/.test(n)) return 'nba';
    if (/euroliga femenina|\blf\b|femenin/.test(n)) return 'basket';
    if (/euroliga|eurocup/.test(n)) return 'euroliga';
    if (/endesa|\bacb\b|copa del rey|supercopa/.test(n)) return 'acb';
    return 'basket';
  }
  if (/formula ?1|\bf1\b|formula ?[23]\b|\bf[23]\b/.test(n)) return 'f1';
  if (/moto ?gp|moto ?[23e]\b/.test(n)) return 'motogp';
  if (/motor|motoc|automov|rally/.test(c)) return 'motor';
  if (/tenis/.test(c)) return /mesa/.test(c) ? 'otros' : 'tenis';
  if (/padel/.test(c + ' ' + n)) return 'padel';
  if (/ciclis/.test(c)) return 'ciclismo';
  if (/golf/.test(c)) return 'golf';
  if (/boxeo|lucha|marciales|mma/.test(c) || /\bufc\b/.test(n)) return 'lucha';
  if (/rugby/.test(c)) return 'rugby';
  if (/esqui|snow|biatlon|patinaje|hielo|invierno|curling|bobsleigh|saltos de/.test(c)) return 'invierno';
  return 'otros';
}

export interface SportInfo {
  sport: string;
  /** Partido o prueba: «FC Barcelona - Real Sociedad». */
  title: string;
  /** Competición y jornada: «LaLiga EA Sports · Jornada 17». */
  sub: string;
  live: boolean;
}

const SEASON = /\s+T\d{1,4}(?:\/\d{2,4})?(?:\s+E\d+)?(?=\s|$)/;

/** Lee un programa de la guía. null = no es un partido ni una prueba (programa, resumen, previa…). */
export function parseSport(p: { title: string; desc: string }): SportInfo | null {
  const cm = /^Deportes,([^|·]*)/.exec(p.desc);
  if (!cm || /programa/i.test(cm[1])) return null;
  const live = /^DIRECTO\b/.test(p.title);
  const raw = p.title.replace(/^DIRECTO[\s:·-]*/, '');
  const parts = raw
    .split(' · ')
    .map((s) => s.replace(SEASON, '').trim())
    .filter((s) => s !== '');
  if (parts.length === 0) return null;
  // Directo: «Jornada 17: A - B · Competición». Repetición: «Competición · Jornada 17: A - B».
  const comp = parts.length < 2 ? '' : live ? parts[parts.length - 1] : parts[0];
  const event = parts.length < 2 ? parts[0] : live ? parts.slice(0, -1).join(' · ') : parts.slice(1).join(' · ');
  if (/^(?:previa|resumen|resúmenes|resumenes|lo mejor|mejores|el post)\b/i.test(comp) || /^(?:previa|resumen|resúmenes|resumenes)\b/i.test(event)) return null;
  const at = event.indexOf(': ');
  const stage = at > 0 ? event.slice(0, at) : '';
  const title = at > 0 ? event.slice(at + 2) : event;
  if (!live && !/ - | vs\.? | @ |carrera|final|etapa/i.test(event)) return null;
  const name = /^[^a-z]{8,}$/.test(comp) ? comp.replace(/[A-ZÁÉÍÓÚÑ]{4,}/g, (w) => w.charAt(0) + w.slice(1).toLowerCase()) : comp;
  return { sport: sportIdOf(cm[1], comp || event), title: title || comp, sub: [name, stage].filter((s) => s !== '').join(' · '), live };
}

export interface SportEvent extends SportInfo {
  start: number;
  stop: number;
  /** Canales de la guía que lo dan (channelId), por orden de aparición. */
  guideIds: string[];
}

export interface EventOptions {
  now: number;
  /** Ids elegidos por el usuario. Vacío = nada. */
  chosen: string[];
  replays: boolean;
}

const SAME_START_MS = 20 * 60000;

/** Eventos elegidos que están en marcha o por venir, por hora. El mismo partido en varios canales sale una vez. */
export function buildEvents(programmes: EpgProgramme[], o: EventOptions): SportEvent[] {
  const want: { [id: string]: true } = {};
  for (let i = 0; i < o.chosen.length; i++) want[o.chosen[i]] = true;
  const out: SportEvent[] = [];
  const seen: { [k: string]: SportEvent[] } = Object.create(null);
  if (o.chosen.length === 0) return out;
  for (let i = 0; i < programmes.length; i++) {
    const p = programmes[i];
    if (p.stop <= o.now || p.desc.lastIndexOf('Deportes,', 0) !== 0) continue;
    const s = parseSport(p);
    if (!s || !want[s.sport] || (!s.live && !o.replays)) continue;
    const k = s.sport + '|' + fold(s.title).replace(/[^a-z0-9]+/g, '') + '|' + (s.live ? 1 : 0);
    const same = (seen[k] || []).filter((e) => Math.abs(e.start - p.start) <= SAME_START_MS)[0];
    if (same) {
      if (same.guideIds.indexOf(p.channelId) < 0) same.guideIds.push(p.channelId);
      same.start = Math.min(same.start, p.start);
      same.stop = Math.max(same.stop, p.stop);
      continue;
    }
    const e: SportEvent = { ...s, start: p.start, stop: p.stop, guideIds: [p.channelId] };
    (seen[k] = seen[k] || []).push(e);
    out.push(e);
  }
  return out.sort((a, b) => a.start - b.start || (a.live === b.live ? 0 : a.live ? -1 : 1));
}

/** Medianoche con la que empieza el día de `ms`. */
export function dayStart(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * Portada: solo lo que se juega hoy (nunca repeticiones), el día entero (y lo que empezó anoche y sigue en marcha). Primero lo que está en
 * juego, luego lo que falta por hora y, al final, lo terminado, empezando por lo último.
 */
export function todayEvents<T extends { start: number; stop: number; live: boolean }>(evs: T[], now: number): T[] {
  const today = dayStart(now);
  const rank = (e: T): number => (e.stop <= now ? 2 : e.start > now ? 1 : 0);
  return evs
    .filter((e) => e.live && (dayStart(e.start) === today || (e.start < now && e.stop > now)))
    .sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? b.start - a.start : a.start - b.start));
}

const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
/** «Hoy», «Mañana» o «sábado 27». */
export function dayLabel(ms: number, now: number): string {
  const d = new Date(ms);
  const n = new Date(now);
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime()) / 86400000);
  if (diff === 0) return 'Hoy';
  if (diff === 1) return 'Mañana';
  return DAYS[d.getDay()] + ' ' + d.getDate();
}
