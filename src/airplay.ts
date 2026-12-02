/**
 * AirPlay (solo Safari/WebKit). El botón solo existe si el navegador declara
 * `WebKitPlaybackTargetAvailabilityEvent`; en el resto de navegadores no hace nada.
 * AirPlay funciona con HLS nativo (iPhone/iPad); con hls.js (MSE) Safari no puede enviar el stream.
 */

export type PlaybackTargetAvailability = 'available' | 'not-available';

/** Evento 'webkitplaybacktargetavailabilitychanged'. */
export interface WebKitAvailabilityEvent extends Event {
  availability: PlaybackTargetAvailability;
}

/** Atributos propios de WebKit en <video>. */
export interface WebKitVideoElement extends HTMLVideoElement {
  webkitShowPlaybackTargetPicker?: () => void;
  webkitCurrentPlaybackTargetIsWireless?: boolean;
}

/** Lo mínimo del <video> que necesita el controlador (facilita las pruebas). */
export interface AirPlayVideo {
  addEventListener(type: string, fn: (ev: Event) => void): void;
  removeEventListener(type: string, fn: (ev: Event) => void): void;
  setAttribute(name: string, value: string): void;
  webkitShowPlaybackTargetPicker?: () => void;
  webkitCurrentPlaybackTargetIsWireless?: boolean;
  disableRemotePlayback?: boolean;
}

export interface AirPlayState {
  /** Hay al menos un destino AirPlay a la vista. */
  available: boolean;
  /** El vídeo se está reproduciendo en otra pantalla. */
  wireless: boolean;
}

export interface AirPlayController {
  getState(): AirPlayState;
  /** Abre el selector de destino. Devuelve false si no se pudo. */
  showPicker(): boolean;
  destroy(): void;
}

export const AIRPLAY_ACTIVE_MESSAGE = 'Reproduciendo en otra pantalla (AirPlay)';
export const AIRPLAY_HLSJS_MESSAGE = 'AirPlay solo funciona con HLS nativo: este canal usa hls.js y no se podrá enviar.';

/** ¿Este navegador sabe de AirPlay? Se pasa `window` (o un objeto simulado). */
export function isAirPlaySupported(win: object | null | undefined): boolean {
  return !!win && typeof (win as { WebKitPlaybackTargetAvailabilityEvent?: unknown }).WebKitPlaybackTargetAvailabilityEvent !== 'undefined';
}

/** Aviso al pulsar AirPlay: solo si el motor activo es hls.js. */
export function airPlayNotice(engine: string): string | null {
  return engine === 'hlsjs' ? AIRPLAY_HLSJS_MESSAGE : null;
}

/**
 * Engancha los eventos de AirPlay al <video>. Devuelve null si no hay soporte (no se engancha nada).
 * `onChange` se llama solo cuando el estado cambia de verdad.
 */
export function createAirPlay(
  win: object | null | undefined,
  video: AirPlayVideo,
  onChange: (s: AirPlayState) => void,
): AirPlayController | null {
  if (!isAirPlaySupported(win)) return null;
  let state: AirPlayState = { available: false, wireless: false };
  let destroyed = false;

  video.setAttribute('x-webkit-airplay', 'allow');
  try {
    video.disableRemotePlayback = false;
  } catch (_e) {
    /* propiedad de solo lectura en algún WebView */
  }

  function set(patch: Partial<AirPlayState>): void {
    if (destroyed) return;
    const next = { available: patch.available !== undefined ? patch.available : state.available, wireless: patch.wireless !== undefined ? patch.wireless : state.wireless };
    if (next.available === state.available && next.wireless === state.wireless) return;
    state = next;
    onChange({ available: state.available, wireless: state.wireless });
  }

  const onAvail = (ev: Event): void => {
    const a = (ev as WebKitAvailabilityEvent).availability;
    if (a === 'available') set({ available: true });
    else if (a === 'not-available') set({ available: false });
  };
  const onWireless = (): void => set({ wireless: video.webkitCurrentPlaybackTargetIsWireless === true });

  video.addEventListener('webkitplaybacktargetavailabilitychanged', onAvail);
  video.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', onWireless);

  return {
    getState: () => ({ available: state.available, wireless: state.wireless }),
    showPicker() {
      if (destroyed || typeof video.webkitShowPlaybackTargetPicker !== 'function') return false;
      try {
        video.webkitShowPlaybackTargetPicker();
        return true;
      } catch (_e) {
        return false;
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      video.removeEventListener('webkitplaybacktargetavailabilitychanged', onAvail);
      video.removeEventListener('webkitcurrentplaybacktargetiswirelesschanged', onWireless);
    },
  };
}
