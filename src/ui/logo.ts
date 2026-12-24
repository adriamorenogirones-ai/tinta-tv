/**
 * Logo de canal reciclable: <img> perezoso con iniciales de relleno.
 * Un logo http:// en página https:// lo descarga la app de Android (imageSrc) o, en un navegador, prueba su variante https://; si falla se queda en
 * iniciales (un solo intento, sin bucle) y la URL se recuerda como
 * fallida (caché acotada) para no volver a pedirla. Sin crossOrigin: <img> no necesita CORS.
 */
import { isNativeApp } from '../nativeHttp';
import { h } from './dom';

interface LogoState {
  img: HTMLImageElement;
  initials: HTMLElement;
  /** URL original del canal ('' = sin logo). */
  url: string;
  /** URL que se está cargando ahora (puede ser la variante https:// de `url`). */
  src: string;
  name: string;
}

const states = new WeakMap<HTMLElement, LogoState>();
const failed = new Map<string, true>();
export const MAX_FAILED_LOGOS = 1000;
const MAX_FAILED = MAX_FAILED_LOGOS;

function isLetterOrDigit(ch: string): boolean {
  return ch.toLowerCase() !== ch.toUpperCase() || (ch >= '0' && ch <= '9');
}

/** Hasta dos iniciales: dos palabras -> una letra de cada una; una palabra -> sus dos primeras. */
export function initialsOf(name: string): string {
  const words: string[] = [];
  let cur = '';
  const s = (name || '').trim();
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (isLetterOrDigit(ch)) {
      cur += ch;
    } else if (cur) {
      words.push(cur);
      cur = '';
    }
  }
  if (cur) words.push(cur);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
}

function hueOf(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  return Math.abs(hash) % 360;
}

/** Solo http(s) absolutas: es lo único que deja pasar el parser (U1); data:, blob:, file: o // quedan fuera. */
export function usableLogoUrl(url: string): boolean {
  return /^https?:\/\/[^\s/?#]/i.test(url) && url.length <= 2048;
}

/** Variante https:// de una URL http:// (mismo host, ruta y consulta); null si ya es https o no es http. */
export function httpsVariant(url: string): string | null {
  return /^http:\/\//i.test(url) ? 'https://' + url.slice(7) : null;
}

/** La app de Android (>= 1.2.0) descarga estos logos por su cuenta: el WebView bloquea imágenes http:// en una página https://. */
export function nativeLogoSrc(url: string, origin: string): string {
  return /^http:\/\//i.test(url) ? origin + '/__tinta_logo?u=' + encodeURIComponent(url) : url;
}

/** URL de una imagen de la lista (logo, carátula) según dónde se esté ejecutando la app. */
export function imageSrc(url: string): string {
  const https = pageIsHttps();
  return https && isNativeApp() ? nativeLogoSrc(url, location.origin) : firstLogoSrc(url, https);
}

/**
 * URL con la que se intenta cargar primero. En una página https:// un logo http:// sería contenido
 * mixto (bloqueado o aviso), así que se prueba antes la variante https://. En la página http://
 * (APK en http://localhost, desarrollo) se carga tal cual.
 */
export function firstLogoSrc(url: string, pageIsHttps: boolean): string {
  if (pageIsHttps) {
    const v = httpsVariant(url);
    if (v) return v;
  }
  return url;
}

function pageIsHttps(): boolean {
  try {
    return typeof location !== 'undefined' && location.protocol === 'https:';
  } catch (_e) {
    return false;
  }
}

/** Caché de fallos con tope: al llenarse descarta la mitad más antigua (Map conserva el orden). */
export function markFailed(url: string): void {
  if (failed.has(url)) return;
  if (failed.size >= MAX_FAILED) {
    let n = MAX_FAILED >> 1;
    const it = failed.keys();
    while (n-- > 0) {
      const k = it.next();
      if (k.done) break;
      failed.delete(k.value);
    }
  }
  failed.set(url, true);
}

export function hasLogoFailed(url: string): boolean {
  return failed.has(url);
}

export function failedLogoCount(): number {
  return failed.size;
}

export function clearFailedLogos(): void {
  failed.clear();
}

/** Crea el contenedor del logo. Rellénalo con updateLogo(). */
export function createLogo(className?: string): HTMLElement {
  const initials = h('span', { class: 'logo-initials', attrs: { 'aria-hidden': 'true' } });
  const img = h('img', {
    class: 'logo-img',
    // width/height acotan el tamaño de decodificación; el CSS los ajusta al contenedor (contain).
    attrs: { alt: '', width: '96', height: '96', loading: 'lazy', decoding: 'async', draggable: 'false' },
  });
  img.referrerPolicy = 'no-referrer';
  img.setAttribute('referrerpolicy', 'no-referrer');
  const el = h('span', { class: 'logo' + (className ? ' ' + className : '') }, initials, img);
  const state: LogoState = { img, initials, url: '', src: '', name: '' };
  states.set(el, state);
  img.addEventListener('load', () => {
    if (state.src && img.getAttribute('src') === state.src) {
      el.classList.add('has-img');
      // Carátula vertical (póster): el contenedor pasa a 2:3 por CSS para que se vea más alta sin deformarse.
      el.classList.toggle('is-portrait', img.naturalHeight > img.naturalWidth * 1.2);
    }
  });
  img.addEventListener('error', () => {
    const bad = img.getAttribute('src');
    if (!bad || bad !== state.src) return; // evento de una carga anterior ya reciclada
    const orig = state.url;
    el.classList.remove('has-img', 'is-portrait');
    // Si falló la variante https:// no se reintenta la http:// original: en página https sería contenido mixto.
    markFailed(orig);
    state.url = '';
    state.src = '';
    img.removeAttribute('src');
  });
  return el;
}

/** Actualiza un logo (nuevo o reciclado) con el nombre y la URL del canal actual. */
export function updateLogo(el: HTMLElement, name: string, url: string): void {
  const st = states.get(el);
  if (!st) return;
  if (st.name !== name) {
    st.name = name;
    st.initials.textContent = initialsOf(name);
    el.style.backgroundColor = 'hsl(207,' + (38 + (hueOf(name) % 9)) + '%,' + (20 + (hueOf(name) % 6)) + '%)';
  }
  const u = (url || '').trim();
  const next = u && usableLogoUrl(u) && !failed.has(u) ? u : '';
  if (next === st.url) return;
  st.url = next;
  el.classList.remove('has-img', 'is-portrait');
  if (next) {
    st.src = imageSrc(next);
    st.img.setAttribute('src', st.src);
  } else {
    st.src = '';
    st.img.removeAttribute('src');
  }
}
