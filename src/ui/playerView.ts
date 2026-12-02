/**
 * Pantalla del reproductor (compartida por TV y móvil). Pinta el estado del motor (player.ts) y gestiona
 * controles, autoocultado, teclado/mando y el canal anterior/siguiente de la lista desde la que se abrió.
 *
 * Teclado/mando (lo enruta main.ts desde nav.ts):
 *   - Controles ocultos: la primera tecla solo los muestra (Intro, izquierda, derecha). Atrás cierra el reproductor y
 *     las teclas multimedia actúan sin más. DECISIÓN: con los controles ocultos, ↑ = canal siguiente (CH+) y
 *     ↓ = canal anterior (CH−); al cambiar de canal los controles reaparecen.
 *   - Controles visibles: las flechas mueven el foco (nav.ts); cualquier tecla reinicia los 4 s de autoocultado.
 *   - No se ocultan en error, reintento, carga ni pausa. Al ocultarlos el foco pasa al contenedor (nunca se pierde).
 */
import type { AspectSetting, Channel, PlayerState } from '../types';
import { AIRPLAY_ACTIVE_MESSAGE, airPlayNotice, createAirPlay } from '../airplay';
import type { AirPlayController } from '../airplay';
import { createPlayer } from '../player';
import type { Player } from '../player';
import { getSettings, updateSettings } from '../settings';
import { AUTOPLAY_MESSAGE, progressText } from '../playerLogic';
import type { MediaAction, NavAction } from '../nav';
import { isFavorite, recordPlayed, subscribeState, toggleFavorite } from '../state';
import { h, icon, isVisible } from './dom';
import { hasOpenDialog } from './dialog';
import { createLogo, updateLogo } from './logo';
import { toast } from './toast';
import { formatClock, getPlayerExtensions, groupLabel } from './shared';
import type { PlayerViewApi } from './shared';

export interface PlayerViewOptions {
  channel: Channel;
  /** Lista desde la que se abrió: anterior/siguiente se mueven por ella (con vuelta al principio/final). */
  list: Channel[];
  /** El usuario pide cerrar (botón, Atrás): main.ts retira la vista y devuelve el foco. */
  onClose: () => void;
}

export interface PlayerView {
  readonly el: HTMLElement;
  /** Carga el canal (llamar con `el` ya en el DOM). */
  start(): void;
  /** Para el motor, quita listeners, temporizadores y extensiones. No quita `el` del DOM. */
  destroy(): void;
  /** Hook para nav.onPlayerKey: true = tecla consumida. */
  handleKey(action: NavAction, ev: KeyboardEvent): boolean;
  /** Hook para nav.onMedia: true = tecla consumida. */
  handleMedia(action: MediaAction): boolean;
  /** Atrás con el reproductor abierto: si los controles se ven, los oculta (true = consumido); si no, false (cerrar). */
  handleBack(): boolean;
  getChannel(): Channel;
}

const HIDE_MS = 4000;
const ASPECTS: AspectSetting[] = ['fit', 'fill', '16:9'];
const ASPECT_LABEL: { [k: string]: string } = { fit: 'Ajustar', fill: 'Llenar', '16:9': '16:9' };

function raf(fn: () => void): void {
  if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(fn);
  else window.setTimeout(fn, 16);
}

function canFocus(el: HTMLElement | null): el is HTMLElement {
  return !!el && !el.classList.contains('hidden') && !(el as HTMLButtonElement).disabled && isVisible(el) && !el.closest('[aria-hidden="true"]');
}

export function createPlayerView(opts: PlayerViewOptions): PlayerView {
  /* ---------------- lista y canal ---------------- */
  let list = opts.list;
  let index = -1;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === opts.channel || (list[i].url === opts.channel.url && list[i].listId === opts.channel.listId)) {
      index = i;
      break;
    }
  }
  if (index < 0) {
    list = [opts.channel];
    index = 0;
  }
  let channel = opts.channel;
  let state: PlayerState | null = null;
  let destroyed = false;
  let recorded = false;
  let uiVisible = true;
  let hideTimer = 0;
  let clockTimer = 0;
  let persistTimer = 0;
  let lastCtl: HTMLElement | null = null;
  let lastMouse = '';
  const channelListeners: Array<(c: Channel) => void> = [];
  const cleanups: Array<() => void> = [];

  /* ---------------- DOM ---------------- */
  const video = h('video', { class: 'player-video', attrs: { playsinline: '', 'webkit-playsinline': '', preload: 'auto' } });
  video.setAttribute('playsinline', '');
  video.controls = false;
  // ¿Se puede fijar el volumen? (iOS no: solo silenciar.)
  let volumeSettable = true;
  try {
    video.volume = 0.5;
    volumeSettable = Math.abs(video.volume - 0.5) < 0.01;
  } catch (_e) {
    volumeSettable = false;
  }

  function iconBtn(ic: 'close' | 'prev' | 'next', label: string, onClick: () => void, extra?: string): HTMLButtonElement {
    return h('button', { class: 'btn btn-icon' + (extra ? ' ' + extra : ''), attrs: { type: 'button', 'aria-label': label, title: label }, on: { click: onClick } }, icon(ic));
  }

  const closeBtn = iconBtn('close', 'Cerrar reproductor', () => opts.onClose());
  const logo = createLogo();
  const title = h('div', { class: 'player-title' });
  const liveBadge = h('span', { class: 'badge-live' }, h('span', { class: 'dot' }), 'En directo');
  const stateBadge = h('span', { class: 'badge' });
  const groupText = h('span', { class: 'player-group' });
  const meta = h('div', { class: 'player-meta' }, liveBadge, stateBadge, groupText);
  const nowNextSlot = h('div', { class: 'player-nownext' });
  const info = h('div', { class: 'player-info' }, title, meta, nowNextSlot);

  const favOff = icon('starOutline', { size: 28 });
  const favOn = icon('star', { size: 28, class: 'fav-on' });
  const favBtn = h(
    'button',
    { class: 'btn btn-icon player-fav', attrs: { type: 'button' }, on: { click: () => toggleFavorite(channel) } },
    favOff,
    favOn,
  );
  const clock = h('div', { class: 'player-clock' });
  const top = h('div', { class: 'player-top' }, closeBtn, logo, info, favBtn, clock);

  /* centro: carga / reintento / error / autoplay bloqueado */
  const spinner = h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } });
  const errIcon = icon('warning', { size: 48, class: 'player-status-icon' });
  const statusText = h('div', { class: 'player-status-text' });
  const statusSub = h('div', { class: 'player-status-sub' });
  const retryBtn = h('button', { class: 'btn btn-primary', text: 'Reintentar', attrs: { type: 'button' }, on: { click: () => retry() } });
  const skipBtn = h('button', { class: 'btn', text: 'Siguiente canal', attrs: { type: 'button' }, on: { click: () => go(1) } });
  const playNowBtn = h('button', { class: 'btn btn-primary', text: 'Reproducir', attrs: { type: 'button' }, on: { click: () => player.play() } });
  const actions = h('div', { class: 'actions' }, retryBtn, skipBtn, playNowBtn);
  const statusBox = h('div', { class: 'player-status hidden', attrs: { role: 'status', 'aria-live': 'polite' } }, spinner, errIcon, statusText, statusSub, actions);

  /* controles inferiores */
  const prevBtn = iconBtn('prev', 'Canal anterior', () => go(-1));
  const nextBtn = iconBtn('next', 'Canal siguiente', () => go(1));
  const playIcon = icon('play', { size: 32 });
  const pauseIcon = icon('pause', { size: 32, class: 'hidden' });
  const playBtn = h(
    'button',
    { class: 'btn btn-icon btn-lg player-play', attrs: { type: 'button', 'aria-label': 'Reproducir o pausar' }, on: { click: () => togglePlay() } },
    playIcon,
    pauseIcon,
  );
  const volIcon = icon('volume', { size: 28 });
  const muteIcon = icon('mute', { size: 28, class: 'hidden' });
  const muteBtn = h(
    'button',
    { class: 'btn btn-icon player-mute', attrs: { type: 'button', 'aria-label': 'Silenciar' }, on: { click: () => toggleMute() } },
    volIcon,
    muteIcon,
  );
  const volume = h('input', {
    class: 'player-volume' + (volumeSettable ? '' : ' hidden'),
    attrs: { type: 'range', min: 0, max: 100, step: 5, 'aria-label': 'Volumen' },
  });
  const aspectLabel = h('span', { class: 'btn-label' });
  const aspectBtn = h('button', { class: 'btn player-aspect', attrs: { type: 'button' }, on: { click: () => cycleAspect() } }, icon('aspect', { size: 24 }), aspectLabel);
  const audioLabel = h('span', { class: 'btn-label' });
  const audioBtn = h('button', { class: 'btn player-audio hidden', attrs: { type: 'button' }, on: { click: () => cycleAudio() } }, icon('audio', { size: 24 }), audioLabel);
  const airplayBtn = h(
    'button',
    { class: 'btn player-airplay hidden', attrs: { type: 'button', 'aria-label': 'AirPlay', title: 'AirPlay' }, on: { click: () => pickAirPlay() } },
    icon('airplay', { size: 24 }),
    h('span', { class: 'btn-label', text: 'AirPlay' }),
  );
  const controls = h('div', { class: 'player-controls' }, prevBtn, playBtn, nextBtn, muteBtn, volume, aspectBtn, audioBtn, airplayBtn);
  const bottom = h('div', { class: 'player-bottom' }, controls);

  const ui = h('div', { class: 'player-ui' }, top, statusBox, bottom);
  const el = h('div', { class: 'player', attrs: { tabindex: -1, role: 'region', 'aria-label': 'Reproductor', 'data-nav-scope': 'player' } }, video, ui);

  // El motor se crea con el <video> ya dentro de `.player` (así el aspecto se resuelve por CSS).
  const player: Player = createPlayer(video, { getSettings, onState: (s) => onPlayerState(s) });

  /* ---------------- AirPlay (solo Safari) ---------------- */
  let airplayWireless = false;
  const airplay: AirPlayController | null = createAirPlay(window, video, (st) => {
    if (destroyed) return;
    airplayWireless = st.wireless;
    airplayBtn.classList.toggle('hidden', !st.available && !st.wireless);
    airplayBtn.classList.toggle('is-active', st.wireless);
    airplayBtn.setAttribute('aria-pressed', st.wireless ? 'true' : 'false');
    if (st.wireless) {
      toast(AIRPLAY_ACTIVE_MESSAGE, { kind: 'info', duration: 3000 });
      if (!uiVisible) setVisible(true);
      window.clearTimeout(hideTimer);
      hideTimer = 0;
    } else {
      scheduleHide();
    }
    airplayStatus();
  });
  if (airplay) cleanups.push(() => airplay.destroy());

  function airplayStatus(): void {
    airplayBtn.title = airplayWireless ? AIRPLAY_ACTIVE_MESSAGE : 'AirPlay';
    airplayBtn.setAttribute('aria-label', airplayWireless ? AIRPLAY_ACTIVE_MESSAGE : 'AirPlay');
  }

  function pickAirPlay(): void {
    if (!airplay) return;
    const notice = airPlayNotice(state ? state.engine : 'none');
    if (notice) toast(notice, { kind: 'info', duration: 4000 });
    airplay.showPicker();
    showUi();
  }

  /* ---------------- cabecera ---------------- */
  function updateFavIcon(): void {
    const on = isFavorite(channel);
    favOff.classList.toggle('hidden', on);
    favOn.classList.toggle('hidden', !on);
    favBtn.classList.toggle('is-fav', on);
    favBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    const label = on ? 'Quitar de favoritos' : 'Añadir a favoritos';
    favBtn.setAttribute('aria-label', label);
    favBtn.title = label;
  }

  function updateHeader(): void {
    title.textContent = channel.name;
    groupText.textContent = groupLabel(channel.group);
    updateLogo(logo, channel.name, channel.logo);
    nowNextSlot.textContent = '';
    updateFavIcon();
    const multi = list.length > 1;
    prevBtn.disabled = !multi;
    nextBtn.disabled = !multi;
  }

  function updateClock(): void {
    const t = formatClock(new Date());
    if (clock.textContent !== t) clock.textContent = t;
  }

  function updateAspectLabel(): void {
    const a = player.getAspect();
    aspectLabel.textContent = ASPECT_LABEL[a] || 'Ajustar';
    aspectBtn.setAttribute('aria-label', 'Aspecto: ' + (ASPECT_LABEL[a] || 'Ajustar') + '. Pulsa para cambiar');
  }

  function updateVolumeUi(): void {
    const muted = video.muted || video.volume === 0;
    volIcon.classList.toggle('hidden', muted);
    muteIcon.classList.toggle('hidden', !muted);
    muteBtn.setAttribute('aria-label', muted ? 'Activar sonido' : 'Silenciar');
    const v = Math.round(video.volume * 100);
    if (String(v) !== volume.value) volume.value = String(v);
  }

  /* ---------------- visibilidad y foco ---------------- */
  function statusActionsShown(): boolean {
    return !statusBox.classList.contains('hidden') && !actions.classList.contains('hidden');
  }

  function focusControl(): void {
    let target: HTMLElement | null = null;
    if (statusActionsShown()) {
      const order = [retryBtn, playNowBtn, skipBtn];
      for (let i = 0; i < order.length && !target; i++) if (canFocus(order[i])) target = order[i];
    }
    if (!target && canFocus(lastCtl)) target = lastCtl;
    if (!target) target = playBtn;
    try {
      target.focus();
    } catch (_e) {
      /* el elemento aún no es enfocable */
    }
  }

  /** Si el foco quedó en nada (control oculto, <body>), vuelve a un control visible. */
  function fixFocus(): void {
    if (destroyed || hasOpenDialog()) return;
    const ae = document.activeElement as HTMLElement | null;
    const lost = !ae || ae === document.body || (el.contains(ae) && ae !== el && !canFocus(ae));
    if (uiVisible || statusActionsShown()) {
      if (lost) focusControl();
      else if (ae === el && uiVisible) focusControl();
    } else if (lost && document.body.contains(el)) {
      el.focus();
    }
  }

  function setVisible(v: boolean): void {
    uiVisible = v;
    el.classList.toggle('hide-ui', !v);
    top.setAttribute('aria-hidden', v ? 'false' : 'true');
    bottom.setAttribute('aria-hidden', v ? 'false' : 'true');
  }

  function canHide(): boolean {
    return !destroyed && !!state && state.status === 'playing' && !video.paused && !airplayWireless && !hasOpenDialog();
  }

  function scheduleHide(): void {
    window.clearTimeout(hideTimer);
    hideTimer = 0;
    if (!uiVisible || !canHide()) return;
    hideTimer = window.setTimeout(() => {
      hideTimer = 0;
      hideUi();
    }, HIDE_MS);
  }

  function showUi(focus?: boolean): void {
    if (destroyed) return;
    if (!uiVisible) setVisible(true);
    if (focus) focusControl();
    else if (el.contains(document.activeElement) && document.activeElement === el) focusControl();
    scheduleHide();
  }

  function hideUi(): void {
    if (!uiVisible) return;
    if (!canHide()) {
      scheduleHide();
      return;
    }
    const ae = document.activeElement;
    if (ae && ae !== el && el.contains(ae)) el.focus();
    setVisible(false);
  }

  /* ---------------- acciones ---------------- */
  function setChannel(i: number): void {
    index = i;
    channel = list[i];
    recorded = false;
    updateHeader();
    player.load(channel);
    showUi();
    const copy = channelListeners.slice();
    for (let k = 0; k < copy.length; k++) {
      try {
        copy[k](channel);
      } catch (_e) {
        /* una extensión rota no debe tumbar el reproductor */
      }
    }
  }

  function go(delta: number): void {
    const n = list.length;
    if (n <= 1) {
      toast('No hay más canales en esta lista', { kind: 'info', duration: 2000 });
      return;
    }
    setChannel((index + delta + n) % n);
  }

  function retry(): void {
    recorded = false;
    player.retry();
    showUi();
  }

  function togglePlay(): void {
    if (state && state.status === 'error') {
      retry();
      return;
    }
    player.togglePlay();
    showUi();
  }

  function toggleMute(): void {
    player.toggleMute();
    persistVolume();
    showUi();
  }

  function cycleAspect(): void {
    const cur = ASPECTS.indexOf(player.getAspect());
    const next = ASPECTS[(cur + 1) % ASPECTS.length];
    player.setAspect(next);
    updateAspectLabel();
    updateSettings({ aspect: next });
    showUi();
  }

  function cycleAudio(): void {
    const tracks = state ? state.audioTracks : [];
    if (tracks.length < 2) return;
    let cur = 0;
    for (let i = 0; i < tracks.length; i++) if (tracks[i].active) cur = i;
    const next = tracks[(cur + 1) % tracks.length];
    player.setAudioTrack(next.id);
    toast('Audio: ' + next.label, { kind: 'info', duration: 2000 });
    showUi();
  }

  function persistVolume(): void {
    window.clearTimeout(persistTimer);
    persistTimer = window.setTimeout(() => {
      persistTimer = 0;
      if (destroyed) return;
      updateSettings({ volume: Math.round(video.volume * 100) / 100, muted: video.muted });
    }, 400);
  }

  /* ---------------- estado del motor ---------------- */
  function setStatus(kind: 'none' | 'loading' | 'retrying' | 'error' | 'autoplay', text: string, sub: string): void {
    const show = kind !== 'none';
    statusBox.classList.toggle('hidden', !show);
    spinner.classList.toggle('hidden', kind !== 'loading' && kind !== 'retrying');
    errIcon.classList.toggle('hidden', kind !== 'error' && kind !== 'autoplay');
    statusText.textContent = text;
    statusSub.textContent = sub;
    statusSub.classList.toggle('hidden', sub === '');
    retryBtn.classList.toggle('hidden', kind !== 'error');
    skipBtn.classList.toggle('hidden', kind !== 'error' && kind !== 'retrying');
    playNowBtn.classList.toggle('hidden', kind !== 'autoplay');
    actions.classList.toggle('hidden', kind !== 'error' && kind !== 'retrying' && kind !== 'autoplay');
    if (list.length <= 1) skipBtn.classList.add('hidden');
    if (kind === 'error' || kind === 'autoplay' || kind === 'retrying') {
      // Reintentar / Siguiente canal SIEMPRE visibles: los controles se quedan a la vista.
      if (!uiVisible) setVisible(true);
    }
  }

  function onPlayerState(st: PlayerState): void {
    if (destroyed) return;
    const prev = state;
    state = st;
    const s = st.status;
    stateBadge.classList.toggle('hidden', s === 'playing');
    liveBadge.classList.toggle('hidden', s !== 'playing');
    stateBadge.classList.toggle('badge-err', s === 'error');
    if (s === 'loading') stateBadge.textContent = st.attempt > 0 ? 'Reintentando' : 'Cargando…';
    else if (s === 'retrying') stateBadge.textContent = 'Reintentando';
    else if (s === 'error') stateBadge.textContent = 'Error';
    else if (s === 'paused') stateBadge.textContent = 'En pausa';
    else stateBadge.textContent = '';

    const blocked = s === 'paused' && st.error === AUTOPLAY_MESSAGE;
    if (s === 'loading') {
      setStatus('loading', progressText(s, st.attempt, st.maxAttempts), '');
    } else if (s === 'retrying') {
      setStatus('retrying', progressText(s, st.attempt, st.maxAttempts), st.error || '');
    } else if (s === 'error') {
      setStatus('error', 'No se puede reproducir este canal', st.error || 'Error desconocido');
    } else if (blocked) {
      setStatus('autoplay', st.error || AUTOPLAY_MESSAGE, '');
    } else {
      setStatus('none', '', '');
    }

    const playing = s === 'playing' || (s === 'loading' && !video.paused);
    playIcon.classList.toggle('hidden', playing);
    pauseIcon.classList.toggle('hidden', !playing);

    // audio
    const multi = st.audioTracks.length > 1;
    audioBtn.classList.toggle('hidden', !multi);
    if (multi) {
      let active = st.audioTracks[0];
      for (let i = 0; i < st.audioTracks.length; i++) if (st.audioTracks[i].active) active = st.audioTracks[i];
      audioLabel.textContent = active.label;
      audioBtn.setAttribute('aria-label', 'Pista de audio: ' + active.label + '. Pulsa para cambiar');
    }

    if (s === 'playing' && !recorded && st.channel === channel) {
      recorded = true;
      recordPlayed(channel);
    }

    const entering = !prev || prev.status !== s;
    if (entering && (s === 'error' || blocked)) {
      if (!uiVisible) setVisible(true);
      focusControl();
    }
    if (entering && s === 'playing') showUi();
    scheduleHide();
    raf(fixFocus);
  }

  /* ---------------- teclado / mando ---------------- */
  function handleKey(action: NavAction, _ev: KeyboardEvent): boolean {
    if (destroyed) return false;
    if (!uiVisible && !statusActionsShown()) {
      if (action === 'back') return false;
      if (action === 'up') {
        go(1);
        return true;
      }
      if (action === 'down') {
        go(-1);
        return true;
      }
      if (action === 'enter' || action === 'left' || action === 'right') {
        showUi(true);
        return true;
      }
    }
    return false;
  }

  function handleBack(): boolean {
    if (destroyed || !uiVisible || statusActionsShown() || hasOpenDialog()) return false;
    window.clearTimeout(hideTimer);
    hideTimer = 0;
    const ae = document.activeElement;
    if (ae && ae !== el && el.contains(ae)) el.focus();
    setVisible(false);
    return true;
  }

  function handleMedia(action: MediaAction): boolean {
    if (destroyed) return false;
    switch (action) {
      case 'playpause':
        togglePlay();
        return true;
      case 'play':
        if (state && state.status === 'error') retry();
        else player.play();
        showUi();
        return true;
      case 'stop':
        opts.onClose();
        return true;
      case 'chup':
      case 'ffwd':
        go(1);
        return true;
      case 'chdown':
      case 'rewind':
        go(-1);
        return true;
    }
    return false;
  }

  // Cualquier tecla (incluidas las que nav.ts no mapea) muestra los controles o reinicia el temporizador.
  const onAnyKey = (): void => {
    if (destroyed) return;
    if (!uiVisible) showUi();
    else scheduleHide();
  };
  window.addEventListener('keydown', onAnyKey, true);
  cleanups.push(() => window.removeEventListener('keydown', onAnyKey, true));

  const onMouseMove = (ev: MouseEvent): void => {
    const pos = ev.clientX + ',' + ev.clientY;
    if (pos === lastMouse) return;
    lastMouse = pos;
    if (!uiVisible) showUi();
    else scheduleHide();
  };
  el.addEventListener('mousemove', onMouseMove);
  cleanups.push(() => el.removeEventListener('mousemove', onMouseMove));

  // Toque/clic en el fondo: muestra u oculta los controles.
  const onClick = (ev: MouseEvent): void => {
    const t = ev.target as HTMLElement;
    if (t.closest && t.closest('button,input,a,.player-status')) return;
    if (uiVisible && canHide()) hideUi();
    else showUi();
  };
  el.addEventListener('click', onClick);
  cleanups.push(() => el.removeEventListener('click', onClick));

  const onFocusIn = (ev: FocusEvent): void => {
    const t = ev.target as HTMLElement;
    if (t !== el && (top.contains(t) || bottom.contains(t))) lastCtl = t;
  };
  el.addEventListener('focusin', onFocusIn);
  cleanups.push(() => el.removeEventListener('focusin', onFocusIn));

  const onVolInput = (): void => {
    player.setVolume(Number(volume.value) / 100);
    persistVolume();
    scheduleHide();
  };
  volume.addEventListener('input', onVolInput);
  const onVolChange = (): void => {
    updateVolumeUi();
    persistVolume();
  };
  video.addEventListener('volumechange', onVolChange);
  cleanups.push(() => {
    volume.removeEventListener('input', onVolInput);
    video.removeEventListener('volumechange', onVolChange);
  });

  // El vídeo también cambia de estado play/pause por sí solo: refresca el icono.
  const onVideoPlayPause = (): void => {
    const playing = !video.paused && !!state && (state.status === 'playing' || state.status === 'loading');
    playIcon.classList.toggle('hidden', playing);
    pauseIcon.classList.toggle('hidden', !playing);
  };
  video.addEventListener('play', onVideoPlayPause);
  video.addEventListener('pause', onVideoPlayPause);
  cleanups.push(() => {
    video.removeEventListener('play', onVideoPlayPause);
    video.removeEventListener('pause', onVideoPlayPause);
  });

  cleanups.push(
    subscribeState((ev) => {
      if (ev === 'favorites' && !destroyed) updateFavIcon();
    }),
  );

  clockTimer = window.setInterval(updateClock, 15000);
  cleanups.push(() => window.clearInterval(clockTimer));

  /* ---------------- API pública y extensiones ---------------- */
  const api: PlayerViewApi = {
    el,
    nowNextSlot,
    getChannel: () => channel,
    next: () => go(1),
    prev: () => go(-1),
    showControls: () => showUi(),
    close: () => opts.onClose(),
    onChannel(cb) {
      channelListeners.push(cb);
      return () => {
        const i = channelListeners.indexOf(cb);
        if (i >= 0) channelListeners.splice(i, 1);
      };
    },
  };

  updateAspectLabel();
  updateVolumeUi();
  updateClock();
  updateHeader();
  setVisible(true);

  return {
    el,
    getChannel: () => channel,
    start() {
      if (destroyed) return;
      const exts = getPlayerExtensions();
      for (let i = 0; i < exts.length; i++) {
        try {
          const c = exts[i](api);
          if (typeof c === 'function') cleanups.push(c);
        } catch (_e) {
          /* una extensión rota no debe impedir reproducir */
        }
      }
      setChannel(index);
      focusControl();
    },
    destroy() {
      if (destroyed) return;
      if (persistTimer) updateSettings({ volume: Math.round(video.volume * 100) / 100, muted: video.muted });
      destroyed = true;
      window.clearTimeout(hideTimer);
      window.clearTimeout(persistTimer);
      for (let i = 0; i < cleanups.length; i++) {
        try {
          cleanups[i]();
        } catch (_e) {
          /* limpieza best-effort */
        }
      }
      cleanups.length = 0;
      channelListeners.length = 0;
      try {
        player.destroy();
      } catch (_e) {
        /* ya destruido */
      }
    },
    handleKey,
    handleMedia,
    handleBack,
  };
}
