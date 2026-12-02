/**
 * Botón Atrás de Android / mando de Fire TV dentro del APK.
 * Capacitor 6 no incluye el plugin App, así que MainActivity.java intercepta el Atrás y evalúa `window.canalBack()`:
 * true = la app lo ha consumido; false (o error) = la Activity se cierra. Aquí se conecta a handleSystemBack() y, en la
 * pantalla raíz, se exige pulsar Atrás dos veces seguidas para salir.
 * Vale con la copia instalada y con la web publicada (U13): evaluateJavascript se ejecuta en la página actual, sea cual sea su origen.
 */
import { handleSystemBack } from './nav';
import { isNativeApp } from './platform';
import { toast } from './ui/toast';

const EXIT_WINDOW_MS = 2500;
let lastRootBack = 0;

function canalBack(): boolean {
  try {
    if (handleSystemBack()) return true;
  } catch (_e) {
    return false;
  }
  const now = Date.now();
  if (now - lastRootBack < EXIT_WINDOW_MS) return false;
  lastRootBack = now;
  toast('Pulsa Atrás otra vez para salir', { kind: 'info', duration: 2200 });
  return true;
}

if (isNativeApp()) {
  (window as unknown as { canalBack?: () => boolean }).canalBack = canalBack;
}
