/**
 * Gestos del reproductor en móvil (extensión de playerView):
 *   - Swipe horizontal = canal siguiente (hacia la izquierda) o anterior (hacia la derecha).
 *   - Umbral de 64 px y 900 ms como máximo; se descartan los gestos verticales (el recorrido vertical no puede superar
 *     el 60 % del horizontal) y cualquier gesto con más de un dedo.
 *   - Se ignoran los gestos que empiezan a menos de 24 px de un borde: ahí vive el gesto "atrás" de iOS.
 *   - Un toque con los controles ocultos solo los muestra: nunca pulsa un botón por accidente.
 *
 * Mientras el reproductor está abierto marca <html> con `has-player` (los avisos pasan arriba para no tapar los controles).
 * Solo actúa en modo móvil: el modo se consulta en cada evento, así que cambiar TV <-> móvil en vivo no deja nada roto.
 */
import { hasOpenDialog } from './dialog';
import { registerPlayerExtension } from './shared';

const EDGE_PX = 24;
const MIN_DX = 64;
const MAX_MS = 900;
const VERTICAL_RATIO = 0.6;
const GUARD_MS = 400;

registerPlayerExtension((api) => {
  const root = document.documentElement;
  const el = api.el;
  root.classList.add('has-player');

  let tracking = false;
  let sx = 0;
  let sy = 0;
  let st = 0;
  let guardUntil = 0;

  const isMobile = (): boolean => root.classList.contains('mode-mobile');

  const onStart = (ev: TouchEvent): void => {
    if (ev.touches.length !== 1) {
      tracking = false; // varios dedos: no es un swipe
      return;
    }
    tracking = false;
    if (!isMobile() || hasOpenDialog()) return;
    const target = ev.target as Element | null;
    if (target && target.closest && target.closest('button,input,a,select,textarea,.player-status')) return;
    const t = ev.touches[0];
    if (t.clientX < EDGE_PX || t.clientX > window.innerWidth - EDGE_PX) return; // gesto atrás de iOS
    tracking = true;
    sx = t.clientX;
    sy = t.clientY;
    st = Date.now();
  };

  const onMove = (ev: TouchEvent): void => {
    if (!tracking) return;
    if (ev.touches.length !== 1) {
      tracking = false;
      return;
    }
    const t = ev.touches[0];
    const dx = Math.abs(t.clientX - sx);
    const dy = Math.abs(t.clientY - sy);
    if (dy > 12 && dy > dx) tracking = false; // gesto vertical
  };

  const onEnd = (ev: TouchEvent): void => {
    if (!tracking) return;
    tracking = false;
    if (ev.touches.length > 0 || ev.changedTouches.length === 0) return;
    const t = ev.changedTouches[0];
    const dx = t.clientX - sx;
    const dy = t.clientY - sy;
    if (Date.now() - st > MAX_MS) return;
    if (Math.abs(dx) < MIN_DX) return;
    if (Math.abs(dy) > Math.abs(dx) * VERTICAL_RATIO) return;
    guardUntil = Date.now() + GUARD_MS;
    if (dx < 0) api.next();
    else api.prev();
  };

  const onCancel = (): void => {
    tracking = false;
  };

  // Con los controles ocultos (o justo tras un swipe) un clic no debe activar ningún botón: solo muestra los controles.
  const onClickCapture = (ev: MouseEvent): void => {
    if (!isMobile()) return;
    const t = ev.target as Element | null;
    const inGuard = Date.now() < guardUntil;
    const onHiddenUi = el.classList.contains('hide-ui') && !!t && !!t.closest && !!t.closest('.player-top,.player-bottom');
    if (!inGuard && !onHiddenUi) return;
    ev.stopImmediatePropagation();
    ev.preventDefault();
    if (onHiddenUi) api.showControls();
  };

  el.addEventListener('touchstart', onStart);
  el.addEventListener('touchmove', onMove);
  el.addEventListener('touchend', onEnd);
  el.addEventListener('touchcancel', onCancel);
  el.addEventListener('click', onClickCapture, true);

  return () => {
    root.classList.remove('has-player');
    el.removeEventListener('touchstart', onStart);
    el.removeEventListener('touchmove', onMove);
    el.removeEventListener('touchend', onEnd);
    el.removeEventListener('touchcancel', onCancel);
    el.removeEventListener('click', onClickCapture, true);
  };
});
