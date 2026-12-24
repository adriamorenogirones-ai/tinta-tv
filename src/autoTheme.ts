/**
 * Tema «Sistema»: qué tema toca ahora.
 * - iPhone, iPad y ordenador: el aspecto claro u oscuro del aparato. Ninguna app puede leer Night Shift, pero el aspecto
 *   «Automático» de iOS cambia a la misma hora: con la puesta y la salida del sol.
 * - Tele: el Fire TV no tiene ese ajuste, así que se calcula cuándo sale y se pone el sol con la fecha y la zona horaria.
 *   Sin internet ni permiso de ubicación; dentro de un mismo país el error es de minutos.
 */
import type { UiMode } from './platform';
import type { ThemeSetting } from './types';

const DAY = 86400000;
const RAD = Math.PI / 180;

/** Latitud y longitud de referencia por zona horaria. */
const PLACES: { [zone: string]: [number, number] } = {
  'Europe/Madrid': [40.4, -3.7],
  'Atlantic/Canary': [28.3, -15.9],
  'Africa/Ceuta': [35.9, -5.3],
};

/** Salida y puesta del sol (ms) del día solar que contiene `now`. Error de un par de minutos. */
export function sunTimes(now: number, lat: number, lon: number): { rise: number; set: number } {
  const J2000 = Date.UTC(2000, 0, 1, 12);
  const n = Math.round((now - J2000) / DAY + lon / 360);
  const noon = n - lon / 360;
  const m = (357.5291 + 0.98560028 * noon) * RAD;
  const lambda = m + (1.9148 * Math.sin(m) + 0.02 * Math.sin(2 * m) + 282.9372) * RAD;
  const transit = noon + 0.0053 * Math.sin(m) - 0.0069 * Math.sin(2 * lambda);
  const sinDec = Math.sin(lambda) * Math.sin(23.44 * RAD);
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.sin(-0.833 * RAD) - Math.sin(lat * RAD) * sinDec) / (Math.cos(lat * RAD) * cosDec);
  const half = Math.acos(Math.max(-1, Math.min(1, cosH))) / (2 * Math.PI);
  return { rise: J2000 + (transit - half) * DAY, set: J2000 + (transit + half) * DAY };
}

export function isNight(now: number, place: [number, number]): boolean {
  const s = sunTimes(now, place[0], place[1]);
  return now < s.rise || now >= s.set;
}

function here(): [number, number] {
  let zone = '';
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch (_e) {
    /* WebView sin Intl */
  }
  // Otra zona: la longitud sale del horario de invierno (el mayor desfase del año) y la latitud, una media.
  const y = new Date().getFullYear();
  const off = Math.max(new Date(y, 0, 1).getTimezoneOffset(), new Date(y, 6, 1).getTimezoneOffset());
  return PLACES[zone] || [40, -off / 4];
}

export function resolveTheme(theme: ThemeSetting, mode: UiMode): ThemeSetting {
  if (theme !== 'system') return theme;
  const dark = mode === 'tv' ? isNight(Date.now(), here()) : !!window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  return dark ? 'contrast' : 'dark';
}

/** Avisa cuando puede tocar cambiar: el aparato pasa a oscuro o claro, o ha pasado un minuto. */
export function watchTheme(cb: () => void): void {
  window.setInterval(cb, 60000);
  document.addEventListener('visibilitychange', cb);
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  if (mq && mq.addListener) mq.addListener(cb);
}
