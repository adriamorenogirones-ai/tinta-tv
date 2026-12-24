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
 *
 * Solo TV (clase `mode-tv` en <html>; el móvil conserva su capa de siempre): arriba ← «número · nombre» En directo hora y
 * favorito; abajo, banda con reproducir/pausa, logo, Ahora (con progreso y horas) y Siguiente de la guía, y una fila de
 * acciones (Canal anterior, Lista de canales, Formato, Audio, Siguiente canal). «Lista de canales» abre un panel lateral
 * con la lista actual para cambiar de canal sin salir del vídeo. Con los controles ocultos, ↑/↓ cambian de canal y
 * aparece un rótulo compacto abajo unos segundos; las teclas 0-9 saltan a un número de canal (a los 1,5 s).
 * Si se abrió con un motor prestado (EngineLoan, desde la vista previa de «TV en directo»), usa ese <video> y ese motor
 * sin volver a cargar, y al cerrar los devuelve.
 */
import type { AspectSetting, Channel, PlayerState } from '../types';
import { AIRPLAY_ACTIVE_MESSAGE, airPlayNotice, createAirPlay } from '../airplay';
import type { AirPlayController } from '../airplay';
import { createPlayer } from '../player';
import { versionCount } from '../versionStore';
import { createVersionGuard } from './versionGuard';
import { openVersions } from './versionsView';
import { onSleepChange, openSleepMenu, sleepLabel } from './sleepTimer';
import type { Player } from '../player';
import { getSettings, updateSettings } from '../settings';
import { getNowNext, subscribeEpg } from '../epg';
import { appendDigit, channelIndexForNumber, describeNowNext, digitOfKey, nowLineText } from '../tvLogic';
import type { BandInfo } from '../tvLogic';
import { AUTOPLAY_MESSAGE, canHideBars, progressText } from '../playerLogic';
import type { MediaAction, NavAction } from '../nav';
import { isFavorite, recordPlayed, subscribeState, toggleFavorite } from '../state';
import { h, icon, isVisible } from './dom';
import { hasOpenDialog } from './dialog';
import { createLogo, updateLogo } from './logo';
import { toast } from './toast';
import { createTvChannelRenderer, formatClock, getPlayerExtensions, groupLabel, remPitch } from './shared';
import type { EngineLoan, PlayerViewApi } from './shared';
import { createNowLines } from './nowLines';
import { createVirtualList } from './virtualList';
import type { VirtualList } from './virtualList';

export interface PlayerViewOptions {
  channel: Channel;
  /** Lista desde la que se abrió: anterior/siguiente se mueven por ella (con vuelta al principio/final). */
  list: Channel[];
  /** Motor de vídeo prestado por la vista previa de TV: se reutiliza en vez de crear otro. */
  engine?: EngineLoan;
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
/** Rótulo compacto al cambiar de canal con los controles ocultos (solo TV). */
const ZAP_MS = 3500;
/** Espera tras la última cifra antes de saltar al número de canal tecleado. */
const DIGIT_MS = 1500;
const PANEL_ROW_REM = 3.2;

function isTv(): boolean {
  return document.documentElement.classList.contains('mode-tv');
}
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
  const loan = opts.engine || null;
  let zapping = false;
  /** true durante el evento de teclado que nav.ts / este reproductor ya han resuelto (no debe volver a mostrar los controles). */
  let keyConsumed = false;
  let zapTimer = 0;
  let digitTimer = 0;
  let digitBuf = '';
  let panelOpen = false;
  let panelVl: VirtualList<Channel> | null = null;
  let bandToken = 0;
  const nowLines = createNowLines();
  const channelListeners: Array<(c: Channel) => void> = [];
  const cleanups: Array<() => void> = [];

  /* ---------------- DOM ---------------- */
  const video = loan ? loan.video : h('video', { class: 'player-video', attrs: { playsinline: '', 'webkit-playsinline': '', preload: 'auto' } });
  video.setAttribute('playsinline', '');
  video.controls = false;
  // ¿Se puede fijar el volumen? (iOS no: solo silenciar.) Con un motor prestado no se toca el volumen.
  let volumeSettable = true;
  if (!loan) {
    try {
      video.volume = 0.5;
      volumeSettable = Math.abs(video.volume - 0.5) < 0.01;
    } catch (_e) {
      volumeSettable = false;
    }
  }

  function iconBtn(ic: 'prev' | 'next', label: string, onClick: () => void, extra?: string): HTMLButtonElement {
    return h('button', { class: 'btn btn-icon' + (extra ? ' ' + extra : ''), attrs: { type: 'button', 'aria-label': label, title: label }, on: { click: onClick } }, icon(ic));
  }

  const tv = isTv();
  const closeBtn = h(
    'button',
    { class: 'btn btn-icon', attrs: { type: 'button', 'aria-label': tv ? 'Volver' : 'Cerrar reproductor', title: tv ? 'Volver' : 'Cerrar reproductor' }, on: { click: () => opts.onClose() } },
    icon('close', { class: 'ic-m' }),
    icon('back', { class: 'ic-tv' }),
  );
  const logo = createLogo();
  const titleNum = h('span', { class: 'player-num' });
  const titleText = h('span', { class: 'player-name' });
  const title = h('div', { class: 'player-title' }, titleNum, titleText);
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
  const verLabel = h('span', { class: 'btn-label' });
  const verBtn = h('button', { class: 'btn hidden', attrs: { type: 'button', title: 'Versiones del canal' }, on: { click: () => showVersions() } }, icon('layers', { size: 24 }), verLabel);
  const subsLabel = h('span', { class: 'btn-label' });
  const subsBtn = h('button', { class: 'btn hidden', attrs: { type: 'button' }, on: { click: () => cycleSubs() } }, icon('subtitles', { size: 24 }), subsLabel);
  const sleepText = h('span', { class: 'btn-label' });
  const sleepBtn = h('button', { class: 'btn', attrs: { type: 'button' }, on: { click: () => openSleepMenu(programmeEnd) } }, icon('moon', { size: 24 }), sleepText);
  const controls = h('div', { class: 'player-controls' }, prevBtn, playBtn, nextBtn, muteBtn, volume, aspectBtn, audioBtn, subsBtn, verBtn, sleepBtn, airplayBtn);

  /* TV: banda informativa (reproducir/pausa, logo, Ahora con progreso, Siguiente) y fila de acciones con icono + texto. */
  const tvPlayIcon = icon('play', { size: 32 });
  const tvPauseIcon = icon('pause', { size: 32, class: 'hidden' });
  const tvPlayBtn = h(
    'button',
    { class: 'btn btn-icon player-tvplay', attrs: { type: 'button', 'aria-label': 'Reproducir o pausar' }, on: { click: () => togglePlay() } },
    tvPlayIcon,
    tvPauseIcon,
  );
  const bandLogo = createLogo('player-band-logo');
  const bandK1 = h('span', { class: 'band-k' });
  const bandT1 = h('span', { class: 'band-t' });
  const bandR1 = h('span', { class: 'band-r' });
  const bandFill = h('div', { class: 'band-fill' });
  const bandBar = h('div', { class: 'band-bar hidden', attrs: { role: 'progressbar', 'aria-label': 'Progreso del programa actual', 'aria-valuemin': 0, 'aria-valuemax': 100 } }, bandFill);
  const bandK2 = h('span', { class: 'band-k' });
  const bandT2 = h('span', { class: 'band-t' });
  const bandR2 = h('span', { class: 'band-r' });
  const bandCh = h('div', { class: 'band-ch' });
  const bandState = h('span', { class: 'badge band-state hidden' });
  const bandClock = h('div', { class: 'band-clock' });
  const bandInfo = h(
    'div',
    { class: 'band-info' },
    h('div', { class: 'band-top' }, bandCh, bandState),
    h('div', { class: 'band-line' }, bandK1, bandT1, bandR1),
    bandBar,
    h('div', { class: 'band-line band-line-2' }, bandK2, bandT2, bandR2),
  );
  const tvBand = h('div', { class: 'player-tvband' }, tvPlayBtn, bandLogo, bandInfo, bandClock);

  function actionBtn(ic: 'starOutline' | 'prev' | 'next' | 'menu' | 'aspect' | 'audio' | 'airplay' | 'layers' | 'subtitles' | 'moon', label: string, onClick: () => void, extra?: string): { btn: HTMLButtonElement; label: HTMLElement } {
    const lab = h('span', { class: 'btn-label', text: label });
    const btn = h('button', { class: 'btn player-act' + (extra ? ' ' + extra : ''), attrs: { type: 'button' }, on: { click: onClick } }, icon(ic, { size: 22 }), lab);
    return { btn, label: lab };
  }
  const aPrev = actionBtn('prev', 'Anterior', () => go(-1));
  const aList = actionBtn('menu', 'Canales', () => openPanel());
  const aAspect = actionBtn('aspect', 'Formato', () => cycleAspect());
  const aAudio = actionBtn('audio', 'Audio', () => cycleAudio(), 'hidden');
  const aAir = actionBtn('airplay', 'AirPlay', () => pickAirPlay(), 'hidden');
  const aVer = actionBtn('layers', 'Versiones', () => showVersions(), 'hidden');
  const aSubs = actionBtn('subtitles', 'Subtítulos', () => cycleSubs(), 'hidden');
  const aSleep = actionBtn('moon', 'Temporizador', () => openSleepMenu(programmeEnd));
  const aNext = actionBtn('next', 'Siguiente', () => go(1));
  const aFav = actionBtn('starOutline', 'Favorito', () => toggleFavorite(channel), 'player-actfav');
  const tvActions = h('div', { class: 'player-tvactions' }, aPrev.btn, aList.btn, aFav.btn, aVer.btn, aAspect.btn, aAudio.btn, aSubs.btn, aSleep.btn, aAir.btn, aNext.btn);

  const bottom = h('div', { class: 'player-bottom' }, controls, tvBand, tvActions);

  /* TV: rótulo compacto al cambiar de canal con los controles ocultos, número tecleado y panel lateral. */
  const zapNum = h('span', { class: 'zap-num' });
  const zapLogo = createLogo('zap-logo');
  const zapName = h('div', { class: 'zap-name' });
  const zapNow = h('div', { class: 'zap-now' });
  const zap = h('div', { class: 'player-zap hidden', attrs: { role: 'status', 'aria-live': 'polite' } }, zapNum, zapLogo, h('div', { class: 'zap-text' }, zapName, zapNow));
  const digitsNum = h('div', { class: 'digits-num' });
  const digitsSub = h('div', { class: 'digits-sub' });
  const digits = h('div', { class: 'player-digits hidden', attrs: { role: 'status', 'aria-live': 'polite' } }, digitsNum, digitsSub);
  const panelList = h('div', { class: 'player-panel-list' });
  const panelTitle = h('div', { class: 'player-panel-title', text: 'Lista de canales' });
  const panel = h('aside', { class: 'player-panel hidden', attrs: { 'aria-label': 'Lista de canales' } }, panelTitle, panelList);

  const subsBox = h('div', { class: 'player-subs hidden' });
  const ui = h('div', { class: 'player-ui' }, top, statusBox, bottom, zap, digits);
  const el = h('div', { class: 'player', attrs: { tabindex: -1, role: 'region', 'aria-label': 'Reproductor', 'data-nav-scope': 'player' } }, subsBox, ui, panel);
  // El <video> va primero dentro de `.player` (así el aspecto se resuelve por CSS). Con un motor prestado se mueve en start().
  if (!loan) el.insertBefore(video, el.firstChild);

  // El motor se crea con el <video> ya dentro de `.player`.
  const player: Player = loan ? loan.player : createPlayer(video, { getSettings, onState: (s) => onPlayerState(s) });

  /* ---------------- versiones del canal, subtítulos y temporizador ---------------- */
  let programmeEnd = 0;
  const guard = createVersionGuard({ player, onSwitch: (ch) => showAs(ch) });
  cleanups.push(() => guard.destroy());
  player.setOnSubtitle((t) => {
    subsBox.textContent = t;
    subsBox.classList.toggle('hidden', t === '');
  });
  cleanups.push(() => player.setOnSubtitle(null));
  function paintSleep(): void {
    sleepText.textContent = sleepLabel();
    aSleep.label.textContent = sleepLabel();
  }
  cleanups.push(onSleepChange(paintSleep));

  /** El canal que se ve pasa a ser otra versión del mismo (sin tocar el motor). */
  function showAs(ch: Channel): void {
    channel = ch;
    recorded = false;
    for (let i = 0; i < list.length; i++) {
      if (list[i].url === ch.url && list[i].listId === ch.listId) {
        index = i;
        break;
      }
    }
    updateHeader();
    refreshBand(false);
    notifyChannel();
  }

  function showVersions(): void {
    window.clearTimeout(hideTimer);
    openVersions({
      channel,
      release: () => player.stop(),
      onPick: (ch) => {
        if (destroyed) return;
        const st = player.getState();
        if (st.channel && st.channel.url === ch.url && st.status === 'playing') return;
        guard.begin(ch);
        showAs(ch);
        player.load(ch);
        showUi();
      },
      onCancel: (tested) => {
        if (destroyed) return;
        if (tested) {
          guard.begin(channel);
          player.load(channel);
        }
        showUi();
      },
    });
  }

  function cycleSubs(): void {
    const tracks = state ? state.subtitleTracks : [];
    if (tracks.length === 0) return;
    let cur = -1;
    for (let i = 0; i < tracks.length; i++) if (tracks[i].active) cur = i;
    const next = cur + 1 < tracks.length ? tracks[cur + 1] : null;
    player.setSubtitleTrack(next ? next.id : -1);
    toast(next ? 'Subtítulos: ' + next.label : 'Subtítulos desactivados', { kind: 'info', duration: 2000 });
    showUi();
  }

  /* ---------------- AirPlay (solo Safari) ---------------- */
  let airplayWireless = false;
  const airplay: AirPlayController | null = createAirPlay(window, video, (st) => {
    if (destroyed) return;
    airplayWireless = st.wireless;
    airplayBtn.classList.toggle('hidden', !st.available && !st.wireless);
    airplayBtn.classList.toggle('is-active', st.wireless);
    airplayBtn.setAttribute('aria-pressed', st.wireless ? 'true' : 'false');
    aAir.btn.classList.toggle('hidden', !st.available && !st.wireless);
    aAir.btn.classList.toggle('is-active', st.wireless);
    aAir.btn.setAttribute('aria-pressed', st.wireless ? 'true' : 'false');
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
    aFav.label.textContent = on ? 'Quitar favorito' : 'Favorito';
    aFav.btn.classList.toggle('is-fav', on);
  }

  function updateHeader(): void {
    titleNum.textContent = String(index + 1) + ' · ';
    titleText.textContent = channel.name;
    bandCh.textContent = String(index + 1) + ' · ' + channel.name;
    groupText.textContent = groupLabel(channel.group);
    updateLogo(logo, channel.name, channel.logo);
    updateLogo(bandLogo, channel.name, channel.logo);
    updateLogo(zapLogo, channel.name, channel.logo);
    nowNextSlot.textContent = '';
    updateFavIcon();
    const multi = list.length > 1;
    prevBtn.disabled = !multi;
    nextBtn.disabled = !multi;
    aPrev.btn.disabled = !multi;
    aNext.btn.disabled = !multi;
    aList.btn.disabled = !multi;
    const n = versionCount(channel);
    verBtn.classList.toggle('hidden', n < 2);
    aVer.btn.classList.toggle('hidden', n < 2);
    verLabel.textContent = 'Versiones (' + n + ')';
    aVer.label.textContent = 'Versiones (' + n + ')';
  }

  /* ---------------- TV: banda ahora/siguiente y rótulo de zapping ---------------- */
  function setText(node: HTMLElement, t: string): void {
    if (node.textContent !== t) node.textContent = t;
  }

  function paintBand(info: BandInfo | null): void {
    const hasNow = !!info && info.nowTitle !== '';
    if (hasNow && info) {
      setText(bandK1, 'Ahora:');
      setText(bandT1, info.nowTitle);
      setText(bandR1, info.nowRange);
      bandBar.classList.remove('hidden');
      bandBar.setAttribute('aria-valuenow', String(info.pct));
      bandFill.style.width = info.pct + '%';
    } else {
      setText(bandK1, '');
      setText(bandT1, channel.name);
      setText(bandR1, '');
      bandBar.classList.add('hidden');
    }
    if (info && info.nextTitle !== '') {
      setText(bandK2, 'Siguiente:');
      setText(bandT2, info.nextTitle);
      setText(bandR2, info.nextRange);
    } else {
      setText(bandK2, '');
      setText(bandT2, groupLabel(channel.group));
      setText(bandR2, '');
    }
  }

  /** Cambio de canal: nombre y grupo al momento; la guía llega después (y se repinta cada minuto). */
  function refreshBand(reset: boolean): void {
    const ch = channel;
    const tok = ++bandToken;
    if (reset) {
      paintBand(null);
      setText(zapNow, '');
    }
    getNowNext(ch).then(
      (nn) => {
        if (destroyed || tok !== bandToken || ch !== channel) return;
        programmeEnd = nn.now ? nn.now.stop : 0;
        paintBand(nn.now || nn.next ? describeNowNext(nn, Date.now()) : null);
        setText(zapNow, nowLineText(nn) || '');
      },
      () => undefined,
    );
  }

  function hideZap(): void {
    window.clearTimeout(zapTimer);
    zapTimer = 0;
    zap.classList.add('hidden');
  }

  function showZap(): void {
    setText(zapNum, String(index + 1));
    setText(zapName, channel.name);
    zap.classList.remove('hidden');
    window.clearTimeout(zapTimer);
    zapTimer = window.setTimeout(hideZap, ZAP_MS);
  }

  function hideDigits(): void {
    window.clearTimeout(digitTimer);
    digitTimer = 0;
    digitBuf = '';
    digits.classList.add('hidden');
  }

  /** Teclado numérico (TV): acumula cifras y a los 1,5 s salta al canal con ese número de la lista. */
  function digitKey(d: string): void {
    const next = appendDigit(digitBuf, d);
    if (next === digitBuf && digitBuf !== '') return;
    digitBuf = next;
    if (digitBuf === '') return;
    const i = channelIndexForNumber(digitBuf, list.length);
    setText(digitsNum, digitBuf);
    setText(digitsSub, i >= 0 ? list[i].name : 'No hay ese canal');
    digits.classList.remove('hidden');
    window.clearTimeout(digitTimer);
    digitTimer = window.setTimeout(() => {
      digitTimer = 0;
      const buf = digitBuf;
      hideDigits();
      const idx = channelIndexForNumber(buf, list.length);
      if (idx >= 0 && idx !== index && !destroyed) setChannel(idx);
    }, DIGIT_MS);
  }

  function setPlayIcons(playing: boolean): void {
    playIcon.classList.toggle('hidden', playing);
    pauseIcon.classList.toggle('hidden', !playing);
    tvPlayIcon.classList.toggle('hidden', playing);
    tvPauseIcon.classList.toggle('hidden', !playing);
  }

  function updateClock(): void {
    const t = formatClock(new Date());
    if (clock.textContent !== t) clock.textContent = t;
    if (bandClock.textContent !== t) bandClock.textContent = t;
  }

  function updateAspectLabel(): void {
    const a = player.getAspect();
    aspectLabel.textContent = ASPECT_LABEL[a] || 'Ajustar';
    aspectBtn.setAttribute('aria-label', 'Aspecto: ' + (ASPECT_LABEL[a] || 'Ajustar') + '. Pulsa para cambiar');
    aAspect.label.textContent = 'Formato: ' + (ASPECT_LABEL[a] || 'Ajustar');
    aAspect.btn.setAttribute('aria-label', 'Formato de imagen: ' + (ASPECT_LABEL[a] || 'Ajustar') + '. Pulsa para cambiar');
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
    if (!target) target = canFocus(playBtn) ? playBtn : tvPlayBtn;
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
    if (v) hideZap();
  }

  function canHide(): boolean {
    return !destroyed && !!state && canHideBars(state.status, video.paused, recorded) && !airplayWireless && !hasOpenDialog() && !panelOpen;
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
    zapping = false;
    if (!uiVisible) setVisible(true);
    hideZap();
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
    programmeEnd = 0;
    guard.begin(channel);
    player.load(channel);
    if (isTv() && !uiVisible) {
      // TV con los controles ocultos: solo un rótulo compacto unos segundos (los controles no reaparecen).
      zapping = true;
      showZap();
    } else showUi();
    refreshBand(true);
    notifyChannel();
  }

  function notifyChannel(): void {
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
    guard.begin(channel);
    player.load(channel);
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
    // Canal roto con otras versiones: el guardián ya está cargando la siguiente (y su estado ya se ha pintado).
    if (guard.onState(st)) return;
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
    bandState.textContent = stateBadge.textContent;
    bandState.classList.toggle('hidden', s === 'playing');

    const blocked = s === 'paused' && st.error === AUTOPLAY_MESSAGE;
    if (s === 'loading') {
      setStatus('loading', progressText(s, st.attempt, st.maxAttempts), '');
    } else if (s === 'retrying') {
      setStatus('retrying', progressText(s, st.attempt, st.maxAttempts), st.error || '');
    } else if (s === 'error') {
      setStatus('error', 'No se puede reproducir este canal', guard.verdict() || st.error || 'Error desconocido');
    } else if (blocked) {
      setStatus('autoplay', st.error || AUTOPLAY_MESSAGE, '');
    } else {
      setStatus('none', '', '');
    }

    const playing = s === 'playing' || (s === 'loading' && !video.paused);
    setPlayIcons(playing);

    // audio
    const multi = st.audioTracks.length > 1;
    audioBtn.classList.toggle('hidden', !multi);
    aAudio.btn.classList.toggle('hidden', !multi);
    if (multi) {
      let active = st.audioTracks[0];
      for (let i = 0; i < st.audioTracks.length; i++) if (st.audioTracks[i].active) active = st.audioTracks[i];
      audioLabel.textContent = active.label;
      audioBtn.setAttribute('aria-label', 'Pista de audio: ' + active.label + '. Pulsa para cambiar');
      aAudio.label.textContent = 'Audio: ' + active.label;
      aAudio.btn.setAttribute('aria-label', 'Pista de audio: ' + active.label + '. Pulsa para cambiar');
    }

    const subs = st.subtitleTracks;
    subsBtn.classList.toggle('hidden', subs.length === 0);
    aSubs.btn.classList.toggle('hidden', subs.length === 0);
    if (subs.length > 0) {
      let on = '';
      for (let i = 0; i < subs.length; i++) if (subs[i].active) on = subs[i].label;
      subsLabel.textContent = on || 'Subtítulos';
      aSubs.label.textContent = 'Subtítulos: ' + (on || 'no');
    }

    const started = s === 'playing' && !recorded && st.channel === channel;
    if (started) {
      recorded = true;
      recordPlayed(channel);
    }

    const entering = !prev || prev.status !== s;
    if (entering && (s === 'error' || blocked)) {
      if (!uiVisible) setVisible(true);
      focusControl();
    }
    if (entering && s === 'playing') {
      // Zapping en TV con los controles ocultos: el rótulo basta, no se muestran los controles al empezar a emitir.
      // Tampoco al volver de un corte o de una pausa: solo cuando el canal arranca.
      if (zapping && !uiVisible) zapping = false;
      else if (started) showUi();
    }
    // Sin reiniciar la cuenta: con cortes llegan avisos cada poco y las barras no se esconderían nunca.
    if (!hideTimer) scheduleHide();
    raf(fixFocus);
  }

  /* ---------------- TV: panel lateral «Lista de canales» ---------------- */
  function openPanel(): void {
    if (destroyed || panelOpen || list.length <= 1) return;
    panelOpen = true;
    window.clearTimeout(hideTimer);
    hideTimer = 0;
    panel.classList.remove('hidden');
    const vl = createVirtualList<Channel>(panelList, {
      rowHeight: remPitch(PANEL_ROW_REM),
      renderer: createTvChannelRenderer({
        isFavorite,
        isCurrent: (c) => c === channel,
        nowLine: (c, set) => nowLines.line(c, set),
      }),
      onActivate: (i) => {
        closePanel(true);
        if (i !== index) setChannel(i);
      },
    });
    panelVl = vl;
    vl.setItems(list);
    vl.refresh();
    vl.focusIndex(index);
  }

  function closePanel(refocus: boolean): void {
    if (!panelOpen) return;
    panelOpen = false;
    const vl = panelVl;
    panelVl = null;
    if (vl) vl.destroy();
    panel.classList.add('hidden');
    if (refocus && canFocus(aList.btn)) {
      try {
        aList.btn.focus();
      } catch (_e) {
        /* el botón aún no es enfocable */
      }
    }
    scheduleHide();
    raf(fixFocus);
  }

  /* ---------------- teclado / mando ---------------- */
  function markConsumed(): void {
    keyConsumed = true;
    window.setTimeout(() => {
      keyConsumed = false;
    }, 0);
  }

  function handleKey(action: NavAction, _ev: KeyboardEvent): boolean {
    if (destroyed) return false;
    if (panelOpen) {
      // El panel se queda con las flechas: el foco no puede escaparse a los botones que quedan debajo.
      if (action === 'left' || action === 'right') return true;
      if (action === 'up' || action === 'down') {
        const vl = panelVl;
        if (vl) {
          if (vl.getFocusedIndex() < 0) vl.focusIndex(index);
          else vl.moveFocus(action);
        }
        return true;
      }
      return false;
    }
    if (!uiVisible && !statusActionsShown()) {
      if (action === 'back') return false;
      if (action === 'up') {
        markConsumed();
        go(1);
        return true;
      }
      if (action === 'down') {
        markConsumed();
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
    if (destroyed) return false;
    if (panelOpen) {
      closePanel(true);
      return true;
    }
    if (digitBuf !== '') {
      hideDigits();
      return true;
    }
    if (!uiVisible || statusActionsShown() || hasOpenDialog()) return false;
    window.clearTimeout(hideTimer);
    hideTimer = 0;
    const ae = document.activeElement;
    if (ae && ae !== el && el.contains(ae)) el.focus();
    setVisible(false);
    markConsumed();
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
  const onAnyKey = (ev: KeyboardEvent): void => {
    if (destroyed) return;
    if (isTv() && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !hasOpenDialog() && !panelOpen) {
      const d = digitOfKey(ev);
      if (d !== null) {
        digitKey(d);
        scheduleHide();
        return;
      }
    }
    // Una tecla que nav.ts o el reproductor ya han consumido (Atrás oculta los controles, ↑/↓ cambian de canal) no los
    // vuelve a mostrar: este listener corre DESPUÉS del de nav.ts sobre el mismo evento.
    if (!uiVisible) {
      if (!ev.defaultPrevented && !keyConsumed) showUi();
    } else scheduleHide();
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
    setPlayIcons(playing);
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

  clockTimer = window.setInterval(() => {
    updateClock();
    paintSleep();
    refreshBand(false);
  }, 15000);
  cleanups.push(() => window.clearInterval(clockTimer));
  cleanups.push(
    subscribeEpg(() => {
      if (!destroyed) refreshBand(false);
    }),
  );
  cleanups.push(() => {
    window.clearTimeout(zapTimer);
    window.clearTimeout(digitTimer);
    nowLines.destroy();
    if (panelVl) {
      panelVl.destroy();
      panelVl = null;
    }
  });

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
  paintSleep();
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
      if (loan) {
        // Motor prestado: se mueve el MISMO <video> aquí (sigue dentro del documento: no se interrumpe) y se toma su estado.
        el.insertBefore(video, el.firstChild);
        player.setOnState((s) => onPlayerState(s));
        player.setAspect(getSettings().aspect);
        updateAspectLabel();
        loan.adopted();
        guard.begin(channel);
        const st = player.getState();
        if (st.channel === channel && st.status !== 'idle') {
          updateHeader();
          refreshBand(true);
          onPlayerState(st);
          notifyChannel();
        } else setChannel(index);
        focusControl();
        return;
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
      let kept = false;
      if (loan) {
        try {
          kept = loan.giveBack(video, player, channel);
        } catch (_e) {
          kept = false;
        }
      }
      if (!kept) {
        try {
          player.destroy();
        } catch (_e) {
          /* ya destruido */
        }
      }
    },
    handleKey,
    handleMedia,
    handleBack,
  };
}
