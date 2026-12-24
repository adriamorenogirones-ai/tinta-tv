/**
 * Reproduce películas y episodios. En la app de Android los abre el reproductor nativo (plugin TintaVod: MKV y Dolby);
 * en un navegador, un <video> normal, que solo puede con lo que admita ese navegador.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';
import { isIOS, isNativeApp } from './platform';
import { setLandscape } from './landscape';
import { h } from './ui/dom';
import { createVodBar } from './ui/vodBar';
import { pushBack } from './nav';
import { toast } from './ui/toast';
import { noteWatched, resumeAt, streamUrl, watchedOf } from './vod';
import type { Episode, VodKind, Watched } from './vod';
import type { Playlist } from './types';

interface PlayItem {
  id: string;
  url: string;
  title: string;
}
type Progress = { [id: string]: [number, number] };
interface VodPlugin {
  play(o: { items: PlayItem[]; index: number; positionMs: number }): Promise<{ progress?: unknown; error?: string }>;
  takeProgress(): Promise<{ progress?: unknown }>;
}

let plugin: VodPlugin | null = null;
function native(): VodPlugin | null {
  if (!isNativeApp() || !Capacitor.isPluginAvailable('TintaVod')) return null;
  if (!plugin) plugin = registerPlugin<VodPlugin>('TintaVod');
  return plugin;
}

export interface VodTitle {
  /** Nota del proveedor (0 = no la da). */
  rating?: number;
  kind: VodKind;
  id: string;
  title: string;
  year: string;
  poster: string;
  ext: string;
}

/** Qué se está viendo: si Android cierra la app a media película, al volver a abrirla se sabe a qué apuntar el avance. */
const SESSION = 'tinta.vod.session';
interface Session {
  base: Omit<Watched, 'at' | 'pos'>;
  labels: { [id: string]: string };
}

function toProgress(raw: unknown): Progress {
  const out: Progress = {};
  if (typeof raw !== 'object' || raw === null) return out;
  const r = raw as { [k: string]: unknown };
  Object.keys(r).forEach((k) => {
    const v = r[k];
    if (Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'number' && v[1] > 0) out[k] = v[1] === 1 ? [1, 1] : [Math.round(v[0] / 1000), Math.round(v[1] / 1000)];
  });
  return out;
}

function record(s: Session, p: Progress): void {
  const ids = Object.keys(p);
  if (ids.length === 0) return;
  // El nativo añade los episodios en el orden en que se ven, pero un id numérico se reordena: manda el de la lista.
  const order = Object.keys(s.labels);
  let last = s.base.last;
  ids.forEach((id) => {
    if (s.base.kind === 'series' && (last === '' || p[last] === undefined || order.indexOf('k' + id) > order.indexOf('k' + last))) last = id;
  });
  noteWatched({ ...s.base, last, lastLabel: s.labels['k' + last] || '' }, p);
}

/** Al arrancar: recupera el avance que quedó sin apuntar. */
export function recoverVodProgress(): void {
  const n = native();
  let s: Session | null = null;
  try {
    s = JSON.parse(localStorage.getItem(SESSION) || 'null') as Session | null;
    localStorage.removeItem(SESSION);
  } catch (_e) {
    s = null;
  }
  if (!n || !s) return;
  const ses = s;
  n.takeProgress().then(
    (r) => record(ses, toProgress(r.progress)),
    () => undefined,
  );
}

function start(items: PlayItem[], index: number, pos: number, ses: Session, done: () => void): void {
  const n = native();
  if (n) {
    try {
      localStorage.setItem(SESSION, JSON.stringify(ses));
    } catch (_e) {
      /* sin almacenamiento */
    }
    n.play({ items, index, positionMs: pos * 1000 }).then(
      (r) => {
        record(ses, toProgress(r.progress));
        try {
          localStorage.removeItem(SESSION);
        } catch (_e) {
          /* sin almacenamiento */
        }
        if (r.error) toast(r.error, { kind: 'error', duration: 6000 });
        done();
      },
      () => {
        toast('No se ha podido abrir el reproductor.', { kind: 'error' });
        done();
      },
    );
    return;
  }
  // En el iPhone, el <video> del sistema: abre MP4, pero no MKV.
  if (isNativeApp() && !isIOS()) {
    toast('Para ver películas y series hay que actualizar la app de Tinta TV en este aparato.', { kind: 'warn', duration: 7000 });
    done();
    return;
  }
  webPlayer(items, index, pos, ses, done);
}

export function playMovie(p: Playlist, m: VodTitle, fromStart: boolean, done: () => void): void {
  const w = watchedOf(p.id, 'movie', m.id);
  const at = fromStart || !w ? 0 : resumeAt(w.pos[m.id]);
  const base = { listId: p.id, kind: m.kind, id: m.id, title: m.title, year: m.year, poster: m.poster, ext: m.ext, last: '', lastLabel: '' };
  start([{ id: m.id, url: streamUrl(p, 'movie', m.id, m.ext), title: m.title }], 0, at, { base, labels: {} }, done);
}

export function episodeLabel(e: Episode): string {
  return (e.season === 0 ? 'Especial ' : 'T' + e.season + ' E') + e.number;
}

/** Desde un episodio, con los siguientes detrás: al acabar uno empieza el otro. */
export function playEpisode(p: Playlist, m: VodTitle, eps: Episode[], index: number, done: () => void): void {
  const w = watchedOf(p.id, 'series', m.id);
  const labels: { [id: string]: string } = {};
  const items = eps.map((e) => {
    labels['k' + e.id] = episodeLabel(e);
    return { id: e.id, url: streamUrl(p, 'series', e.id, e.ext), title: m.title + ' · ' + episodeLabel(e) + ' · ' + e.title };
  });
  const cur = eps[index];
  const base = { listId: p.id, kind: m.kind, id: m.id, title: m.title, year: m.year, poster: m.poster, ext: m.ext, last: cur.id, lastLabel: labels['k' + cur.id] };
  start(items, index, w ? resumeAt(w.pos[cur.id]) : 0, { base, labels }, done);
}

/* ───────────────────────── Navegador ───────────────────────── */

function webPlayer(items: PlayItem[], index: number, pos: number, ses: Session, done: () => void): void {
  let i = index;
  let closed = false;
  const progress: Progress = {};
  // En el móvil, la barra de Tinta TV; en el navegador de una tele, los controles del sistema, que ya van con el mando.
  const own = document.documentElement.classList.contains('mode-mobile');
  const video = h('video', { class: 'player-video', attrs: { controls: own ? null : '', playsinline: '', autoplay: '', tabindex: own ? -1 : 0 } });
  const el = h('div', { class: 'player webvod', attrs: { 'data-nav-scope': 'player' } }, video);
  const bar = own ? createVodBar(el, video, { close: () => close(''), go: (d) => jump(d) }) : null;
  if (bar) bar.nodes.forEach((n) => el.appendChild(n));
  else el.appendChild(h('button', { class: 'btn webvod-close', text: 'Cerrar', attrs: { type: 'button' }, on: { click: () => close('') } }));
  const note = (): void => {
    if (video.duration > 0 && isFinite(video.duration)) progress[items[i].id] = [Math.round(video.currentTime), Math.round(video.duration)];
  };
  const off = pushBack(() => close(''));
  function jump(d: number): void {
    if (!items[i + d]) return;
    note();
    i += d;
    load(resumeAt(progress[items[i].id]));
  }
  function load(at: number): void {
    if (bar) bar.setItem(items[i].title, i > 0, i + 1 < items.length);
    video.src = items[i].url;
    video.onloadedmetadata = () => {
      if (at > 0) video.currentTime = at;
    };
  }
  function close(error: string): void {
    if (closed) return;
    closed = true;
    setLandscape(false);
    off();
    note();
    if (bar) bar.destroy();
    video.onerror = null;
    video.removeAttribute('src');
    video.load();
    if (el.parentNode) el.parentNode.removeChild(el);
    record(ses, progress);
    if (error) toast(error, { kind: 'error', duration: 7000 });
    done();
  }
  video.onended = () => {
    note();
    if (i + 1 < items.length) {
      i++;
      load(0);
    } else close('');
  };
  video.onerror = () => close((isIOS() ? 'El iPhone' : 'Este navegador') + ' no puede con el formato de este título. En la app de la tele sí se ve.');
  (document.getElementById('app') || document.body).appendChild(el);
  setLandscape(true);
  load(pos);
  video.focus();
}
