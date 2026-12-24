/**
 * Barra «Línea» de películas y series en el móvil: la misma fila que pinta VodActivity en la tele (vod_controls.xml),
 * con el avance que se arrastra con el dedo y un botón para cerrar, que en la tele es Atrás.
 */
import { createAirPlay } from '../airplay';
import { getSettings, updateSettings } from '../settings';
import type { AspectSetting } from '../types';
import { hasOpenDialog, openDialog } from './dialog';
import { h, icon } from './dom';
import type { IconName } from './dom';
import { formatClock } from './shared';

const HIDE_MS = 4000;
const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

interface AudioTrackLike {
  enabled: boolean;
  label: string;
  language: string;
}

export interface VodBar {
  readonly nodes: HTMLElement[];
  /** Título y si hay capítulo antes y después. */
  setItem(title: string, prev: boolean, next: boolean): void;
  destroy(): void;
}

/** 3725 → «1:02:05»; 65 → «1:05». */
export function timeText(sec: number): string {
  const s = Math.max(0, Math.floor(isFinite(sec) ? sec : 0));
  const two = (n: number): string => (n < 10 ? '0' : '') + n;
  const hh = Math.floor(s / 3600);
  const mm = Math.floor(s / 60) % 60;
  return (hh > 0 ? hh + ':' + two(mm) : String(mm)) + ':' + two(s % 60);
}

export function createVodBar(root: HTMLElement, video: HTMLVideoElement, on: { close(): void; go(delta: number): void }): VodBar {
  let hideTimer = 0;
  let dragging = false;

  function button(ic: IconName, label: string, run: () => void, cls = 'player-act'): HTMLButtonElement {
    return h('button', { class: 'btn btn-icon ' + cls, attrs: { type: 'button', 'aria-label': label }, on: { click: () => { run(); show(); } } }, icon(ic));
  }
  const skip = (d: number): void => {
    video.currentTime = Math.max(0, Math.min((video.duration || 0) - 1, video.currentTime + d));
  };

  const play = h('button', { class: 'btn btn-icon player-tvplay', attrs: { type: 'button' }, on: { click: () => { if (video.paused) void video.play().catch(() => undefined); else video.pause(); show(); } } });
  const title = h('span', { class: 'band-t' });
  const time = h('span', { class: 'band-r' });
  const seek = h('input', { class: 'vod-seek', attrs: { type: 'range', min: 0, max: 1000, step: 1, value: 0, 'aria-label': 'Avance' } });
  const fill = h('div', { class: 'band-fill' });
  const prev = button('prev', 'Capítulo anterior', () => on.go(-1));
  const next = button('next', 'Capítulo siguiente', () => on.go(1));
  const air = button('airplay', 'AirPlay', () => { if (airplay) airplay.showPicker(); }, 'player-act hidden');
  const clock = h('div', { class: 'band-clock' });
  const bar = h(
    'div',
    { class: 'player-bottom' },
    h('div', { class: 'player-tvband' }, play, h('div', { class: 'band-info' }, h('div', { class: 'band-line' }, title, time), h('div', { class: 'vod-line' }, h('div', { class: 'band-bar' }, fill), seek))),
    h('div', { class: 'player-tvactions' }, button('back10', 'Atrás 10 segundos', () => skip(-10)), button('fwd10', 'Adelante 10 segundos', () => skip(10)), prev, next, button('aspect', 'Formato de imagen', openFormat), button('settings', 'Audio, subtítulos y velocidad', openOptions), air),
    clock,
  );
  const close = h('button', { class: 'btn btn-icon player-x', attrs: { type: 'button', 'aria-label': 'Cerrar' }, on: { click: on.close } }, icon('close'));
  const wait = h('div', { class: 'player-status' }, h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }), h('div', { class: 'player-status-text', text: 'Cargando…' }));
  const airplay = createAirPlay(window, video, (st) => air.classList.toggle('hidden', !st.available && !st.wireless));

  /* ---------------- menús ---------------- */
  function menu(heading: string, opts: Array<{ label: string; on: boolean; run: () => void }>): void {
    openDialog({
      title: heading,
      className: 'dialog-menu',
      buttons: opts.map((o, i) => ({ label: (o.on ? '✓ ' : '') + o.label, value: String(i), autofocus: o.on })),
      onClose: (r) => {
        if (r !== undefined) opts[Number(r)].run();
        show();
      },
    });
  }
  function openFormat(): void {
    const cur = getSettings().aspect;
    const opt = (id: AspectSetting, label: string): { label: string; on: boolean; run: () => void } => ({ label, on: cur === id, run: () => { updateSettings({ aspect: id }); paintAspect(); } });
    menu('Formato de imagen', [opt('fit', 'Ajustar: se ve entera'), opt('fill', 'Llenar la pantalla: recorta los bordes'), opt('16:9', '16:9')]);
  }
  function openSpeed(): void {
    menu('Velocidad', SPEEDS.map((s) => ({ label: s === 1 ? 'Normal' : String(s).replace('.', ',') + '×', on: video.playbackRate === s, run: () => { video.playbackRate = s; } })));
  }
  function audioTracks(): AudioTrackLike[] {
    return Array.prototype.slice.call((video as unknown as { audioTracks?: ArrayLike<AudioTrackLike> }).audioTracks || []) as AudioTrackLike[];
  }
  function textTracks(): TextTrack[] {
    return (Array.prototype.slice.call(video.textTracks || []) as TextTrack[]).filter((t) => t.kind === 'subtitles' || t.kind === 'captions');
  }
  function openOptions(): void {
    const audio = audioTracks();
    const subs = textTracks();
    const opts: Array<{ label: string; on: boolean; run: () => void }> = [];
    if (audio.length > 1) opts.push({ label: 'Audio', on: false, run: () => menu('Audio', audio.map((t, i) => ({ label: t.label || t.language || 'Pista ' + (i + 1), on: t.enabled, run: () => audio.forEach((x) => { x.enabled = x === t; }) }))) });
    if (subs.length > 0) {
      const pick = (t: TextTrack | null): void => subs.forEach((x) => { x.mode = x === t ? 'showing' : 'disabled'; });
      opts.push({ label: 'Subtítulos', on: false, run: () => menu('Subtítulos', [{ label: 'Sin subtítulos', on: subs.every((x) => x.mode !== 'showing'), run: () => pick(null) }].concat(subs.map((t, i) => ({ label: t.label || t.language || 'Subtítulos ' + (i + 1), on: t.mode === 'showing', run: () => pick(t) })))) });
    }
    if (opts.length === 0) openSpeed();
    else menu('Reproducción', opts.concat({ label: 'Velocidad', on: false, run: openSpeed }));
  }

  /* ---------------- pintar ---------------- */
  function paintAspect(): void {
    const a = getSettings().aspect;
    root.classList.remove('aspect-fit', 'aspect-fill', 'aspect-169');
    root.classList.add(a === 'fill' ? 'aspect-fill' : a === '16:9' ? 'aspect-169' : 'aspect-fit');
  }
  function paintTime(): void {
    const d = isFinite(video.duration) ? video.duration : 0;
    const at = dragging ? (Number(seek.value) / 1000) * d : video.currentTime;
    if (!dragging) seek.value = String(d > 0 ? Math.round((at / d) * 1000) : 0);
    fill.style.width = Number(seek.value) / 10 + '%';
    seek.setAttribute('aria-valuetext', timeText(at) + ' de ' + timeText(d));
    const t = timeText(at) + ' / ' + timeText(d);
    if (time.textContent !== t) time.textContent = t;
    const c = formatClock(new Date());
    if (clock.textContent !== c) clock.textContent = c;
  }
  function paintPlay(): void {
    play.replaceChildren(icon(video.paused ? 'play' : 'pause'));
    play.setAttribute('aria-label', video.paused ? 'Reproducir' : 'Pausar');
    show();
  }
  function setWait(v: boolean): void {
    wait.classList.toggle('hidden', !v);
  }

  /* ---------------- mostrar y esconder ---------------- */
  function show(): void {
    root.classList.remove('hide-ui');
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      if (video.paused || dragging || hasOpenDialog()) show();
      else root.classList.add('hide-ui');
    }, HIDE_MS);
  }
  // En captura: con la barra escondida, un toque solo la enseña, nunca pulsa un botón que no se ve.
  const onTap = (ev: MouseEvent): void => {
    const t = ev.target as HTMLElement;
    if (root.classList.contains('hide-ui')) {
      ev.stopPropagation();
      ev.preventDefault();
      show();
    } else if (!t.closest('button,input,.player-bottom') && !video.paused) {
      window.clearTimeout(hideTimer);
      root.classList.add('hide-ui');
    }
  };
  root.addEventListener('click', onTap, true);

  seek.addEventListener('input', () => {
    dragging = true;
    paintTime();
    show();
  });
  seek.addEventListener('change', () => {
    dragging = false;
    if (isFinite(video.duration)) video.currentTime = (Number(seek.value) / 1000) * video.duration;
    paintTime();
  });
  video.addEventListener('timeupdate', paintTime);
  video.addEventListener('durationchange', paintTime);
  video.addEventListener('play', paintPlay);
  video.addEventListener('pause', paintPlay);
  ['waiting', 'loadstart', 'seeking'].forEach((e) => video.addEventListener(e, () => setWait(true)));
  ['playing', 'canplay', 'seeked', 'emptied'].forEach((e) => video.addEventListener(e, () => setWait(false)));

  paintAspect();
  paintTime();
  paintPlay();

  return {
    nodes: [wait, close, bar],
    setItem(t: string, hasPrev: boolean, hasNext: boolean): void {
      title.textContent = t;
      prev.classList.toggle('hidden', !hasPrev && !hasNext);
      next.classList.toggle('hidden', !hasPrev && !hasNext);
      prev.disabled = !hasPrev;
      next.disabled = !hasNext;
    },
    destroy(): void {
      window.clearTimeout(hideTimer);
      root.removeEventListener('click', onTap, true);
      if (airplay) airplay.destroy();
    },
  };
}
