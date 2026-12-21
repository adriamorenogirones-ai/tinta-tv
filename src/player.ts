/**
 * Motor de reproducción (sin UI): HLS nativo primero (en la app Android, hls.js primero), el otro
 * como alternativa, recuperación suave de cortes de red sin desmontar el vídeo, reintentos con
 * backoff dentro de un presupuesto de tiempo, limpieza total entre canales y token de generación
 * para ignorar eventos de cargas anteriores.
 */
import Hls from 'hls.js';
import type { AspectSetting, AudioTrackInfo, Channel, PlayerEngine, PlayerState, Settings } from './types';
import { isNativeApp } from './platform';
import {
  AUTOPLAY_MESSAGE,
  SOFT_RECOVERY_STALL_MS,
  STABLE_MS,
  candidateUrls,
  chooseEngine,
  failureMessage,
  fallbackTimeoutMs,
  firstAttemptTimeoutMs,
  isHlsUrl,
  isMixedContent,
  isRetryable,
  isStalled,
  liveLoadTimeouts,
  nativeAttemptTimeoutMs,
  kindFromHls,
  kindFromMediaError,
  nextStep,
  preferHlsjsFirst,
  shouldEnableWorker,
  shouldFallbackToHlsjs,
  shouldFallbackToNative,
  shouldKickLoader,
  shouldSoftRecover,
} from './playerLogic';
import type { FailureKind } from './playerLogic';

export interface PlayerOptions {
  getSettings: () => Settings;
  onState: (state: PlayerState) => void;
  /** Solo para pruebas: usa hls.js aunque el navegador reproduzca HLS de forma nativa. */
  forceHlsjs?: boolean;
}

export interface PlayerDiagnostics {
  /** Instancias de hls.js vivas. */
  hlsInstances: number;
  /** Temporizadores propios pendientes. */
  timers: number;
  /** Listeners propios enganchados (vídeo, pistas de audio, ventana). */
  listeners: number;
}

export interface Player {
  /** Carga un canal desde cero (presupuesto y contador de intentos nuevos). */
  load(channel: Channel): void;
  /** Vuelve a cargar el canal actual con contadores nuevos. */
  retry(): void;
  /** Para y libera todo; deja el estado en `idle`. */
  stop(): void;
  /** stop() + quita los listeners de ventana. Después no se puede reutilizar. */
  destroy(): void;
  togglePlay(): void;
  play(): void;
  pause(): void;
  setVolume(v: number): void;
  setMuted(m: boolean): void;
  toggleMute(): void;
  getVolume(): number;
  isMuted(): boolean;
  setAspect(a: AspectSetting): void;
  getAspect(): AspectSetting;
  /** `id` de una pista de `state.audioTracks`. */
  setAudioTrack(id: number): void;
  getState(): PlayerState;
  /** Cambia quien recibe los estados (la vista previa de TV presta el motor al reproductor a pantalla completa y viceversa). */
  setOnState(fn: (state: PlayerState) => void): void;
  getDiagnostics(): PlayerDiagnostics;
}

interface NativeAudioTrack {
  label?: string;
  language?: string;
  enabled: boolean;
}
interface NativeAudioTrackList {
  length: number;
  [index: number]: NativeAudioTrack;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
}

interface Cycle {
  startedAt: number;
  /** Índice del intento en curso (0 = carga inicial). */
  failures: number;
  urls: string[];
  forceHls: boolean;
  triedHls: boolean;
  /** hls.js preferido falló sin reproducir: el próximo intento usa el HLS nativo. */
  forceNative: boolean;
  triedNative: boolean;
  everPlayed: boolean;
  /** Hubo 10 s estables: el próximo fallo abre una secuencia de reintentos y un presupuesto nuevos. */
  stable: boolean;
}

const WATCHDOG_MS = 1000;
const PLAY_DELTA = 0.25;

function idleState(): PlayerState {
  return { status: 'idle', channel: null, engine: 'none', attempt: 0, maxAttempts: 0, error: null, audioTracks: [] };
}

export function createPlayer(video: HTMLVideoElement, opts: PlayerOptions): Player {
  let gen = 0;
  let destroyed = false;
  let channel: Channel | null = null;
  let state: PlayerState = idleState();
  let cyc: Cycle | null = null;
  let hls: Hls | null = null;
  let liveHls = 0;
  let aspect: AspectSetting = opts.getSettings().aspect;
  let onStateCb = opts.onState;

  // Estado del intento en curso
  let engine: PlayerEngine = 'none';
  let succeeded = false;
  let blocked = false;
  let mediaRecovered = false;
  /** Recuperaciones suaves de red seguidas (se pone a 0 tras 10 s estables). */
  let softRecoveries = 0;
  /** Hay una recuperación suave en curso (hasta que llegue el siguiente fragmento). */
  let softRecovering = false;
  /** Último fragmento recibido y último reinicio de descarga (vigilante de descargas colgadas). */
  let lastFragAt = 0;
  let lastKickAt = 0;
  let base = -1;
  let lastTime = -1;
  let lastProgressAt = 0;
  let attemptTimer: number | null = null;
  let stableTimer: number | null = null;
  let retryTimer: number | null = null;
  let watchdog: number | null = null;
  let detachers: Array<() => void> = [];
  let onlineAttached = false;

  const timers: { [id: number]: boolean } = {};
  let timerCount = 0;

  function setT(fn: () => void, ms: number): number {
    const id = window.setTimeout(() => {
      if (timers[id]) {
        delete timers[id];
        timerCount--;
      }
      fn();
    }, ms);
    timers[id] = true;
    timerCount++;
    return id;
  }
  function setI(fn: () => void, ms: number): number {
    const id = window.setInterval(fn, ms);
    timers[id] = true;
    timerCount++;
    return id;
  }
  function clearT(id: number | null): null {
    if (id !== null) {
      window.clearTimeout(id);
      window.clearInterval(id);
      if (timers[id]) {
        delete timers[id];
        timerCount--;
      }
    }
    return null;
  }

  function on(target: EventTarget, type: string, fn: () => void): void {
    target.addEventListener(type, fn);
    detachers.push(() => target.removeEventListener(type, fn));
  }

  function emit(patch: Partial<PlayerState>): void {
    state = { ...state, ...patch };
    if (destroyed && state.status !== 'idle') return;
    onStateCb(getState());
  }

  function getState(): PlayerState {
    return { ...state, audioTracks: state.audioTracks.slice() };
  }

  // ------------------------------------------------------------ aspecto / volumen

  /** Contenedor `.player` (styles.css aplica ahí .aspect-fit / .aspect-fill / .aspect-169). */
  function aspectHost(): HTMLElement | null {
    const p = video.parentElement;
    return p && p.classList.contains('player') ? p : null;
  }

  function applyAspect(): void {
    const host = aspectHost();
    const cls = aspect === 'fill' ? 'aspect-fill' : aspect === '16:9' ? 'aspect-169' : 'aspect-fit';
    if (host) {
      // El CSS del proyecto resuelve el aspecto: sin estilos inline que lo contradigan.
      host.classList.remove('aspect-fit', 'aspect-fill', 'aspect-169');
      host.classList.add(cls);
      video.style.objectFit = '';
      video.style.transform = '';
      return;
    }
    // Sin contenedor `.player` (uso suelto): estilos inline equivalentes.
    video.style.objectFit = aspect === 'fill' ? 'cover' : aspect === '16:9' ? 'fill' : 'contain';
    video.style.transform = '';
    if (aspect === '16:9') {
      const w = video.offsetWidth;
      const h = video.offsetHeight;
      if (w > 0 && h > 0) {
        const boxW = Math.min(w, (h * 16) / 9);
        video.style.transformOrigin = '50% 50%';
        video.style.transform = 'scale(' + boxW / w + ',' + (boxW * 9) / 16 / h + ')';
      }
    }
  }

  function applyVolumeFromSettings(): void {
    const s = opts.getSettings();
    try {
      video.volume = s.volume;
      video.muted = s.muted;
    } catch (e) {
      /* algunos WebView no permiten fijar el volumen */
    }
  }

  const onResize = (): void => {
    if (aspect === '16:9') applyAspect();
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);
  applyAspect();
  applyVolumeFromSettings();

  // ------------------------------------------------------------ pistas de audio

  function nativeAudioTracks(): NativeAudioTrackList | null {
    const at = (video as unknown as { audioTracks?: NativeAudioTrackList }).audioTracks;
    return at && typeof at.length === 'number' ? at : null;
  }

  function readAudioTracks(): AudioTrackInfo[] {
    const out: AudioTrackInfo[] = [];
    if (engine === 'hlsjs' && hls) {
      const list = hls.audioTracks || [];
      const current = hls.audioTrack;
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        out.push({ id: t.id, label: t.name || t.lang || 'Audio ' + (i + 1), active: t.id === current });
      }
    } else if (engine === 'native') {
      const at = nativeAudioTracks();
      if (at) {
        for (let i = 0; i < at.length; i++) {
          const t = at[i];
          out.push({ id: i, label: t.label || t.language || 'Audio ' + (i + 1), active: !!t.enabled });
        }
      }
    }
    return out;
  }

  function refreshAudio(g: number): void {
    if (g !== gen) return;
    const next = readAudioTracks();
    if (JSON.stringify(next) !== JSON.stringify(state.audioTracks)) emit({ audioTracks: next });
  }

  // ------------------------------------------------------------ limpieza

  function teardownAttempt(): void {
    attemptTimer = clearT(attemptTimer);
    stableTimer = clearT(stableTimer);
    retryTimer = clearT(retryTimer);
    watchdog = clearT(watchdog);
    const ds = detachers;
    detachers = [];
    for (let i = 0; i < ds.length; i++) ds[i]();
    if (hls) {
      const h = hls;
      hls = null;
      liveHls--;
      try {
        h.destroy();
      } catch (e) {
        /* ya destruida */
      }
    }
    succeeded = false;
    blocked = false;
    mediaRecovered = false;
    softRecovering = false;
    base = -1;
    lastTime = -1;
    try {
      video.pause();
    } catch (e) {
      /* nada */
    }
    video.removeAttribute('src');
    try {
      video.load();
    } catch (e) {
      /* nada */
    }
  }

  const onOnline = (): void => {
    if (!channel || destroyed) return;
    if (state.status === 'error' || state.status === 'retrying') load(channel);
  };

  function attachOnline(): void {
    if (onlineAttached) return;
    window.addEventListener('online', onOnline);
    onlineAttached = true;
  }
  function detachOnline(): void {
    if (!onlineAttached) return;
    window.removeEventListener('online', onOnline);
    onlineAttached = false;
  }

  // ------------------------------------------------------------ ciclo de carga

  function hasNativeHls(): boolean {
    try {
      return (video.canPlayType('application/vnd.apple.mpegurl') || '') !== '';
    } catch (e) {
      return false;
    }
  }

  function preferHls(): boolean {
    return preferHlsjsFirst({
      nativeApp: isNativeApp(),
      ua: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      hlsSupported: Hls.isSupported(),
    });
  }

  function elapsed(): number {
    return cyc ? Date.now() - cyc.startedAt : 0;
  }

  function finalFail(kind: FailureKind, status?: number): void {
    teardownAttempt();
    emit({ status: 'error', error: failureMessage(kind, status), audioTracks: [] });
  }

  function onFail(kind: FailureKind, httpStatus: number | undefined, g: number): void {
    if (g !== gen || !cyc) return;
    const c = cyc;
    if (c.stable) {
      // Tras reproducción estable, el presupuesto cuenta desde este fallo, no desde los 10 s estables.
      c.stable = false;
      c.failures = 0;
      c.startedAt = Date.now();
    }
    const settings = opts.getSettings();
    const hlsUrl = isHlsUrl(c.urls[c.failures % c.urls.length]);
    const failedEngine = engine;
    teardownAttempt();

    // hls.js preferido (app Android) no llegó a reproducir: probar el nativo una vez sin gastar reintento.
    if (
      !c.everPlayed &&
      shouldFallbackToNative({ engine: failedEngine, isHlsUrl: hlsUrl, nativeHls: hasNativeHls(), preferHls: preferHls(), triedNative: c.triedNative })
    ) {
      const t = fallbackTimeoutMs({ elapsed: elapsed(), settings });
      if (t !== null) {
        c.triedNative = true;
        c.forceNative = true;
        startAttempt(t, g);
        return;
      }
    }
    // El nativo de alternativa tampoco reprodujo: los reintentos vuelven a hls.js.
    if (failedEngine === 'native' && c.forceNative && !c.everPlayed) c.forceNative = false;

    // Nativo falló y hay MSE: hls.js sin gastar reintento (si queda presupuesto).
    if (
      !c.everPlayed &&
      shouldFallbackToHlsjs({ engine: failedEngine, isHlsUrl: hlsUrl, hlsSupported: Hls.isSupported(), triedHlsjs: c.triedHls })
    ) {
      const t = fallbackTimeoutMs({ elapsed: elapsed(), settings });
      if (t !== null) {
        c.triedHls = true;
        c.forceHls = true;
        startAttempt(t, g);
        return;
      }
    }

    let eff: FailureKind = kind;
    if (typeof navigator !== 'undefined' && navigator.onLine === false && isRetryable(kind)) eff = 'offline';
    if (!isRetryable(eff)) {
      finalFail(eff, httpStatus);
      return;
    }
    const step = nextStep({ attempt: c.failures, elapsed: elapsed(), settings });
    if (step.action === 'fail') {
      finalFail(eff, httpStatus);
      return;
    }
    c.failures++;
    emit({
      status: 'retrying',
      attempt: c.failures,
      maxAttempts: settings.retries,
      error: failureMessage(eff, httpStatus),
      audioTracks: [],
    });
    const timeoutMs = step.timeoutMs;
    retryTimer = setT(() => {
      retryTimer = null;
      if (g !== gen) return;
      startAttempt(timeoutMs, g);
    }, step.delayMs);
  }

  function armAttemptTimer(ms: number, g: number): void {
    attemptTimer = clearT(attemptTimer);
    attemptTimer = setT(() => {
      attemptTimer = null;
      onFail('timeout', undefined, g);
    }, ms);
  }

  function markPlaying(g: number): void {
    if (g !== gen || !cyc || succeeded) return;
    succeeded = true;
    cyc.everPlayed = true;
    attemptTimer = clearT(attemptTimer);
    lastProgressAt = Date.now();
    lastFragAt = Date.now();
    lastKickAt = 0;
    emit({ status: 'playing', error: null });
    refreshAudio(g);
    stableTimer = clearT(stableTimer);
    stableTimer = setT(() => {
      stableTimer = null;
      if (g !== gen || !cyc) return;
      // 10 s estables: se reinicia el contador de intentos y el presupuesto.
      cyc.failures = 0;
      cyc.stable = true;
      cyc.startedAt = Date.now();
      mediaRecovered = false;
      softRecoveries = 0;
      emit({ attempt: 0 });
    }, STABLE_MS);
    watchdog = clearT(watchdog);
    watchdog = setI(() => {
      if (g !== gen) return;
      kickLoaderIfStuck();
      if (state.status !== 'playing' || video.paused || video.seeking || video.ended) {
        lastProgressAt = Date.now();
        return;
      }
      const limit = softRecovering ? SOFT_RECOVERY_STALL_MS : opts.getSettings().timeoutSec * 1000;
      if (isStalled({ now: Date.now(), lastProgressAt, timeoutMs: limit })) onFail(softRecovering ? 'network' : 'stall', undefined, g);
    }, WATCHDOG_MS);
  }

  function bufferedAheadSec(): number {
    try {
      const b = video.buffered;
      const t = video.currentTime;
      for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.5 && b.end(i) >= t) return b.end(i) - t;
    } catch (e) {
      /* sin datos */
    }
    return 0;
  }

  /** Descarga colgada tras un corte: se reinicia sin desmontar el vídeo. */
  function kickLoaderIfStuck(): void {
    if (engine !== 'hlsjs' || !hls || !succeeded || video.paused) return;
    const now = Date.now();
    if (!shouldKickLoader({ aheadSec: bufferedAheadSec(), sinceFragMs: now - lastFragAt, sinceKickMs: now - lastKickAt })) return;
    lastKickAt = now;
    try {
      hls.stopLoad();
      hls.startLoad();
    } catch (e) {
      /* si falla, el vigilante de imagen parada hará el reintento completo */
    }
  }

  function tryPlay(g: number): void {
    let p: Promise<void> | undefined;
    try {
      p = video.play();
    } catch (e) {
      return;
    }
    if (p && typeof p.catch === 'function') {
      p.catch((err: unknown) => {
        if (g !== gen) return;
        const name = err && typeof err === 'object' ? (err as { name?: string }).name : '';
        if (name === 'NotAllowedError') {
          // Autoplay bloqueado: no es un fallo, el usuario puede pulsar Reproducir.
          blocked = true;
          attemptTimer = clearT(attemptTimer);
          emit({ status: 'paused', error: AUTOPLAY_MESSAGE });
        }
      });
    }
  }

  function startAttempt(timeoutArg: number, g: number): void {
    if (g !== gen || !cyc) return;
    const c = cyc;
    let timeoutMs = timeoutArg;
    teardownAttempt();
    const url = c.urls[c.failures % c.urls.length];
    const hlsUrl = isHlsUrl(url);
    const nativeHls = hasNativeHls();
    const supported = Hls.isSupported();
    if (hlsUrl && nativeHls && c.forceNative) engine = 'native';
    else if (hlsUrl && supported && (c.forceHls || opts.forceHlsjs || preferHls())) {
      engine = 'hlsjs';
      // Con hls.js primero, un fallo del nativo no debe volver a saltar a hls.js.
      c.triedHls = true;
    } else engine = chooseEngine({ nativeHls, hlsSupported: supported, isHlsUrl: hlsUrl });
    if (engine === 'none') {
      finalFail('unsupported');
      return;
    }
    // Nativo primero, pero con hls.js de alternativa solo se le concede parte del timeout.
    if (shouldFallbackToHlsjs({ engine, isHlsUrl: hlsUrl, hlsSupported: supported, triedHlsjs: c.triedHls })) {
      timeoutMs = nativeAttemptTimeoutMs({ timeoutMs, settings: opts.getSettings() });
    }
    emit({ status: 'loading', engine, error: null, audioTracks: [], attempt: c.failures });

    on(video, 'error', () => {
      if (g !== gen) return;
      const code = video.error ? video.error.code : undefined;
      onFail(kindFromMediaError(code), undefined, g);
    });
    on(video, 'playing', () => {
      if (g !== gen) return;
      base = video.currentTime;
      lastTime = base;
      lastProgressAt = Date.now();
      if (succeeded && state.status === 'paused') emit({ status: 'playing', error: null });
    });
    on(video, 'timeupdate', () => {
      if (g !== gen) return;
      const t = video.currentTime;
      if (t !== lastTime) {
        lastTime = t;
        lastProgressAt = Date.now();
      }
      if (!succeeded && base >= 0 && !video.paused && video.readyState >= 3 && t > base + PLAY_DELTA) markPlaying(g);
    });
    on(video, 'pause', () => {
      if (g !== gen) return;
      if (succeeded && state.status === 'playing' && !video.ended) emit({ status: 'paused', error: null });
    });
    on(video, 'ended', () => {
      if (g !== gen) return;
      if (succeeded && state.status === 'playing') emit({ status: 'paused', error: null });
    });
    on(video, 'play', () => {
      if (g !== gen || !blocked) return;
      blocked = false;
      emit({ status: 'loading', error: null });
      armAttemptTimer(timeoutMs, g);
    });
    on(video, 'loadedmetadata', () => {
      if (g !== gen) return;
      applyAspect();
      refreshAudio(g);
    });

    if (engine === 'native') {
      const at = nativeAudioTracks();
      if (at) {
        const upd = (): void => refreshAudio(g);
        at.addEventListener('addtrack', upd);
        at.addEventListener('removetrack', upd);
        at.addEventListener('change', upd);
        detachers.push(() => {
          at.removeEventListener('addtrack', upd);
          at.removeEventListener('removetrack', upd);
          at.removeEventListener('change', upd);
        });
      }
    }

    armAttemptTimer(timeoutMs, g);
    applyVolumeFromSettings();

    if (engine === 'hlsjs') {
      const settings = opts.getSettings();
      const T = settings.timeoutSec * 1000;
      const live = liveLoadTimeouts(T);
      const worker = shouldEnableWorker(typeof navigator !== 'undefined' ? navigator.userAgent : '', typeof Worker !== 'undefined');
      const h = new Hls({
        enableWorker: worker,
        lowLatencyMode: false,
        // La app no tiene menú de subtítulos ni usa metadatos ID3/emsg. Con estas opciones hls.js no crea elementos
        // <track src="data:,WEBVTT">, que la CSP (media-src sin data:) bloquea con una violación en cada reproducción.
        enableID3MetadataCues: false,
        enableEmsgMetadataCues: false,
        enableWebVTT: false,
        enableIMSC1: false,
        enableCEA708Captions: false,
        renderTextTracksNatively: false,
        // Reserva para aguantar cortes de red de varios segundos sin que se note. Los directos Xtream
        // suelen ir en fragmentos de 10 s (~6-7 MB en 720p): 4 fragmentos por detrás del directo dan
        // ~30-40 s de colchón. El límite de tamaño sigue siendo prudente para la RAM de un Fire TV.
        maxBufferLength: 40,
        maxMaxBufferLength: 60,
        maxBufferSize: 60 * 1000 * 1000,
        liveSyncDurationCount: 4,
        backBufferLength: 10,
        liveBackBufferLength: 10,
        capLevelToPlayerSize: true,
        // Los errores deben aflorar rápido: los reintentos los gestiona el player.
        manifestLoadPolicy: {
          default: { maxTimeToFirstByteMs: T, maxLoadTimeMs: T, timeoutRetry: null, errorRetry: null },
        },
        playlistLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: live.ttfbMs,
            maxLoadTimeMs: live.playlistLoadMs,
            timeoutRetry: { maxNumRetry: 2, retryDelayMs: 500, maxRetryDelayMs: 2000 },
            errorRetry: { maxNumRetry: 3, retryDelayMs: 500, maxRetryDelayMs: 3000 },
          },
        },
        // Con la reserva en marcha hay tiempo para insistir antes de dar el fragmento por perdido.
        fragLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: live.ttfbMs,
            maxLoadTimeMs: live.fragLoadMs,
            timeoutRetry: { maxNumRetry: 2, retryDelayMs: 500, maxRetryDelayMs: 2000 },
            errorRetry: { maxNumRetry: 4, retryDelayMs: 500, maxRetryDelayMs: 4000 },
          },
        },
      });
      hls = h;
      liveHls++;
      h.on(Hls.Events.ERROR, (_ev, data) => {
        if (g !== gen || h !== hls || !data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !mediaRecovered) {
          mediaRecovered = true;
          h.recoverMediaError();
          return;
        }
        // Corte de red con la emisión en marcha: seguir con lo guardado y reanudar la descarga.
        if (shouldSoftRecover({ fatalType: String(data.type), playing: succeeded, recoveries: softRecoveries })) {
          softRecoveries++;
          softRecovering = true;
          try {
            h.startLoad();
            return;
          } catch (e) {
            softRecovering = false;
          }
        }
        const code = data.response ? data.response.code : undefined;
        const k = kindFromHls(String(data.type), String(data.details), code);
        onFail(k.kind, k.status, g);
      });
      h.on(Hls.Events.FRAG_LOADED, () => {
        if (g !== gen || h !== hls) return;
        softRecovering = false;
        lastFragAt = Date.now();
      });
      h.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => refreshAudio(g));
      h.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => refreshAudio(g));
      h.on(Hls.Events.MANIFEST_PARSED, () => refreshAudio(g));
      h.attachMedia(video);
      h.loadSource(url);
    } else {
      video.src = url;
    }
    tryPlay(g);
  }

  function load(ch: Channel): void {
    if (destroyed) return;
    gen++;
    const g = gen;
    teardownAttempt();
    channel = ch;
    const settings = opts.getSettings();
    const urls = candidateUrls(ch.url);
    cyc = {
      startedAt: Date.now(),
      failures: 0,
      urls,
      forceHls: false,
      triedHls: false,
      forceNative: false,
      triedNative: false,
      everPlayed: false,
      stable: false,
    };
    softRecoveries = 0;
    engine = 'none';
    attachOnline();
    state = {
      status: 'loading',
      channel: ch,
      engine: 'none',
      attempt: 0,
      maxAttempts: settings.retries,
      error: null,
      audioTracks: [],
    };
    onStateCb(getState());
    if (urls.length === 0) {
      finalFail('format');
      return;
    }
    if (isMixedContent(typeof location !== 'undefined' ? location.protocol : '', urls[0]) && !isNativeApp()) {
      finalFail('mixed');
      return;
    }
    startAttempt(firstAttemptTimeoutMs(settings), g);
  }

  function stop(): void {
    gen++;
    teardownAttempt();
    detachOnline();
    cyc = null;
    channel = null;
    engine = 'none';
    state = idleState();
    onStateCb(getState());
  }

  return {
    load,
    retry() {
      if (channel) load(channel);
    },
    stop,
    destroy() {
      if (destroyed) return;
      stop();
      destroyed = true;
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    },
    togglePlay() {
      if (destroyed || !channel || state.status === 'idle' || state.status === 'error' || state.status === 'retrying') return;
      if (video.paused) tryPlay(gen);
      else video.pause();
    },
    play() {
      if (destroyed || !channel || state.status === 'idle' || state.status === 'error') return;
      if (video.paused) tryPlay(gen);
    },
    pause() {
      if (!destroyed && !video.paused) video.pause();
    },
    setVolume(v: number) {
      const n = isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
      try {
        video.volume = n;
        if (n > 0 && video.muted) video.muted = false;
      } catch (e) {
        /* sin control de volumen en este WebView */
      }
    },
    setMuted(m: boolean) {
      video.muted = !!m;
    },
    toggleMute() {
      video.muted = !video.muted;
    },
    getVolume() {
      return video.volume;
    },
    isMuted() {
      return video.muted;
    },
    setAspect(a: AspectSetting) {
      aspect = a;
      applyAspect();
    },
    getAspect() {
      return aspect;
    },
    setAudioTrack(id: number) {
      if (destroyed) return;
      if (engine === 'hlsjs' && hls) {
        hls.audioTrack = id;
      } else if (engine === 'native') {
        const at = nativeAudioTracks();
        if (at) for (let i = 0; i < at.length; i++) at[i].enabled = i === id;
      }
      refreshAudio(gen);
    },
    getState,
    setOnState(fn: (st: PlayerState) => void) {
      onStateCb = fn;
    },
    getDiagnostics() {
      return { hlsInstances: liveHls, timers: timerCount, listeners: detachers.length + (onlineAttached ? 1 : 0) };
    },
  };
}
