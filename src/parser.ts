/**
 * Parser M3U/M3U8 tolerante para listas IPTV.
 *
 * Diseño:
 *  - Recorrido lineal por caracteres, sin expresiones regulares sobre líneas completas
 *    (las pocas regex usadas son de clase de caracteres simple, sin anidar cuantificadores).
 *  - Cada bucle avanza al menos un carácter por iteración y toda búsqueda hacia delante
 *    está acotada o es disjunta de las demás, de modo que el coste total es O(n).
 *
 * Esquemas aceptados: SOLO http y https. El reproductor es un <video>/hls.js dentro de un
 * navegador o WebView: rtmp, rtsp, udp, mms, rtp... no se pueden reproducir ahí, así que
 * importarlos solo crearía canales que fallan siempre. Se ignoran con aviso explícito.
 * javascript:, data:, file: (y similares) se ignoran siempre por seguridad.
 *
 * #EXTGRP afecta únicamente a la entrada a la que acompaña (la EXTINF pendiente, o la
 * siguiente si aparece antes). group-title tiene prioridad sobre #EXTGRP.
 *
 * `ignored` cuenta todas las líneas no importadas por problemas, duplicados incluidos
 * (`duplicates` es el subconjunto de duplicados). Así importados + ignoradas explica el fichero.
 */
import type { Channel, ParseIssue, ParseReport, ParseResult, ParsedChannel } from './types';

const MAX_ISSUES = 10;
const MAX_ISSUE_TEXT = 120;
const MAX_NAME = 200;
const MAX_ATTR = 200;
const MAX_LOGO = 2048;
const MAX_URL = 8192;
/** Tope de canales por lista: acota memoria, IndexedDB y tiempo con una lista hostil o absurda. */
export const MAX_CHANNELS = 200000;
/** Máximo de caracteres que se mira hacia delante para decidir si una comilla cierra un valor. */
const LOOKAHEAD = 64;

/** Etiquetas HLS que identifican un manifiesto de stream (no una lista de canales). */
const HLS_TAGS: { [tag: string]: true } = {
  'TARGETDURATION': true,
  'MEDIA-SEQUENCE': true,
  'STREAM-INF': true,
  'ENDLIST': true,
  'PLAYLIST-TYPE': true,
  'I-FRAME-STREAM-INF': true,
  'DISCONTINUITY-SEQUENCE': true,
  'MEDIA': true,
};

const GENERIC_SEGMENTS: { [seg: string]: true } = {
  index: true,
  playlist: true,
  master: true,
  main: true,
  stream: true,
  live: true,
  chunklist: true,
  manifest: true,
  hls: true,
  video: true,
  playlist_dvr: true,
};

const COMMA = 44;
const EQUALS = 61;

function isWs(c: number): boolean {
  return c === 32 || (c >= 9 && c <= 13) || c === 0xa0 || c === 0xfeff || c === 0x2028 || c === 0x2029;
}

/** Sustituye caracteres de control por un espacio, colapsa cada racha y recorta. */
function cleanText(s: string, max: number): string {
  let out = s;
  if (out.length > max * 4) out = out.slice(0, max * 4);
  out = out.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
  return out.length > max ? out.slice(0, max).trim() : out;
}

/** Texto de un campo de canal: sin caracteres de control, recortado a `max`. Para importadores que no pasan por M3U. */
export function cleanChannelText(s: string, max: number): string {
  return cleanText(s, max);
}

export function normalizeText(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function splitLines(text: string): string[] {
  const out: string[] = [];
  const n = text.length;
  let start = 0;
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) {
      out.push(text.slice(start, i));
      if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

function isQuoteChar(c: string): boolean {
  return c === '"' || c === "'" || c === '“' || c === '”' || c === '‘' || c === '’';
}

function closerFor(open: string): string {
  if (open === '“') return '”';
  if (open === '‘') return '’';
  return open;
}

/**
 * Busca la comilla que cierra un valor. Una comilla del mismo tipo solo cierra si va seguida de
 * fin de línea, de coma, o de espacios y a continuación otra coma/fin/`clave=`. Así los
 * apóstrofos dentro de valores ("L'Equipe", 'Children's') no cortan el valor. Devuelve -1 si
 * no hay cierre.
 */
function findClosingQuote(line: string, from: number, closer: string): number {
  const len = line.length;
  let j = line.indexOf(closer, from);
  while (j >= 0) {
    const n = j + 1;
    if (n >= len) return j;
    const c = line.charCodeAt(n);
    if (c === COMMA) return j;
    if (isWs(c)) {
      let k = n;
      while (k < len && isWs(line.charCodeAt(k))) k++;
      if (k >= len) return j;
      if (line.charCodeAt(k) === COMMA) return j;
      const lim = Math.min(len, k + LOOKAHEAD);
      for (let t = k; t < lim; t++) {
        const d = line.charCodeAt(t);
        if (d === EQUALS) return j;
        if (isWs(d) || d === COMMA) break;
      }
    }
    j = line.indexOf(closer, j + 1);
  }
  return -1;
}

interface ExtinfData {
  name: string;
  tvgId: string;
  tvgName: string;
  logo: string;
  /** Prioridad del atributo que dio el logo (menor = mejor); 99 = ninguno. */
  logoRank: number;
  group: string;
}

/** Atributos que pueden traer logo o carátula, de mayor a menor prioridad. */
function logoRankOf(key: string): number {
  switch (key) {
    case 'tvg-logo':
      return 0;
    case 'logo':
      return 1;
    case 'tvg-logo-small':
      return 2;
    case 'cover':
      return 3;
    case 'poster':
      return 4;
    default:
      return 99;
  }
}

function parseExtinf(line: string): ExtinfData {
  const data: ExtinfData = { name: '', tvgId: '', tvgName: '', logo: '', logoRank: 99, group: '' };
  const len = line.length;
  let i = 7; // tras "#EXTINF"
  if (line.charCodeAt(i) === 58) i++; // ':'
  // Duración (-1, 10.5...): hasta espacio o coma.
  while (i < len) {
    const c = line.charCodeAt(i);
    if (isWs(c) || c === COMMA) break;
    i++;
  }
  while (i < len) {
    const c = line.charCodeAt(i);
    if (isWs(c)) {
      i++;
      continue;
    }
    if (c === COMMA) {
      data.name = line.slice(i + 1);
      break;
    }
    const keyStart = i;
    while (i < len) {
      const d = line.charCodeAt(i);
      if (d === EQUALS || d === COMMA || isWs(d)) break;
      i++;
    }
    if (i >= len) break;
    if (line.charCodeAt(i) !== EQUALS) continue; // token suelto sin '=': se salta
    const key = i - keyStart <= 32 ? line.slice(keyStart, i).toLowerCase() : '';
    i++; // '='
    let value = '';
    if (i < len) {
      const q = line.charAt(i);
      if (isQuoteChar(q)) {
        const end = findClosingQuote(line, i + 1, closerFor(q));
        if (end >= 0) {
          value = line.slice(i + 1, end);
          i = end + 1;
        } else {
          // Comilla sin cerrar: el valor llega hasta la primera coma; lo que sigue es el nombre.
          const comma = line.indexOf(',', i + 1);
          if (comma < 0) {
            value = line.slice(i + 1);
            i = len;
          } else {
            value = line.slice(i + 1, comma);
            i = comma;
          }
        }
      } else {
        const vs = i;
        while (i < len) {
          const d = line.charCodeAt(i);
          if (isWs(d) || d === COMMA) break;
          i++;
        }
        value = line.slice(vs, i);
      }
    }
    switch (key) {
      case 'tvg-id':
        data.tvgId = cleanText(value, MAX_ATTR);
        break;
      case 'tvg-name':
        data.tvgName = cleanText(value, MAX_NAME);
        break;
      case 'tvg-logo':
      case 'logo':
      case 'tvg-logo-small':
      case 'cover':
      case 'poster': {
        // Un atributo de mayor prioridad sustituye al anterior; uno vacío o inválido no pisa nada.
        const rank = logoRankOf(key);
        const cand = cleanText(value, MAX_LOGO);
        if (cand && safeLogo(cand) && rank < data.logoRank) {
          data.logo = cand;
          data.logoRank = rank;
        }
        break;
      }
      case 'group-title':
        data.group = cleanText(value, MAX_ATTR);
        break;
      default:
        break;
    }
  }
  data.name = cleanText(data.name, MAX_NAME);
  return data;
}

function isHttpUrl(s: string): boolean {
  const c = s.charAt(0);
  if (c !== 'h' && c !== 'H') return false;
  const head = s.slice(0, 8).toLowerCase();
  return head.indexOf('http://') === 0 || head === 'https://';
}

/** Logo válido: solo http(s) absoluta sin espacios; si no, vacío. */
export function safeLogo(s: string): string {
  if (!s || s.length > MAX_LOGO) return '';
  if (!isHttpUrl(s)) return '';
  for (let i = 0; i < s.length; i++) if (isWs(s.charCodeAt(i))) return '';
  return s;
}

/** Esquema de la línea en minúsculas ('' si no tiene). */
function schemeOf(line: string): string {
  const c0 = line.charCodeAt(0);
  const isAlpha = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  if (!isAlpha(c0)) return '';
  const max = Math.min(line.length, 24);
  for (let i = 1; i < max; i++) {
    const c = line.charCodeAt(i);
    if (c === 58) return line.slice(0, i).toLowerCase();
    if (!(isAlpha(c) || (c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46)) return '';
  }
  return '';
}

const DANGEROUS_SCHEMES: { [s: string]: true } = {
  javascript: true,
  data: true,
  file: true,
  vbscript: true,
  blob: true,
  about: true,
  filesystem: true,
};

type UrlCheck = { ok: true; url: string } | { ok: false; reason: string; junk: boolean };

function checkUrl(line: string): UrlCheck {
  if (line.length > MAX_URL) {
    return { ok: false, reason: 'URL demasiado larga (más de ' + MAX_URL + ' caracteres)', junk: false };
  }
  const scheme = schemeOf(line);
  if (scheme === 'http' || scheme === 'https') {
    let url = line;
    const pipe = url.indexOf('|'); // sufijo Kodi: |User-Agent=...&Referer=...
    if (pipe >= 0) url = url.slice(0, pipe).trim();
    const after = url.slice(scheme.length);
    if (after.indexOf('://') !== 0 || url.length <= scheme.length + 3) {
      return { ok: false, reason: 'URL incompleta (falta el servidor)', junk: false };
    }
    const hostChar = url.charCodeAt(scheme.length + 3);
    if (hostChar === 47 || isWs(hostChar) || hostChar === 63 || hostChar === 35) {
      return { ok: false, reason: 'URL incompleta (falta el servidor)', junk: false };
    }
    return { ok: true, url };
  }
  if (scheme.length === 1) {
    return { ok: false, reason: 'Ruta de archivo local, no es una URL http/https', junk: false };
  }
  if (scheme) {
    if (DANGEROUS_SCHEMES[scheme] === true) {
      return { ok: false, reason: 'Esquema "' + scheme + ':" bloqueado por seguridad', junk: false };
    }
    return {
      ok: false,
      reason: 'Esquema "' + scheme + ':" no soportado: solo http/https se pueden reproducir en este dispositivo',
      junk: false,
    };
  }
  let hasSpace = false;
  let looksPath = false;
  const lim = Math.min(line.length, 512);
  for (let i = 0; i < lim; i++) {
    const c = line.charCodeAt(i);
    if (isWs(c)) hasSpace = true;
    else if (c === 47 || c === 46 || c === 92) looksPath = true;
  }
  if (looksPath && !hasSpace) {
    return { ok: false, reason: 'URL relativa o ruta local: se ignora (solo URLs http/https absolutas)', junk: false };
  }
  return { ok: false, reason: 'Línea no reconocida (no es una URL ni una directiva #)', junk: true };
}

/** Nombre legible a partir de la URL: último tramo de la ruta o, si es genérico/numérico, host + tramo. */
function deriveName(url: string): string {
  const sep = url.indexOf('://');
  let rest = sep >= 0 ? url.slice(sep + 3) : url;
  if (rest.length > 1024) rest = rest.slice(0, 1024);
  let end = rest.length;
  for (let i = 0; i < rest.length; i++) {
    const c = rest.charCodeAt(i);
    if (c === 47 || c === 63 || c === 35) {
      end = i;
      break;
    }
  }
  let host = rest.slice(0, end);
  const at = host.lastIndexOf('@');
  if (at >= 0) host = host.slice(at + 1);
  const colon = host.indexOf(':');
  if (colon >= 0) host = host.slice(0, colon);
  let path = rest.slice(end);
  const cut = path.search(/[?#]/);
  if (cut >= 0) path = path.slice(0, cut);
  const parts = path.split('/');
  let seg = '';
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i]) {
      seg = parts[i];
      break;
    }
  }
  try {
    seg = decodeURIComponent(seg);
  } catch (e) {
    /* secuencia % inválida: se deja tal cual */
  }
  const dot = seg.lastIndexOf('.');
  if (dot > 0 && seg.length - dot <= 6) seg = seg.slice(0, dot);
  seg = cleanText(seg, MAX_NAME);
  host = cleanText(host, MAX_NAME);
  let name: string;
  if (seg && GENERIC_SEGMENTS[seg.toLowerCase()] !== true && !/^[0-9]+$/.test(seg)) name = seg;
  else if (seg && host) name = host + ' ' + seg;
  else name = host || seg;
  name = cleanText(name, MAX_NAME);
  return name || 'Canal';
}

function issueText(raw: string): string {
  const t = raw.length > MAX_ISSUE_TEXT * 2 ? raw.slice(0, MAX_ISSUE_TEXT * 2) : raw;
  const s = t.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return s.length > MAX_ISSUE_TEXT ? s.slice(0, MAX_ISSUE_TEXT) + '…' : s;
}

interface Pending {
  line: number;
  raw: string;
  data: ExtinfData;
  extgrp: string;
}

export function parseM3U(text: string): ParseResult {
  const channels: ParsedChannel[] = [];
  const issues: ParseIssue[] = [];
  const report: ParseReport = { imported: 0, ignored: 0, duplicates: 0, issues };
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  function addIssue(line: number, raw: string, reason: string): void {
    report.ignored++;
    if (issues.length < MAX_ISSUES) issues.push({ line, text: issueText(raw), reason });
  }

  const lines = splitLines(text);

  // HTML (p. ej. página de login de Drive o error de un proxy).
  let firstIdx = 0;
  while (firstIdx < lines.length && lines[firstIdx].trim() === '') firstIdx++;
  if (firstIdx < lines.length) {
    const first = lines[firstIdx].trim();
    if (first.charCodeAt(0) === 60) {
      const head = text.slice(0, 4096).toLowerCase();
      if (/<(!doctype|html|head|body|\?xml|script|meta|title)/.test(head)) {
        let nonBlank = 0;
        for (let i = 0; i < lines.length; i++) if (lines[i].trim() !== '') nonBlank++;
        report.ignored = nonBlank;
        issues.push({
          line: firstIdx + 1,
          text: issueText(first),
          reason: 'Parece una página HTML, no una lista M3U (¿enlace de inicio de sesión o página de error?)',
        });
        return { channels, report };
      }
    }
  }

  const seen = new Set<string>();
  let pending: Pending | null = null;
  let carriedGrp = '';
  let sawHeader = false;
  let sawExtinf = false;
  let sawHls = false;
  let capped = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    if (line === '') continue;
    const n = idx + 1;

    if (line.charCodeAt(0) === 35) {
      // '#'
      const head = line.slice(0, 7).toUpperCase();
      if (head === '#EXTINF') {
        sawExtinf = true;
        if (pending) addIssue(pending.line, pending.raw, 'EXTINF sin URL a continuación');
        pending = { line: n, raw: line, data: parseExtinf(line), extgrp: carriedGrp };
        carriedGrp = '';
      } else if (head === '#EXTGRP') {
        let v = line.slice(7);
        if (v.charCodeAt(0) === 58) v = v.slice(1);
        v = cleanText(v, MAX_ATTR);
        if (pending) pending.extgrp = v;
        else carriedGrp = v;
      } else if (head === '#EXTM3U') {
        sawHeader = true;
      } else if (head === '#EXT-X-') {
        const probe = line.slice(7, 40);
        const colon = probe.indexOf(':');
        const tag = (colon >= 0 ? probe.slice(0, colon) : probe).toUpperCase();
        if (HLS_TAGS[tag] === true) sawHls = true;
      }
      // Cualquier otra directiva o comentario (#KODIPROP, #EXTVLCOPT, #EXTHTTP, #PLAYLIST...) se ignora sin aviso.
      continue;
    }

    const check = checkUrl(line);
    if (!check.ok) {
      addIssue(n, line, check.reason);
      if (!check.junk) pending = null; // era la URL de la entrada pendiente
      continue;
    }
    const url = check.url;
    const entry: Pending | null = pending;
    pending = null;

    if (seen.has(url)) {
      report.duplicates++;
      addIssue(n, line, 'URL duplicada: se conserva solo la primera aparición');
      carriedGrp = '';
      continue;
    }
    if (channels.length >= MAX_CHANNELS) {
      if (!capped) {
        capped = true;
        addIssue(n, line, 'Se alcanzó el máximo de ' + MAX_CHANNELS + ' canales por lista: el resto se ignora');
      } else report.ignored++;
      pending = null;
      continue;
    }
    seen.add(url);

    let name = '';
    let tvgId = '';
    let logo = '';
    let group = carriedGrp;
    if (entry) {
      const d = entry.data;
      name = d.name || d.tvgName || d.tvgId;
      tvgId = d.tvgId;
      logo = safeLogo(d.logo);
      group = d.group || entry.extgrp;
    }
    carriedGrp = '';
    if (!name) name = deriveName(url);
    channels.push({ name, url, tvgId, logo, group });
  }

  if (pending) {
    const p: Pending = pending;
    addIssue(p.line, p.raw, 'EXTINF sin URL a continuación');
  }

  if (sawHls) {
    return {
      channels: [],
      report: {
        imported: 0,
        ignored: 1,
        duplicates: 0,
        issues: [
          {
            line: 1,
            text: '#EXT-X-… (manifiesto HLS)',
            reason:
              'Es un manifiesto HLS de un único stream (con segmentos), no una lista de canales. Para verlo, añade su URL como canal en una lista M3U.',
          },
        ],
      },
    };
  }

  report.imported = channels.length;
  if (channels.length === 0) {
    let reason: string;
    if (text.trim() === '') reason = 'El texto está vacío';
    else if (!sawHeader && !sawExtinf) reason = 'El texto no parece una lista M3U (no hay #EXTM3U, #EXTINF ni URLs http/https)';
    else reason = 'La lista no contiene canales importables';
    issues.unshift({ line: 1, text: '', reason });
    if (issues.length > MAX_ISSUES) issues.length = MAX_ISSUES;
  }
  return { channels, report };
}

export function toChannels(listId: string, parsed: ParsedChannel[]): Channel[] {
  const out: Channel[] = new Array(parsed.length);
  for (let i = 0; i < parsed.length; i++) {
    const p = parsed[i];
    out[i] = {
      id: listId + ':' + i,
      listId,
      name: p.name,
      url: p.url,
      tvgId: p.tvgId,
      logo: p.logo,
      group: p.group,
      order: i,
      key: normalizeText(p.group ? p.name + ' ' + p.group : p.name),
    };
  }
  return out;
}

function attrValue(v: string, max: number): string {
  return cleanText(v, max).replace(/["“”]/g, "'");
}

/** M3U limpio: sin comillas dobles ni saltos de línea en los valores, atributos vacíos omitidos. */
export function serializeM3U(channels: Channel[]): string {
  const out: string[] = ['#EXTM3U'];
  for (let i = 0; i < channels.length; i++) {
    const c = channels[i];
    const url = (c.url || '').replace(/[\x00-\x20\x7f\xa0\u2028\u2029]+/g, '').split('|')[0];
    if (!url) continue;
    let head = '#EXTINF:-1';
    const id = attrValue(c.tvgId || '', MAX_ATTR);
    if (id) head += ' tvg-id="' + id + '"';
    const logo = safeLogo(attrValue(c.logo || '', MAX_LOGO));
    if (logo) head += ' tvg-logo="' + logo + '"';
    const group = attrValue(c.group || '', MAX_ATTR);
    if (group) head += ' group-title="' + group + '"';
    const name = cleanText(c.name || '', MAX_NAME) || deriveName(url);
    out.push(head + ',' + name, url);
  }
  return out.join('\n') + '\n';
}

export function formatReport(report: ParseReport): string {
  const a = report.imported;
  const b = report.ignored;
  return a + (a === 1 ? ' canal importado' : ' canales importados') + ', ' + b + (b === 1 ? ' línea ignorada' : ' líneas ignoradas');
}
