/**
 * Guía automática: lógica pura (sin red, DOM ni IndexedDB, probada con vitest).
 *
 * Origen: la guía pública de TV española de dobleM (GitHub, XMLTV). Ocupa unos 35 MB, demasiado para DOMParser en un
 * Fire TV: aquí se lee a trozos según llega y solo se queda con los programas de los canales de las listas.
 * El emparejamiento es por NOMBRE (los tvg-id de los proveedores no coinciden con los de la guía y a veces son erróneos).
 */
import { epgWindow, parseXmltvDate } from './epgLogic';
import type { EpgWindow } from './epgLogic';
import type { EpgProgramme } from './types';

export const AUTO_GUIDE_URL = 'https://raw.githubusercontent.com/davidmuma/EPG_dobleM/master/guiatv.xml';
export const AUTO_SOURCE = 'Guía automática (dobleM)';
/** Una guía automática se renueva pasado este tiempo. */
export const AUTO_REFRESH_MS = 12 * 3600000;
/** Tras un fallo se espera esto antes de volver a intentarlo. */
export const AUTO_RETRY_MS = 30 * 60000;
/** Prefijo de las claves por nombre en el almacén: nunca chocan con un tvg-id (normalizado no lleva este carácter). */
const NAME_PREFIX = '\u0001';

const DESC_MAX = 140;
/** Un elemento sin cerrar más largo que esto es basura: se descarta para no acumular memoria. */
const MAX_ELEMENT = 200000;

/* ───────────────────────── Nombres ───────────────────────── */

/** Mismo canal con otro nombre (claves ya normalizadas): variante → nombre de la guía. */
const ALIASES: { [k: string]: string } = {
  '0': 'mcero',
  '13tv': 'trece',
  '24h': '24horas',
  '3cat24': '3catinfo',
  a3series: 'atreseries',
  atresseries: 'atreseries',
  bondiacataluna: 'bondiatv',
  canalodisea: 'odisea',
  castillalamanchatv: 'cmmtv',
  cazaypescatv: 'cazaypesca',
  comedycentralhd: 'comedycentral',
  daznbar1: 'dazn1bar',
  daznbar2: 'dazn2bar',
  daznformula1: 'daznf1',
  clantve: 'clan',
  eltoro: 'eltorotv',
  fdf: 'factoriadeficcion',
  foxespana: 'starchannel',
  hollywood: 'canalhollywood',
  iberalia: 'iberaliatv',
  laligahypermotion: 'laligatvhypermotion',
  laligahypermotiontv: 'laligatvhypermotion',
  laligahypermotiontv2: 'laligatvhypermotion2',
  mformula1: 'daznf1',
  mplusplus: 'mplus',
  mtvespana: 'mtv',
  natgeo: 'nationalgeographic',
  ngwild: 'natgeowild',
  nickjunior: 'nickjr',
  ondacadiz: 'ondacadiztv',
  rmadridtv: 'realmadridtv',
  rtvccanarias: 'tvcanaria',
  sol: 'solmusica',
  solidariatv: 'solidariatvespana',
  syfy: 'scifi',
  tpa7: 'tpa7asturias',
  tpa8: 'tpa8asturias',
  tv3cat: 'tv3catcatalunya',
  tveint: 'tveinternacionaleuropa',
  tveinternacional: 'tveinternacionaleuropa',
  tvgalicia: 'tvg',
  vamos: 'mvamos',
  warnerbros: 'warnertv',
};

const QUALITY = /\b(?:u?f?hd|sd|4k|8k|uhd|fhd|hdr(?:10)?|hevc|h\.?26[45]|x26[45]|1080[pi]?|720[pi]?|2160p?|50fps|60fps)\b/g;

/** Separadores del tipo «##### DEPORTES #####»: no son canales. */
const SEPARATOR = /^[^a-z0-9]*#{2,}/i;

/** Clave de comparación de un nombre de canal. `fromGuide`: conserva los paréntesis (en la guía distinguen canales). */
export function guideNameKey(name: string, fromGuide: boolean = false): string {
  let s = (name || '').toLowerCase();
  if (typeof s.normalize === 'function') s = s.normalize('NFKD');
  s = s.replace(/[\u0300-\u036f]/g, '');
  if (!fromGuide) s = s.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/^[\s|#]*(?:es|esp|spain|espana)\s*[|:\-]+\s*/, '');
  s = s.replace(QUALITY, ' ').trim();
  s = s.replace(/^(?:m\s*[+.]|movistar\s*\+?(?=\s*[a-z0-9]))\s*(?!$)/, 'm');
  s = s.replace(/\+/g, 'plus').replace(/[^a-z0-9]+/g, '');
  if (s.length > 2 && s.charAt(0) === 'm' && /^m(?:laliga|deportes|ligadecampeones|baloncesto|golf|vamos)1$/.test(s)) s = s.slice(0, -1);
  return Object.prototype.hasOwnProperty.call(ALIASES, s) ? ALIASES[s] : s;
}

/** Identificador con el que se guardan los programas de la guía automática para un nombre de canal ('' = sin nombre útil). */
export function autoGuideId(name: string): string {
  if (SEPARATOR.test(name)) return '';
  const k = guideNameKey(name);
  return k.length >= 2 ? NAME_PREFIX + k : '';
}

/* ───────────────────────── Lectura a trozos ───────────────────────── */

const NAMED: { [k: string]: string } = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (all: string, dec: string, hex: string, name: string) => {
    if (name) return Object.prototype.hasOwnProperty.call(NAMED, name) ? NAMED[name] : all;
    const c = dec ? parseInt(dec, 10) : parseInt(hex, 16);
    if (!(c > 31 && c <= 0x10ffff) || (c >= 0xd800 && c <= 0xdfff)) return ' ';
    return c > 0xffff ? String.fromCharCode(0xd800 + ((c - 0x10000) >> 10), 0xdc00 + ((c - 0x10000) & 1023)) : String.fromCharCode(c);
  });
}

const ATTRS = {
  id: /\sid\s*=\s*(?:"([^"]*)"|'([^']*)')/,
  channel: /\schannel\s*=\s*(?:"([^"]*)"|'([^']*)')/,
  start: /\sstart\s*=\s*(?:"([^"]*)"|'([^']*)')/,
  stop: /\sstop\s*=\s*(?:"([^"]*)"|'([^']*)')/,
};

function attr(tag: string, name: keyof typeof ATTRS): string {
  const m = ATTRS[name].exec(tag);
  return m ? decodeEntities(m[1] !== undefined ? m[1] : m[2]) : '';
}

function inner(el: string, tag: string): string {
  const a = el.indexOf('<' + tag);
  if (a < 0) return '';
  const b = el.indexOf('>', a);
  const c = el.indexOf('</' + tag + '>', b);
  if (b < 0 || c < 0) return '';
  return decodeEntities(el.slice(b + 1, c).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/\s+/g, ' ').trim();
}

/** Copia independiente: un trozo de una cadena grande la mantiene entera en memoria. */
function detach(s: string): string {
  return JSON.parse(JSON.stringify(s)) as string;
}

/** Ventana que guarda la guía automática: de ayer a dentro de dos días completos (colchón si un día no se puede renovar). */
export function autoWindow(now: number): EpgWindow {
  const w = epgWindow(now);
  const e = new Date(w.end);
  return { start: w.start, end: new Date(e.getFullYear(), e.getMonth(), e.getDate() + 1, 0, 0, 0, 0).getTime() };
}

export interface GuideScanner {
  /** Añade el siguiente trozo de texto y procesa los elementos completos que haya. */
  push(chunk: string): void;
  /** Programas elegidos hasta ahora (channelId = clave de autoGuideId). */
  programmes: EpgProgramme[];
  /** true si se ha visto la etiqueta raíz de una guía. */
  isGuide(): boolean;
  /** true si se ha visto el cierre: la descarga llegó entera. */
  isComplete(): boolean;
}

/** Lee un XMLTV por trozos y se queda solo con los programas de `wanted` (claves de autoGuideId) dentro de la ventana. */
export function createGuideScanner(wanted: Set<string>, win: EpgWindow): GuideScanner {
  let buf = '';
  let sawRoot = false;
  let sawEnd = false;
  /** Los canales van antes que los programas (DTD de XMLTV): visto el primer programa, no se buscan más. */
  let channelsDone = false;
  /** id de canal de la guía → claves de la lista a las que alimenta. */
  const ids = new Map<string, string[]>();
  const taken = new Set<string>();
  const out: EpgProgramme[] = [];

  function onChannel(el: string): void {
    const id = attr(el.slice(0, el.indexOf('>') + 1), 'id');
    if (!id) return;
    const names = [id];
    const re = /<display-name[^>]*>([^<]*)</g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(el)) !== null) names.push(decodeEntities(m[1]));
    const keys = ids.get(id) || [];
    for (let i = 0; i < names.length; i++) {
      const k = NAME_PREFIX + guideNameKey(names[i], true);
      if (!wanted.has(k) || taken.has(k)) continue; // el primer canal de la guía con ese nombre gana
      taken.add(k);
      keys.push(k);
    }
    if (keys.length) ids.set(detach(id), keys);
  }

  function onProgramme(el: string): void {
    const tag = el.slice(0, el.indexOf('>') + 1);
    const keys = ids.get(attr(tag, 'channel'));
    if (!keys) return;
    const start = parseXmltvDate(attr(tag, 'start'));
    const stop = parseXmltvDate(attr(tag, 'stop'));
    if (start === null || stop === null || stop <= start || start >= win.end || stop <= win.start) return;
    const title = detach(inner(el, 'title').slice(0, 200)) || 'Sin título';
    const d = inner(el, 'desc');
    const desc = detach(d.length > DESC_MAX ? d.slice(0, DESC_MAX - 1) + '…' : d);
    for (let i = 0; i < keys.length; i++) out.push({ channelId: keys[i], title, desc, start, stop });
  }

  return {
    programmes: out,
    isGuide: () => sawRoot,
    isComplete: () => sawEnd,
    push(chunk: string): void {
      buf += chunk;
      if (!sawRoot && /<tv[\s>]/.test(buf)) sawRoot = true;
      let pos = 0;
      for (;;) {
        const p = buf.indexOf('<programme', pos);
        const c = channelsDone ? -1 : buf.indexOf('<channel', pos);
        const isCh = c >= 0 && (p < 0 || c < p);
        if (!isCh && p >= 0) channelsDone = true;
        const at = isCh ? c : p;
        if (at < 0) break;
        const close = isCh ? '</channel>' : '</programme>';
        const end = buf.indexOf(close, at);
        if (end < 0) {
          pos = buf.length - at > MAX_ELEMENT ? buf.length : at;
          break;
        }
        const el = buf.slice(at, end);
        if (isCh) onChannel(el);
        else onProgramme(el);
        pos = end + close.length;
      }
      if (buf.indexOf('</tv>', pos) >= 0) sawEnd = true;
      // Sin elemento abierto se conserva solo la cola, por si un trozo corta una etiqueta por la mitad.
      if (buf.charAt(pos) !== '<' && buf.length - pos > 16) pos = buf.length - 16;
      buf = buf.slice(pos);
    },
  };
}

/* ───────────────────────── Cuándo renovar ───────────────────────── */

export interface AutoDueInput {
  enabled: boolean;
  /** Hay al menos un canal con nombre útil. */
  hasChannels: boolean;
  /** Guía guardada, si la hay. */
  meta: { auto: boolean; updatedAt: number } | null;
  /** Hay canales que no estaban cuando se descargó la guía automática. */
  newChannels: boolean;
  /** Momento del último fallo (0 = ninguno). */
  lastFailAt: number;
  /** Se está viendo un canal. */
  playing: boolean;
  now: number;
}

/** true si toca descargar la guía automática. Una guía puesta a mano se respeta hasta que se queda sin programas. */
export function autoGuideDue(x: AutoDueInput): boolean {
  if (!x.enabled || !x.hasChannels) return false;
  if (x.lastFailAt > 0 && x.now >= x.lastFailAt && x.now - x.lastFailAt < AUTO_RETRY_MS) return false;
  if (!x.meta) return true;
  if (!x.meta.auto) return x.now >= epgWindow(x.meta.updatedAt).end;
  const age = x.now - x.meta.updatedAt;
  if (age < 0) return true; // el reloj del aparato estaba mal
  if (x.newChannels) return true;
  // Viendo la tele no se compite con el vídeo, salvo que la guía esté ya a punto de agotarse.
  return age >= (x.playing ? 3 * AUTO_REFRESH_MS : AUTO_REFRESH_MS);
}
