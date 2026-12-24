/**
 * Arranque y shell de Tinta TV: clases de modo, router de pantallas con historial (atrás del sistema), reproductor,
 * bienvenida, avisos y pantalla de error que nunca deja la app muerta.
 *
 * Módulos que llegan después (T9 mobile, T11 qr, T12 epg, T13 ajustes) se enchufan solos: se importan con
 * import.meta.glob (si el archivo no existe, simplemente no se carga) y se registran en ui/shared.ts.
 */
import './polyfills'; // SIEMPRE el primero: Capacitor y hls.js usan Object.entries (Chrome >= 54)
import { getLanState } from './lanManager';
import { startShell } from './shell';
import { guardAgainstFraming } from './security';
import './styles.css';
import { focusFirst, handleSystemBack, startNav } from './nav';
import type { NavHandle } from './nav';
import { resolveTheme, watchTheme } from './autoTheme';
import { applyRootClasses, currentMode, watchEnvironment } from './platform';
import type { UiMode } from './platform';
import { getSettings, subscribe as subscribeSettings } from './settings';
import { exportAll } from './db';
import type { Channel } from './types';
import { getLists, getWarning, initState, subscribeState } from './state';
import { captureFocus, clear, h, icon, restoreFocus, setFocusFallback } from './ui/dom';
import type { FocusToken } from './ui/dom';
import { toast } from './ui/toast';
import { setLandscape } from './landscape';
import { createPlayerView } from './ui/playerView';
import { startListAuto } from './listAuto';
import { onSleep } from './ui/sleepTimer';
import './ui/guideView';
import './ui/sportsView';
import './ui/vodView';
import { recoverVodProgress } from './vodPlay';
import type { PlayerView } from './ui/playerView';
import { createWelcome, isAbort, mountImportPage } from './ui/importView';
import type { Welcome } from './ui/importView';
import { mountListsPage } from './ui/listsView';
import { startRemote } from './ui/remoteView';
import { checkRemoteNow, getRemoteStatus } from './remoteConfig';
import { mountPanel } from './ui/panelView';
import { isPanelRoute } from './gistPanel';
import { consumeLaunchLink, getPage, getShellFactory, installKeyHooks, registerPage, truncate } from './ui/shared';
import type { AppContext, EngineLoan, Shell } from './ui/shared';
import './ui/tv';
import './sw-register';
import './nativeBack';

guardAgainstFraming();

// Módulos opcionales de otras tareas: se registran por efecto de importarlos.
import.meta.glob(['./ui/mobile.ts', './ui/settingsView.ts', './qr.ts', './epg.ts'], { eager: true });

registerPage({ id: 'lists', title: 'Listas', icon: 'list', mount: mountListsPage });
registerPage({ id: 'import', title: 'Añadir lista', icon: 'plus', mount: mountImportPage });

interface PageEntry {
  id: string;
  el: HTMLElement;
  destroy: (() => void) | null;
  token: FocusToken;
}

let appRoot!: HTMLElement;
let warnHost: HTMLElement;
let screens: HTMLElement;
let rootHolder: HTMLElement;
let nav: NavHandle | null = null;
let shell: Shell | null = null;
let welcome: Welcome | null = null;
let curMode: UiMode | null = null;
let mountedMode: UiMode | null = null;
let booted = false;
let fatal = false;
let lastErrorToast = 0;
let dismissedWarning = '';
let playerView: PlayerView | null = null;
let playerRestore: ((current: Channel) => boolean) | null = null;
const pages: PageEntry[] = [];

/* ───────────────────────── Contexto ───────────────────────── */

const app: AppContext = {
  mode: () => curMode || 'tv',
  openChannel,
  openPage,
  closePage: () => popPage(true),
  goHome,
  isPlayerOpen: () => playerView !== null,
  closePlayer: () => closePlayer(false),
};

/* ───────────────────────── Entorno (modo, tema, fuente) ───────────────────────── */

function applyEnv(): void {
  const s = getSettings();
  const mode = currentMode(s.mode);
  applyRootClasses(mode, resolveTheme(s.theme, mode), s.fontSize);
  if (mode !== curMode) {
    curMode = mode;
    if (booted && !fatal && mountedMode !== mode) {
      mountRoot();
      if (pages.length === 0 && playerView === null) focusRoot();
    }
  }
}

/* ───────────────────────── Pantalla principal (shell o bienvenida) ───────────────────────── */

function topScreen(): HTMLElement {
  return pages.length ? pages[pages.length - 1].el : rootHolder;
}

function destroyRoot(): void {
  if (shell) {
    try {
      shell.destroy();
    } catch (_e) {
      /* limpieza best-effort */
    }
    shell = null;
  }
  if (welcome) {
    try {
      welcome.destroy();
    } catch (_e) {
      /* limpieza best-effort */
    }
    welcome = null;
  }
  clear(rootHolder);
}

function mountRoot(): void {
  destroyRoot();
  const mode = curMode || 'tv';
  mountedMode = mode;
  if (getLists().length === 0) {
    welcome = createWelcome(app);
    rootHolder.appendChild(welcome.el);
  } else {
    const factory = getShellFactory(mode) || getShellFactory('tv');
    if (!factory) throw new Error('No hay ninguna interfaz registrada.');
    shell = factory(app);
    rootHolder.appendChild(shell.el);
  }
  rootHolder.classList.toggle('hidden', pages.length > 0);
}

function focusRoot(): void {
  if (welcome) welcome.focus();
  else if (shell) shell.focusDefault();
}

/* ───────────────────────── Páginas (listas, añadir, ajustes...) ───────────────────────── */

function openPage(id: string): boolean {
  const def = getPage(id);
  if (!def) return false;
  if (pages.length && pages[pages.length - 1].id === id) return true;
  const token = captureFocus();
  const back = h(
    'button',
    { class: 'btn btn-icon page-back', attrs: { type: 'button', 'aria-label': 'Volver', title: 'Volver' }, on: { click: () => popPage(true) } },
    icon('back', { size: 24 }),
  );
  const body = h('div', { class: 'page-body' });
  const el = h(
    'div',
    { class: 'screen page', attrs: { 'data-page': id } },
    h('header', { class: 'page-header' }, back, h('h1', { class: 'page-title', text: def.title })),
    body,
  );
  const prev = topScreen();
  prev.classList.add('hidden');
  screens.appendChild(el);
  let destroy: (() => void) | null = null;
  try {
    const d = def.mount(body, app);
    destroy = typeof d === 'function' ? d : null;
  } catch (e) {
    if (el.parentNode) el.parentNode.removeChild(el);
    prev.classList.remove('hidden');
    toast('No se pudo abrir «' + def.title + '»: ' + (e && (e as Error).message ? (e as Error).message : 'error'), { kind: 'error' });
    return false;
  }
  pages.push({ id, el, destroy, token });
  if (!focusFirst(el)) back.focus();
  return true;
}

function popPage(restore: boolean): void {
  const entry = pages.pop();
  if (!entry) return;
  if (entry.destroy) {
    try {
      entry.destroy();
    } catch (_e) {
      /* limpieza best-effort */
    }
  }
  if (entry.el.parentNode) entry.el.parentNode.removeChild(entry.el);
  const below = topScreen();
  below.classList.remove('hidden');
  if (pages.length === 0 && shell) shell.onShow();
  if (restore && !restoreFocus(entry.token)) focusRoot();
}

function closeAllPages(): void {
  while (pages.length) popPage(false);
}

function goHome(): void {
  closeAllPages();
  focusRoot();
}

/* ───────────────────────── Reproductor ───────────────────────── */

function openChannel(channel: Channel, list: Channel[], restore?: (current: Channel) => boolean, engine?: EngineLoan): void {
  if (playerView) return;
  const token = captureFocus();
  playerRestore = (cur) => (restore ? restore(cur) : false) || restoreFocus(token);
  const v = createPlayerView({ channel, list, engine, onClose: () => closePlayer(false) });
  playerView = v;
  appRoot.appendChild(v.el);
  v.start();
  setLandscape(true);
}

function closePlayer(silent: boolean): void {
  const v = playerView;
  if (!v) return;
  playerView = null;
  setLandscape(false);
  const current = v.getChannel();
  v.destroy();
  if (v.el.parentNode) v.el.parentNode.removeChild(v.el);
  const r = playerRestore;
  playerRestore = null;
  if (silent) return;
  if (!(r && r(current)) && !(nav && nav.ensureFocus())) focusRoot();
  // Cambios remotos aplazados mientras se veía un canal: se ofrecen al cerrar el reproductor.
  if (getRemoteStatus().lastKind === 'pending') {
    window.setTimeout(() => {
      if (!playerView) void checkRemoteNow('scheduled');
    }, 600);
  }
}

/* ───────────────────────── Atrás ───────────────────────── */

function onBack(): boolean {
  if (playerView) {
    // 1.ª pulsación: oculta los controles y deja solo la emisión; 2.ª: cierra el reproductor.
    if (playerView.handleBack()) return true;
    closePlayer(false);
    return true;
  }
  if (pages.length) {
    popPage(true);
    return true;
  }
  if (shell && shell.handleBack()) return true;
  return false;
}

let lastRootBack = 0;

/** Historial: siempre hay una entrada "de la app" delante de un centinela; atrás cierra cosas sin salir de la app. */
function initHistory(): void {
  try {
    const st = history.state as { canal?: number } | null;
    if (!st || st.canal !== 1) {
      history.replaceState({ canal: 0 }, '');
      history.pushState({ canal: 1 }, '');
    }
  } catch (_e) {
    return;
  }
  window.addEventListener('popstate', (ev: PopStateEvent) => {
    const st = ev.state as { canal?: number } | null;
    if (st && st.canal === 1) return; // adelante: nuestra propia entrada
    if (handleSystemBack()) {
      repushSentinel();
      return;
    }
    // Raíz: dos "atrás" seguidos salen de la app.
    const now = Date.now();
    if (now - lastRootBack < 2500) {
      try {
        history.back();
      } catch (_e) {
        /* no se puede salir */
      }
      return;
    }
    lastRootBack = now;
    toast('Pulsa Atrás otra vez para salir', { kind: 'info', duration: 2200 });
    repushSentinel();
  });
}

function repushSentinel(): void {
  try {
    history.pushState({ canal: 1 }, '');
  } catch (_e) {
    /* sin history API */
  }
}

/* ───────────────────────── Avisos ───────────────────────── */

function updateWarning(): void {
  clear(warnHost);
  const w = getWarning();
  if (!w || dismissedWarning === w) return;
  warnHost.appendChild(
    h(
      'div',
      { class: 'notice notice-warn app-warning', attrs: { role: 'alert' } },
      h('span', { class: 'grow', text: w }),
      h('button', {
        class: 'btn btn-ghost',
        text: 'Entendido',
        attrs: { type: 'button' },
        on: {
          click: () => {
            dismissedWarning = w;
            updateWarning();
            focusRoot();
          },
        },
      }),
    ),
  );
}

/* ───────────────────────── Errores globales y pantalla de error ───────────────────────── */

function errMsg(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string') return (e as Error).message;
  return 'Error desconocido';
}

function downloadJson(name: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { attrs: { href: url, download: name } });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function showFatal(err: unknown): void {
  fatal = true;
  if (!appRoot) return;
  if (playerView) closePlayer(true);
  closeAllPages();
  destroyRoot();
  clear(appRoot);
  const reload = h('button', { class: 'btn btn-primary', text: 'Recargar', attrs: { type: 'button', 'data-autofocus': '' }, on: { click: () => location.reload() } });
  const exportBtn = h('button', {
    class: 'btn',
    text: 'Exportar datos',
    attrs: { type: 'button' },
    on: {
      click: () => {
        exportAll().then(
          (backup) => {
            downloadJson('canal-copia-' + new Date().toISOString().slice(0, 10) + '.json', backup);
            toast('Copia exportada', { kind: 'success' });
          },
          () => toast('No se han podido exportar los datos', { kind: 'error' }),
        );
      },
    },
  });
  appRoot.appendChild(
    h(
      'div',
      { class: 'fatal' },
      h(
        'div',
        { class: 'state-error', attrs: { role: 'alert' } },
        icon('warning', { size: 48 }),
        h('h2', { text: 'Tinta TV no ha podido continuar' }),
        h('p', { text: truncate(errMsg(err), 300) }),
        h('p', { class: 'hint', text: 'Tus listas y favoritos siguen guardados en este dispositivo. Recarga la página; si el fallo se repite, exporta una copia de los datos.' }),
        h('div', null, reload, exportBtn),
      ),
    ),
  );
  reload.focus();
}

function onGlobalError(e: unknown): void {
  if (isAbort(e)) return;
  const msg = errMsg(e);
  if (/ResizeObserver loop|^Script error/i.test(msg)) return;
  if (!booted) {
    if (!fatal) showFatal(e);
    return;
  }
  const now = Date.now();
  if (now - lastErrorToast < 5000) return;
  lastErrorToast = now;
  toast('Algo no ha ido bien: ' + truncate(msg, 120), { kind: 'error' });
}

/* ───────────────────────── Arranque ───────────────────────── */

function buildFrame(): void {
  clear(appRoot);
  warnHost = h('div', { class: 'warn-host' });
  rootHolder = h('div', { class: 'screen screen-root' });
  screens = h('div', { class: 'screens' }, rootHolder);
  appRoot.appendChild(h('div', { class: 'app-frame' }, warnHost, screens));
  rootHolder.appendChild(h('div', { class: 'splash', attrs: { role: 'status' }, text: 'Cargando…' }));
}

function boot(): void {
  const el = document.getElementById('app');
  if (!el) throw new Error('Falta el contenedor #app.');
  appRoot = el;
  appRoot.classList.add('app');
  buildFrame();
  installKeyHooks();
  setFocusFallback(() => {
    const t = topScreen();
    return (t.querySelector('[data-autofocus]') as HTMLElement | null) || (t.querySelector('button,[tabindex]:not([tabindex="-1"])') as HTMLElement | null);
  });
  nav = startNav({
    root: appRoot,
    onBack,
    onMedia: (a) => (playerView ? playerView.handleMedia(a) : false),
    isPlayerOpen: () => playerView !== null,
    onPlayerKey: (a, ev) => (playerView ? playerView.handleKey(a, ev) : false),
    fallback: () => topScreen().querySelector('[data-autofocus]') as HTMLElement | null,
  });
  initHistory();
  subscribeSettings(applyEnv);
  watchEnvironment(applyEnv);
  watchTheme(applyEnv);
  applyEnv();

  subscribeState((ev) => {
    if (!booted || fatal) return;
    if (ev === 'db') {
      updateWarning();
      return;
    }
    if (ev === 'lists') {
      const empty = getLists().length === 0;
      if (empty !== (welcome !== null)) {
        if (empty) {
          if (playerView) closePlayer(true);
          // Con la gestión LAN activa, la página «Gestión a distancia» se queda (la bienvenida se monta detrás)
          // para que el móvil pueda añadir una lista nueva sin reiniciar nada.
          if (getLanState().status === 'off') closeAllPages();
        }
        mountRoot();
        if (pages.length === 0 && playerView === null) focusRoot();
      }
    }
  });

  initState().then(
    () => {
      try {
        mountRoot();
        booted = true;
        updateWarning();
        focusRoot();
        startRemote(app);
        startListAuto();
        onSleep(() => closePlayer(false));
        startShell();
        recoverVodProgress();
        // Al abrir siempre se ve el inicio, sin reproducir nada. El último canal solo se pone en la vista previa
        // al entrar en «TV en directo» (ajuste autoplayLast; ver tvLive.ts). Los enlaces de arranque siguen igual.
        consumeLaunchLink(app);
      } catch (e) {
        showFatal(e);
      }
    },
    (e: unknown) => showFatal(e),
  );
}

window.addEventListener('error', (ev: ErrorEvent) => onGlobalError(ev.error || ev.message));
window.addEventListener('unhandledrejection', (ev: PromiseRejectionEvent) => {
  ev.preventDefault();
  onGlobalError(ev.reason);
});

/** Panel de control (#panel): otra pantalla de la misma app, sin arrancar listas, reproductor ni sincronización. */
function bootPanel(): void {
  const el = document.getElementById('app');
  if (!el) throw new Error('Falta el contenedor #app.');
  el.classList.add('app');
  const s = getSettings();
  applyRootClasses('mobile', resolveTheme(s.theme, 'mobile'), s.fontSize);
  document.title = 'Panel de control · Tinta TV';
  mountPanel(el);
  window.addEventListener('hashchange', () => {
    if (!isPanelRoute(location.hash, location.search)) location.reload();
  });
}

try {
  if (isPanelRoute(location.hash, location.search)) bootPanel();
  else {
    boot();
    window.addEventListener('hashchange', () => {
      if (isPanelRoute(location.hash, location.search)) location.reload();
    });
  }
} catch (e) {
  const root = document.getElementById('app');
  if (root) {
    appRoot = root;
    showFatal(e);
  }
}
