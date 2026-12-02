/**
 * Detección de plataforma y modo (TV / móvil). Las funciones puras se pueden probar sin DOM;
 * nada de este módulo toca `window` al importarse.
 */
import type { FontSizeSetting, ModeSetting, ThemeSetting } from './types';

export type UiMode = 'tv' | 'mobile';

/** Anchura mínima del viewport para considerar "TV" cuando hay navegación por teclado. */
export const TV_MIN_WIDTH = 960;

const TV_UA = /\bAFT[A-Za-z0-9]*\b|Fire ?TV|Silk/;

/**
 * Decide el modo de la interfaz.
 * - `setting` 'tv' o 'mobile' manda siempre.
 * - 'auto': TV si el userAgent es AFT*, Fire TV o Silk; o si el viewport es >= 960px
 *   y el usuario ya ha usado las flechas del teclado/mando. En otro caso, móvil.
 */
export function detectMode(
  ua: string,
  width: number,
  keyboardActive: boolean,
  setting: ModeSetting = 'auto',
): UiMode {
  if (setting === 'tv') return 'tv';
  if (setting === 'mobile') return 'mobile';
  if (TV_UA.test(ua || '')) return 'tv';
  if (width >= TV_MIN_WIDTH && keyboardActive) return 'tv';
  return 'mobile';
}

/** iPhone / iPad / iPod, incluido iPadOS que se identifica como Mac con pantalla táctil. */
export function detectIOS(ua: string, platform: string, maxTouchPoints: number): boolean {
  if (/iPad|iPhone|iPod/.test(ua || '')) return true;
  return platform === 'MacIntel' && maxTouchPoints > 1;
}

/** Clases que se aplican al elemento <html> según modo y ajustes. */
export function rootClassNames(mode: UiMode, theme: ThemeSetting, fontSize: FontSizeSetting): string[] {
  const out = [mode === 'tv' ? 'mode-tv' : 'mode-mobile'];
  if (theme === 'contrast') out.push('theme-contrast');
  if (fontSize === 'large') out.push('font-large');
  return out;
}

const MANAGED_CLASSES = ['mode-tv', 'mode-mobile', 'theme-contrast', 'font-large'];

/** Aplica modo/tema/fuente a <html> sin tocar otras clases. Devuelve el modo aplicado. */
export function applyRootClasses(mode: UiMode, theme: ThemeSetting, fontSize: FontSizeSetting): UiMode {
  const root = document.documentElement;
  const wanted = rootClassNames(mode, theme, fontSize);
  for (let i = 0; i < MANAGED_CLASSES.length; i++) {
    const c = MANAGED_CLASSES[i];
    if (wanted.indexOf(c) < 0) root.classList.remove(c);
  }
  for (let i = 0; i < wanted.length; i++) root.classList.add(wanted[i]);
  return mode;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
}

/**
 * True dentro del APK (Capacitor). Usa el global inyectado: no arrastra el core al bundle web.
 * No depende del origen: Capacitor decide la plataforma por la existencia de window.androidBridge (core/dist/index.js,
 * getPlatformId), no por http://localhost, así que vale igual con la copia instalada que con la web publicada (server.url).
 */
export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap) return false;
  try {
    if (typeof cap.isNativePlatform === 'function') return !!cap.isNativePlatform();
    if (typeof cap.getPlatform === 'function') return cap.getPlatform() !== 'web';
  } catch (_e) {
    return false;
  }
  return false;
}

export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return detectIOS(navigator.userAgent, navigator.platform, navigator.maxTouchPoints || 0);
}

/** True si la PWA está instalada (pantalla de inicio) y se ejecuta sin la interfaz del navegador. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  if ((navigator as unknown as { standalone?: boolean }).standalone === true) return true;
  try {
    return !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  } catch (_e) {
    return false;
  }
}

/* ---------- seguimiento de navegación por teclado ---------- */

/** Teclas de dirección (D-pad). Las de ratón o táctil nunca la desactivan. */
export function isArrowKey(key: string | undefined, keyCode?: number): boolean {
  if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') return true;
  if (key === 'Up' || key === 'Down' || key === 'Left' || key === 'Right') return true;
  return keyCode !== undefined && keyCode >= 37 && keyCode <= 40;
}

let keyboardActive = false;
const envListeners: Array<() => void> = [];

export function isKeyboardActive(): boolean {
  return keyboardActive;
}

/** Marca manualmente la navegación por teclado (útil en pruebas). */
export function setKeyboardActive(active: boolean): void {
  if (keyboardActive === active) return;
  keyboardActive = active;
  for (let i = 0; i < envListeners.length; i++) envListeners[i]();
}

let tracking = false;

/** Empieza a escuchar flechas. Una flecha activa; toque o ratón no la bloquean ni la desactivan. */
export function startKeyboardTracking(): void {
  if (tracking || typeof window === 'undefined') return;
  tracking = true;
  window.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      if (!keyboardActive && isArrowKey(e.key, e.keyCode)) setKeyboardActive(true);
    },
    true,
  );
}

/** Modo actual para un ajuste, con el entorno real. */
export function currentMode(setting: ModeSetting): UiMode {
  return detectMode(navigator.userAgent, window.innerWidth, keyboardActive, setting);
}

/**
 * Avisa cuando cambia algo que puede alterar el modo automático (primer uso de flechas,
 * cambio de tamaño u orientación). Devuelve la función para dejar de escuchar.
 */
export function watchEnvironment(cb: () => void): () => void {
  startKeyboardTracking();
  envListeners.push(cb);
  let timer = 0;
  const onResize = (): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(cb, 150);
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('orientationchange', onResize);
    const i = envListeners.indexOf(cb);
    if (i >= 0) envListeners.splice(i, 1);
  };
}
