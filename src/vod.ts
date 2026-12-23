/**
 * Películas y series de una lista Xtream: lectura de la API, caché en memoria y «seguir viendo».
 * Las direcciones se construyen al reproducir; lo guardado nunca lleva usuario ni contraseña.
 */
import { fetchJson, xtreamTargetOf } from './importers';
import { cleanChannelText } from './parser';
import { fold } from './tvLogic';
import type { Playlist } from './types';
import { buildApiUrl } from './xtream';
import type { XtreamTarget } from './xtream';

export type VodKind = 'movie' | 'series';

export interface VodItem {
  kind: VodKind;
  id: string;
  title: string;
  /** Año de estreno ('' = no se sabe). */
  year: string;
  poster: string;
  /** Nota de 0 a 10 (0 = sin nota). */
  rating: number;
  category: string;
  /** Extensión del archivo (solo películas). */
  ext: string;
  /** Título sin acentos ni mayúsculas, para buscar. */
  key: string;
}

export interface VodCategory {
  id: string;
  name: string;
  adult: boolean;
}

export interface Catalog {
  categories: VodCategory[];
  items: VodItem[];
}

export interface Episode {
  id: string;
  ext: string;
  season: number;
  number: number;
  title: string;
  plot: string;
  minutes: number;
}

export interface VodDetail {
  plot: string;
  genre: string;
  cast: string;
  director: string;
  backdrop: string;
  minutes: number;
  /** Solo series, en orden. */
  episodes: Episode[];
}

type Rec = { [k: string]: unknown };
function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' && isFinite(v) ? String(v) : '';
}
function num(v: unknown): number {
  const n = Number(str(v));
  return isFinite(n) && n > 0 ? n : 0;
}
const ID = /^[A-Za-z0-9_-]{1,40}$/;

/** «VOD - NETFLIX [ES]» → «Netflix». Las siglas cortas (HBO) se quedan como están. */
export function cleanCategory(raw: string): string {
  const s = cleanChannelText(raw, 100)
    .replace(/^\s*(?:vod|srs|series?|movies?|pel[ií]culas?)\s*[-|:]\s*/i, '')
    .replace(/\s*[[(](?:es|esp|spa)[\])]\s*$/i, '')
    .trim();
  if (s === '') return raw.trim();
  return s.replace(/[A-ZÁÉÍÓÚÜÑ]{4,}/g, (w) => w.charAt(0) + w.slice(1).toLowerCase());
}

/** «ES - Ven a volar conmigo (2026)» → título y año. */
export function cleanTitle(raw: string): { title: string; year: string } {
  let s = cleanChannelText(raw, 200).replace(/^\s*(?:es|esp|spa|lat|en)\s*[-|:]\s+/i, '');
  let year = '';
  const m = /\s*\(((?:19|20)\d\d)\)/.exec(s);
  if (m) {
    year = m[1];
    s = s.replace(m[0], ' ').replace(/\s*\([A-Z]{2}\)\s*$/, '');
  }
  s = s.replace(/\s+/g, ' ').trim();
  return { title: s || raw.trim(), year };
}

/** Cartel de TMDB al tamaño pedido: el original (600×900) llena la memoria de la tele. */
export function posterUrl(url: string, size: 'w342' | 'w780' | 'w1280'): string {
  return /^https?:\/\/image\.tmdb\.org\/t\/p\//.test(url) ? url.replace(/^http:/, 'https:').replace(/\/t\/p\/[^/]+\//, '/t/p/' + size + '/') : url;
}

function httpUrl(v: unknown): string {
  const s = str(v);
  return /^https?:\/\//i.test(s) && s.length < 1000 ? s : '';
}

export function parseVodCategories(json: unknown): VodCategory[] {
  if (!Array.isArray(json)) return [];
  const out: VodCategory[] = [];
  for (let i = 0; i < json.length; i++) {
    const c: unknown = json[i];
    if (!isRec(c)) continue;
    const id = str(c.category_id);
    const raw = str(c.category_name);
    if (!ID.test(id) || raw === '') continue;
    out.push({ id, name: cleanCategory(raw), adult: /adult|\bxxx\b|\+ ?18|18 ?\+/i.test(raw) });
  }
  return out;
}

export function parseVodItems(json: unknown, kind: VodKind): VodItem[] {
  if (!Array.isArray(json)) return [];
  const out: VodItem[] = [];
  const seen: { [id: string]: true } = Object.create(null);
  for (let i = 0; i < json.length; i++) {
    const s: unknown = json[i];
    if (!isRec(s)) continue;
    const id = str(kind === 'movie' ? s.stream_id : s.series_id);
    const name = str(s.name);
    if (!ID.test(id) || name === '' || seen[id]) continue;
    seen[id] = true;
    const t = cleanTitle(name);
    const ext = str(s.container_extension).toLowerCase();
    out.push({
      kind,
      id,
      title: t.title,
      year: t.year || (/^(\d{4})/.exec(str(s.releaseDate) || str(s.release_date)) || ['', ''])[1],
      poster: httpUrl(kind === 'movie' ? s.stream_icon : s.cover),
      rating: Math.min(10, num(s.rating)),
      category: str(s.category_id),
      ext: /^[a-z0-9]{2,5}$/.test(ext) ? ext : 'mp4',
      key: fold(t.title),
    });
  }
  return out;
}

export function parseVodDetail(json: unknown, kind: VodKind): VodDetail {
  const root = isRec(json) ? json : {};
  const info = isRec(root.info) ? root.info : {};
  const back = Array.isArray(info.backdrop_path) ? info.backdrop_path[0] : info.backdrop_path;
  const secs = num(info.duration_secs);
  const d: VodDetail = {
    plot: str(info.plot) || str(info.description),
    genre: str(info.genre).replace(/\s*\/\s*/g, ', '),
    cast: str(info.cast) || str(info.actors),
    director: str(info.director),
    backdrop: httpUrl(back),
    minutes: Math.round(secs / 60) || (kind === 'movie' ? num(info.episode_run_time) : 0),
    episodes: [],
  };
  if (kind === 'movie') return d;
  // `episodes` llega como { "1": [...], "2": [...] } o, en algunos servidores, como lista de listas.
  const eps = root.episodes;
  const groups: unknown[] = Array.isArray(eps) ? eps : isRec(eps) ? Object.keys(eps).map((k) => eps[k]) : [];
  for (let g = 0; g < groups.length; g++) {
    const list = groups[g];
    if (!Array.isArray(list)) continue;
    for (let i = 0; i < list.length; i++) {
      const e: unknown = list[i];
      if (!isRec(e)) continue;
      const id = str(e.id);
      if (!ID.test(id)) continue;
      const ei = isRec(e.info) ? e.info : {};
      const n = num(e.episode_num);
      const ext = str(e.container_extension).toLowerCase();
      d.episodes.push({
        id,
        ext: /^[a-z0-9]{2,5}$/.test(ext) ? ext : 'mp4',
        season: num(e.season),
        number: n,
        title: episodeTitle(str(e.title), n),
        plot: str(ei.plot),
        minutes: Math.round(num(ei.duration_secs) / 60),
      });
    }
  }
  // Los especiales (temporada 0), al final.
  const s = (e: Episode): number => (e.season === 0 ? 1e6 : e.season);
  d.episodes.sort((a, b) => s(a) - s(b) || a.number - b.number);
  return d;
}

/** «ES - Serie (2026) - S01E03 - La fuga» → «La fuga»; sin nombre propio, «Episodio 3». */
export function episodeTitle(raw: string, n: number): string {
  const m = /s\d{1,3}\s*e\d{1,4}\s*[-:.]*\s*(.*)$/i.exec(raw);
  const t = (m ? m[1] : raw).trim();
  return t === '' || /^[ée]pis?ode?s?i?o?\s*\d+$/i.test(t) ? 'Episodio ' + n : t;
}

/** Todas las palabras buscadas, en cualquier orden; antes lo que empieza igual. */
export function searchVod(items: VodItem[], query: string, max: number): VodItem[] {
  const q = fold(query).trim();
  const terms = q.split(/\s+/).filter((t) => t !== '');
  if (terms.length === 0) return [];
  const first: VodItem[] = [];
  const rest: VodItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const k = items[i].key;
    let ok = true;
    for (let j = 0; j < terms.length && ok; j++) if (k.indexOf(terms[j]) < 0) ok = false;
    if (ok) (k.lastIndexOf(q, 0) === 0 ? first : rest).push(items[i]);
  }
  return first.concat(rest).slice(0, max);
}

/* ───────────────────────── Red ───────────────────────── */

const FRESH_MS = 6 * 3600000;
const cache: { [key: string]: { at: number; p: Promise<Catalog> } } = {};
const OPTS = { timeoutMs: 60000, maxBytes: 60 * 1024 * 1024 };

export function hasVod(p: Playlist | null): boolean {
  return !!p && p.kind === 'xtream' && !!p.xtream;
}

function target(p: Playlist): XtreamTarget {
  if (!p.xtream) throw new Error('Esta lista no tiene películas ni series.');
  return xtreamTargetOf(p.xtream);
}

/**
 * Catálogos de varios MB: en el APK, pasar la respuesta por el puente nativo tarda 9 s y la descarga directa 1,4 s. Si la
 * directa falla (servidor sin CORS), se usa la de siempre.
 */
function bigJson(url: string): Promise<unknown> {
  if (typeof fetch !== 'function') return fetchJson(url, OPTS);
  const direct = new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), 25000);
    fetch(url, { cache: 'no-store', credentials: 'omit' })
      .then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json() as Promise<unknown>;
      })
      .then(resolve, reject)
      .then(() => clearTimeout(timer));
  });
  return direct.catch(() => fetchJson(url, OPTS));
}

/** Catálogo entero (se descarga una vez y dura mientras la app siga abierta, hasta 6 horas). */
export function loadCatalog(p: Playlist, kind: VodKind): Promise<Catalog> {
  const key = p.id + '|' + kind;
  const c = cache[key];
  if (c && Date.now() - c.at < FRESH_MS) return c.p;
  const t = target(p);
  const cats = kind === 'movie' ? 'get_vod_categories' : 'get_series_categories';
  const list = kind === 'movie' ? 'get_vod_streams' : 'get_series';
  const pr = bigJson(buildApiUrl(t, cats)).then((cj) =>
    bigJson(buildApiUrl(t, list)).then((lj) => {
      const items = parseVodItems(lj, kind);
      const count: { [id: string]: number } = Object.create(null);
      for (let i = 0; i < items.length; i++) count[items[i].category] = (count[items[i].category] || 0) + 1;
      return { categories: parseVodCategories(cj).filter((x) => count[x.id] > 0), items };
    }),
  );
  cache[key] = { at: Date.now(), p: pr };
  pr.catch(() => {
    delete cache[key];
  });
  return pr;
}

export function loadDetail(p: Playlist, item: { kind: VodKind; id: string }): Promise<VodDetail> {
  const url = buildApiUrl(target(p), item.kind === 'movie' ? 'get_vod_info' : 'get_series_info') + (item.kind === 'movie' ? '&vod_id=' : '&series_id=') + encodeURIComponent(item.id);
  return fetchJson(url, { timeoutMs: 20000 }).then((j) => parseVodDetail(j, item.kind));
}

export function streamUrl(p: Playlist, kind: VodKind, id: string, ext: string): string {
  const t = target(p);
  return t.scheme + '://' + t.hostPort + '/' + kind + '/' + encodeURIComponent(t.username) + '/' + encodeURIComponent(t.password) + '/' + id + '.' + ext;
}

/* ───────────────────────── Seguir viendo ───────────────────────── */

export interface Watched {
  listId: string;
  kind: VodKind;
  id: string;
  title: string;
  year: string;
  poster: string;
  ext: string;
  at: number;
  /** Segundos vistos y duración de cada archivo: la película, o cada episodio por su id. */
  pos: { [fileId: string]: [number, number] };
  /** Último episodio visto (series). */
  last: string;
  /** «T1 E3» del episodio por el que se va. */
  lastLabel: string;
}

const KEY = 'tinta.vod.v1';
const MAX = 60;
/** A partir de aquí se da por vista (créditos). */
const DONE = 0.94;
let mem: Watched[] | null = null;
const listeners: Array<() => void> = [];

export function subscribeVod(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}

function all(): Watched[] {
  if (mem) return mem;
  mem = [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (Array.isArray(raw)) {
      mem = (raw as Watched[]).filter((w) => isRec(w) && typeof w.id === 'string' && typeof w.title === 'string' && isRec(w.pos) && (w.kind === 'movie' || w.kind === 'series'));
    }
  } catch (_e) {
    /* sin almacenamiento: solo dura la sesión */
  }
  return mem;
}

function save(list: Watched[]): void {
  mem = list.sort((a, b) => b.at - a.at).slice(0, MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(mem));
  } catch (_e) {
    /* sin almacenamiento */
  }
  listeners.slice().forEach((f) => f());
}

export function watchedOf(listId: string, kind: VodKind, id: string): Watched | null {
  return all().filter((w) => w.listId === listId && w.kind === kind && w.id === id)[0] || null;
}

export function isDone(p: [number, number] | undefined): boolean {
  return !!p && p[1] > 0 && p[0] / p[1] >= DONE;
}

/** Segundo por el que seguir (0 = desde el principio: sin empezar, recién empezada o ya vista). */
export function resumeAt(p: [number, number] | undefined): number {
  return !p || p[0] < 30 || isDone(p) ? 0 : p[0];
}

/** A medias: películas sin terminar y series empezadas. */
export function continueList(listId: string): Watched[] {
  return all().filter((w) => w.listId === listId && (w.kind === 'series' ? Object.keys(w.pos).length > 0 : resumeAt(w.pos[w.id]) > 0));
}

/** Episodio por el que seguir: el último visto o, si se acabó, el siguiente. */
export function nextUp(eps: Episode[], w: Watched | null): number {
  if (!w) return 0;
  for (let i = 0; i < eps.length; i++) {
    if (eps[i].id === w.last) return isDone(w.pos[w.last]) && i + 1 < eps.length ? i + 1 : i;
  }
  return 0;
}

export function noteWatched(base: Omit<Watched, 'at' | 'pos'>, pos: { [fileId: string]: [number, number] }): void {
  const old = watchedOf(base.listId, base.kind, base.id);
  const next: Watched = { ...base, at: Date.now(), pos: { ...(old ? old.pos : {}), ...pos } };
  save(all().filter((w) => w !== old).concat([next]));
}

export function forgetWatched(w: Watched): void {
  save(all().filter((x) => x !== w));
}
