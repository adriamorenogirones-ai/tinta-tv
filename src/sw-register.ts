/**
 * Registro del service worker (PWA offline-shell). Solo en producción, en http(s) real y fuera del APK nativo y de los
 * Android WebView (U13: con la web publicada dentro del APK no se registra, para que cada mejora llegue al abrir la app).
 * Ruta relativa al documento: funciona al servir la app desde una subcarpeta.
 *
 * Actualizaciones: nunca se recarga la página. Un SW nuevo espera; solo se le pide tomar el control cuando la pestaña
 * está oculta, no hay vídeo reproduciéndose y no hay un enlace de traspaso (#cfg) pendiente en sessionStorage (qr.ts).
 * Aun así la página abierta sigue con su código; la versión nueva se ve en la siguiente apertura.
 */
import { isNativeApp } from './platform';
import { isAndroidWebView } from './shell';

const PENDING_CFG_KEY = 'canal.pendingCfg';
const CHECK_MS = 60000;

function supported(): boolean {
  if (!import.meta.env.PROD) return false;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  if (typeof location === 'undefined' || (location.protocol !== 'https:' && location.protocol !== 'http:')) return false;
  // Ni en el APK (con la web publicada o con la copia instalada) ni en cualquier Android WebView aunque el puente nativo
  // no se haya cargado: ahí el service worker retrasaría las mejoras, que deben llegar al abrir la app.
  if (isNativeApp()) return false;
  return !isAndroidWebView(typeof navigator !== 'undefined' ? navigator.userAgent : '');
}

function playing(): boolean {
  const vids = document.getElementsByTagName('video');
  for (let i = 0; i < vids.length; i++) {
    const v = vids[i];
    if (!v.paused && !v.ended) return true;
  }
  return false;
}

function cfgPending(): boolean {
  try {
    return !!sessionStorage.getItem(PENDING_CFG_KEY);
  } catch (_e) {
    return false;
  }
}

function safeToSwap(): boolean {
  return document.visibilityState === 'hidden' && !playing() && !cfgPending();
}

function watchWaiting(reg: ServiceWorkerRegistration): void {
  const trySwap = (): void => {
    const w = reg.waiting;
    if (!w) return;
    if (safeToSwap()) w.postMessage({ type: 'SKIP_WAITING' });
  };
  const track = (sw: ServiceWorker | null): void => {
    if (!sw) return;
    sw.addEventListener('statechange', () => {
      if (sw.state === 'installed' && navigator.serviceWorker.controller) trySwap();
    });
  };
  reg.addEventListener('updatefound', () => track(reg.installing));
  track(reg.installing);
  document.addEventListener('visibilitychange', trySwap);
  window.setInterval(trySwap, CHECK_MS);
  trySwap();
}

function register(): void {
  const url = new URL('sw.js', document.baseURI).href;
  const scope = new URL('./', document.baseURI).href;
  navigator.serviceWorker
    .register(url, { scope })
    .then((reg) => {
      watchWaiting(reg);
      // Comprueba si hay versión nueva al volver a la app.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => undefined);
      });
    })
    .catch(() => {
      /* sin SW la app funciona igual, solo sin modo offline */
    });
}

if (supported()) {
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register);
}
