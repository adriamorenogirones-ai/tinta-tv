/**
 * Traspaso de listas por QR/enlace (T11).
 *   - Pestaña "Traspaso QR" en Añadir lista: elegir qué lista traspasar (o escribir datos), "Mostrar QR" / "Ocultar",
 *     "Copiar enlace" y "Pegar enlace de traspaso" (necesario en iPhone: la PWA instalada no comparte almacenamiento con Safari).
 *   - Manejador del fragmento `#cfg=` (al abrir el enlace y con la app ya abierta): limpia el fragmento enseguida,
 *     pide confirmación mostrando el host (y el usuario si es Xtream, nunca la contraseña) y nunca importa solo.
 * El QR de Xtream contiene la contraseña legible: no se enseña hasta pulsar "Mostrar QR", con aviso.
 */
import qrcode from 'qrcode-generator';
import { createImportError } from './types';
import type { Playlist } from './types';
import { importFromUrl, importFromXtream, prepareUrl, refreshList } from './importers';
import type { ImportResult } from './importers';
import { formatReport } from './parser';
import { isNativeApp } from './platform';
import { isRemoteShellLocation } from './shell';
import { getSettings, updateSettings } from './settings';
import { getLists, importedList, isReady } from './state';
import {
  buildTransferLink,
  displayHost,
  hostScope,
  isHttpUrl,
  normalizePublicUrl,
  parseAnyLink,
  payloadFromPlaylist,
  validatePayload,
  WARN_TOO_BIG,
} from './qrPayload';
import type { DevicePayload, DirectedPayload, HostScope, RemotePayload, TransferPayload } from './qrPayload';
import { clear, h, icon } from './ui/dom';
import { openDialog } from './ui/dialog';
import { openImportPage, showImportError } from './ui/importView';
import { registerImportSource, registerLaunchLinkHandler } from './ui/shared';
import type { AppContext, ImportJob, ImportSourceApi } from './ui/shared';
import { toast } from './ui/toast';

/* ───────────────────────── Arranque: el fragmento no debe quedar en el historial ───────────────────────── */

const CFG_RE = /^#cfg=/;
let bootHash = '';
let lastApp: AppContext | null = null;

function cleanUrl(): void {
  try {
    const st = history.state === null || history.state === undefined ? { canal: 1 } : history.state;
    history.replaceState(st, '', location.pathname + location.search);
  } catch (_e) {
    /* sin history API: el fragmento se queda */
  }
}

/**
 * Este módulo se evalúa ANTES de que main.ts cree el historial (initHistory hace replaceState + pushState y copiaría el
 * fragmento a las dos entradas, de modo que "atrás" lo devolvería). Se limpia ya y se restaura solo en la entrada
 * actual en un microtask (tras initHistory, antes de que main llame a consumeLaunchLink). Así la entrada previa nace limpia.
 */
const PENDING_KEY = 'canal.pendingCfg';

function pendingSave(hash: string): void {
  try {
    sessionStorage.setItem(PENDING_KEY, hash);
  } catch (_e) {
    /* sin sessionStorage: solo se pierde la recuperación tras una recarga */
  }
}

function pendingClear(): void {
  try {
    sessionStorage.removeItem(PENDING_KEY);
  } catch (_e) {
    /* nada */
  }
}

function pendingRead(): string {
  try {
    const v = sessionStorage.getItem(PENDING_KEY) || '';
    return CFG_RE.test(v) ? v : '';
  } catch (_e) {
    return '';
  }
}

/*
 * El fragmento ya se ha limpiado de la URL, así que una recarga durante el arranque (p. ej. el servidor de desarrollo
 * de Vite recarga al optimizar dependencias, o se actualiza el service worker) perdería el enlace y la app abriría
 * sin diálogo. Por eso se guarda en sessionStorage (solo esta pestaña) hasta que el diálogo de importación se cierra.
 */
(function earlyClean(): void {
  try {
    if (typeof location === 'undefined' || typeof history === 'undefined') return;
    let hs = '';
    if (CFG_RE.test(location.hash)) {
      hs = location.hash;
      pendingSave(hs);
    } else if (!location.hash) hs = pendingRead();
    if (!hs) return;
    bootHash = hs;
    history.replaceState(history.state, '', location.pathname + location.search);
    Promise.resolve().then(() => {
      try {
        if (bootHash && !location.hash) history.replaceState(history.state, '', location.pathname + location.search + bootHash);
      } catch (_e) {
        /* nada */
      }
    });
  } catch (_e) {
    /* nada */
  }
})();

/* ───────────────────────── URL pública de la app ───────────────────────── */

export interface PublicUrlInfo {
  /** URL de la app sin fragmento, o null si no hay ninguna utilizable. */
  url: string | null;
  source: 'settings' | 'env' | 'location' | 'none';
  scope: HostScope | null;
  /** Aviso claro (localhost, red local, sin URL) o null. */
  warning: string | null;
}

function warningFor(scope: HostScope): string | null {
  if (scope === 'local') {
    return 'Esta dirección es de localhost: solo funciona en este mismo dispositivo y los demás no podrán abrir el QR. Escribe abajo la dirección pública de la app.';
  }
  if (scope === 'private') return 'Esta dirección es de tu red local: solo la abrirán los dispositivos conectados a la misma red.';
  return null;
}

function infoFor(url: string, source: 'settings' | 'env' | 'location'): PublicUrlInfo {
  const scope = hostScope(url);
  return { url, source, scope, warning: warningFor(scope) };
}

/** settings.publicUrl → VITE_PUBLIC_URL → ubicación actual (http/https real y no la app nativa). */
export function getPublicAppUrl(): PublicUrlInfo {
  const fromSettings = normalizePublicUrl(getSettings().publicUrl);
  if (fromSettings.ok && fromSettings.url) return infoFor(fromSettings.url, 'settings');
  let envUrl = '';
  try {
    envUrl = (import.meta.env && import.meta.env.VITE_PUBLIC_URL) || '';
  } catch (_e) {
    envUrl = '';
  }
  const fromEnv = normalizePublicUrl(envUrl);
  if (fromEnv.ok && fromEnv.url) return infoFor(fromEnv.url, 'env');
  // En el APK con la web publicada (U13) la ubicación ES la dirección pública: se usa. Con la copia instalada
  // (http://localhost) no, como siempre.
  const here0 = typeof location !== 'undefined' ? location : null;
  const remoteShell = !!here0 && isRemoteShellLocation(isNativeApp(), here0.protocol, here0.hostname);
  if ((!isNativeApp() || remoteShell) && typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) {
    const here = location.origin + location.pathname;
    if (isHttpUrl(here, 2000)) return infoFor(here, 'location');
  }
  return {
    url: null,
    source: 'none',
    scope: null,
    warning:
      'No hay una dirección pública de Tinta TV para poner en el QR. Escríbela abajo (por ejemplo https://midominio.com/tinta-tv/) y se guardará en Ajustes de esta app.',
  };
}

/* ───────────────────────── Dibujo del QR ───────────────────────── */

/** Máximo de módulos por lado al que se intenta llegar con la corrección de errores más alta posible (versión 8). */
const PREFERRED_MODULES = 49;
const MARGIN_MODULES = 4;

export interface QrMatrix {
  count: number;
  level: string;
  isDark(row: number, col: number): boolean;
}

let encoderReady = false;

/** Genera la matriz con la corrección de errores más alta (H→L) que no pase de PREFERRED_MODULES; si no cabe, la más baja. */
export function buildQrMatrix(text: string): QrMatrix | null {
  if (!encoderReady) {
    encoderReady = true;
    const f = (qrcode as unknown as { stringToBytesFuncs?: { [k: string]: (s: string) => number[] } }).stringToBytesFuncs;
    if (f && f['UTF-8']) (qrcode as unknown as { stringToBytes: (s: string) => number[] }).stringToBytes = f['UTF-8'];
  }
  const levels: Array<'H' | 'Q' | 'M' | 'L'> = ['H', 'Q', 'M', 'L'];
  let best: QrMatrix | null = null;
  for (let i = 0; i < levels.length; i++) {
    try {
      const q = qrcode(0, levels[i]);
      q.addData(text, 'Byte');
      q.make();
      const m: QrMatrix = { count: q.getModuleCount(), level: levels[i], isDark: (r, c) => q.isDark(r, c) };
      if (m.count <= PREFERRED_MODULES) return m;
      best = m;
    } catch (_e) {
      /* no cabe con este nivel: se prueba uno más bajo */
    }
  }
  return best;
}

/** Canvas blanco con margen de 4 módulos y módulos de tamaño entero en píxeles de dispositivo (nítido al escalar). */
export function renderQrCanvas(m: QrMatrix, targetCss: number, label?: string): HTMLCanvasElement | null {
  const total = m.count + MARGIN_MODULES * 2;
  const dpr = Math.max(1, Math.min(4, window.devicePixelRatio || 1));
  const cell = Math.max(2, Math.floor((targetCss * dpr) / total));
  const px = cell * total;
  const canvas = h('canvas', { attrs: { role: 'img', 'aria-label': label || 'Código QR de traspaso' } });
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < m.count; r++) {
    for (let c = 0; c < m.count; c++) {
      if (m.isDark(r, c)) ctx.fillRect((c + MARGIN_MODULES) * cell, (r + MARGIN_MODULES) * cell, cell, cell);
    }
  }
  const css = px / dpr;
  canvas.style.width = css + 'px';
  canvas.style.maxWidth = '100%';
  canvas.style.height = 'auto';
  canvas.style.display = 'block';
  canvas.style.imageRendering = 'pixelated';
  return canvas;
}

/* ───────────────────────── Portapapeles ───────────────────────── */

function legacyCopy(text: string): boolean {
  const prev = document.activeElement as HTMLElement | null;
  const ta = h('textarea', { attrs: { readonly: true, 'aria-hidden': 'true', tabindex: -1, 'data-nav-skip': '' } });
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '0';
  ta.style.width = '1px';
  ta.style.height = '1px';
  ta.style.opacity = '0';
  ta.style.fontSize = '16px';
  document.body.appendChild(ta);
  let ok = false;
  try {
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = document.execCommand('copy');
  } catch (_e) {
    ok = false;
  }
  document.body.removeChild(ta);
  if (prev && typeof prev.focus === 'function') prev.focus();
  return ok;
}

export function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).then(
        () => true,
        () => legacyCopy(text),
      );
    }
  } catch (_e) {
    /* se prueba el método antiguo */
  }
  return Promise.resolve(legacyCopy(text));
}

/** Último recurso si no hay portapapeles: el enlace en un campo seleccionado para copiarlo a mano. */
export function showLinkDialog(link: string): void {
  const ta = h('textarea', { class: 'textarea', attrs: { readonly: true, rows: 4, 'aria-label': 'Enlace de traspaso' } });
  ta.value = link;
  ta.addEventListener('focus', () => ta.select());
  openDialog({
    title: 'Copia el enlace a mano',
    body: h('div', null, h('p', { class: 'dialog-text', text: 'Este dispositivo no permite copiar automáticamente. Selecciona el texto y cópialo.' }), ta),
    buttons: [{ label: 'Cerrar', kind: 'primary' }],
    initialFocus: ta,
  });
}

/* ───────────────────────── Importación desde un payload ───────────────────────── */

function normHost(host: string): string {
  return host.trim().toLowerCase().replace(/^http:\/\//, '').replace(/\/+$/, '');
}

/** Lista ya existente que corresponde al mismo origen (misma URL o mismas credenciales Xtream). */
function findExisting(p: TransferPayload): Playlist | null {
  const lists = getLists();
  for (let i = 0; i < lists.length; i++) {
    const l = lists[i];
    if (p.t === 'xtream') {
      if (l.kind === 'xtream' && l.xtream && normHost(l.xtream.host) === normHost(p.h) && l.xtream.username === p.u && l.xtream.password === p.p) return l;
    } else if (l.kind === 'url' && l.sourceUrl) {
      let target = p.u;
      try {
        target = prepareUrl(p.u);
      } catch (_e) {
        target = p.u;
      }
      if (l.sourceUrl === target || l.sourceUrl === p.u) return l;
    }
  }
  return null;
}

function importPromise(p: TransferPayload, existing: Playlist | null, name: string | undefined, signal: AbortSignal | undefined): Promise<ImportResult> {
  if (existing) return refreshList(existing, { signal });
  if (p.t === 'url') return importFromUrl(p.u, { name: name || p.n, signal });
  return importFromXtream({ host: p.h, username: p.u, password: p.p }, name || p.n, { signal });
}

function jobFor(p: TransferPayload, existing: Playlist | null, name: string | undefined): ImportJob {
  return {
    label: (existing ? 'Actualizando «' : 'Importando «') + displayHost(p) + '»…',
    run: (signal) => importPromise(p, existing, name, signal),
  };
}

function isAbortError(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError';
}

/** Importación fuera de la página de Añadir lista (enlace abierto): diálogo con cancelación y errores con alternativas. */
function runLaunchImport(p: TransferPayload, existing: Playlist | null, app: AppContext): void {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const label = (existing ? 'Actualizando «' : 'Importando «') + displayHost(p) + '»';
  let finished = false;
  const dlg = openDialog({
    title: label,
    body: h('div', null, h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }), h('p', { class: 'dialog-text', text: 'Descargando la lista…' })),
    buttons: ctrl ? [{ label: 'Cancelar', value: 'cancel' }] : [],
    dismissable: false,
    onClose: (r) => {
      if (r === 'cancel' && !finished && ctrl) ctrl.abort();
    },
  });
  let pr: Promise<ImportResult>;
  try {
    pr = importPromise(p, existing, undefined, ctrl ? ctrl.signal : undefined);
  } catch (e) {
    pr = Promise.reject(e);
  }
  pr.then((res) => importedList(res.playlist).then(() => res)).then(
    (res) => {
      finished = true;
      dlg.close('done');
      toast((existing ? 'Lista actualizada: ' : 'Lista importada: ') + formatReport(res.report), { kind: 'success', duration: 4500 });
      app.goHome();
    },
    (err: unknown) => {
      finished = true;
      dlg.close('done');
      if (isAbortError(err)) {
        toast('Importación cancelada', { kind: 'info' });
        return;
      }
      showImportError(err, {
        retry: () => runLaunchImport(p, existing, app),
        file: () => openImportPage(app, 'file'),
        text: () => openImportPage(app, 'text'),
        url: () => openImportPage(app, 'url'),
        xtream: () => openImportPage(app, 'xtream'),
        manage: () => app.openPage('lists'),
      });
    },
  );
}

let offering = false;

/** Pregunta antes de importar: muestra el host (y el usuario si es Xtream, nunca la contraseña). */
function offerImport(p: TransferPayload, app: AppContext): void {
  if (offering) return;
  offering = true;
  const host = displayHost(p);
  const existing = findExisting(p);
  const body = h('div', null);
  body.appendChild(h('p', { class: 'dialog-text', text: 'Se ha abierto un enlace de traspaso de lista.' }));
  body.appendChild(h('p', { class: 'dialog-text', text: 'Servidor: ' + host }));
  if (p.t === 'xtream') body.appendChild(h('p', { class: 'dialog-text', text: 'Usuario: ' + p.u }));
  body.appendChild(h('p', { class: 'hint', text: 'Solo se importará si lo confirmas. Comprueba que reconoces este servidor.' }));
  if (existing) body.appendChild(h('p', { class: 'hint', text: 'Ya tienes esta lista («' + existing.name + '»): se actualizará en vez de duplicarla.' }));
  openDialog({
    title: existing ? 'Actualizar «' + host + '»' : 'Importar «' + host + '»',
    body,
    className: 'dialog-wide',
    buttons: [
      { label: 'Cancelar', value: 'cancel' },
      { label: existing ? 'Actualizar «' + host + '»' : 'Importar «' + host + '»', value: 'import', kind: 'primary', autofocus: true },
    ],
    onClose: (r) => {
      offering = false;
      pendingClear();
      if (r === 'import') runLaunchImport(p, existing, app);
    },
  });
}

/** U6: manejador de los enlaces v2 (dirigidos a un aparato / QR de aparato). Lo registra ui/remoteView.ts. */
export type V2Handler = (payload: DirectedPayload | DevicePayload | RemotePayload, app: AppContext) => void;
let v2Handler: V2Handler | null = null;

export function registerV2Handler(fn: V2Handler): void {
  v2Handler = fn;
}

function handleLaunchHash(hash: string, app: AppContext): boolean {
  if (!CFG_RE.test(hash)) return false;
  lastApp = app;
  cleanUrl();
  const payload = parseAnyLink(hash);
  if (!payload) {
    pendingClear();
    toast('El enlace de traspaso no es válido o está incompleto', { kind: 'error' });
    return true;
  }
  if (payload.v === 2) {
    pendingClear();
    if (v2Handler) v2Handler(payload, app);
    else toast('Este enlace es para gestionar un aparato y esta versión no puede abrirlo', { kind: 'error' });
    return true;
  }
  offerImport(payload, app);
  return true;
}

registerLaunchLinkHandler(handleLaunchHash);

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    const hs = location.hash;
    if (!CFG_RE.test(hs) || !isReady()) return;
    if (lastApp) {
      handleLaunchHash(hs, lastApp);
    } else {
      // Aún no se conoce el contexto de la app: recargar con el fragmento puesto lo procesa el arranque normal.
      try {
        location.reload();
      } catch (_e) {
        /* nada */
      }
    }
  });
}

/* ───────────────────────── Pestaña "Traspaso QR" ───────────────────────── */

interface SourceOption {
  id: string;
  label: string;
  payload: TransferPayload | null;
  /** true si es una lista que no se puede traspasar (archivo, texto, demo). */
  blocked: boolean;
}

function textInput(placeholder: string, type: string): HTMLInputElement {
  return h('input', {
    class: 'input',
    attrs: { type, placeholder, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', inputmode: type === 'url' ? 'url' : null },
  });
}

function field(label: string, input: HTMLElement, hint?: string): HTMLElement {
  const f = h('label', { class: 'field' }, h('span', { class: 'label', text: label }), input);
  if (hint) f.appendChild(h('span', { class: 'hint', text: hint }));
  return f;
}

function mountQrTab(host: HTMLElement, api: ImportSourceApi): { focus(): void; destroy(): void } {
  lastApp = api.app;
  let destroyed = false;
  let currentLink: string | null = null;
  let selected = '';
  let manualKind: 'url' | 'xtream' = 'url';

  /* --- origen --- */
  const options: SourceOption[] = [];
  const lists = getLists();
  for (let i = 0; i < lists.length; i++) {
    const pl = payloadFromPlaylist(lists[i]);
    options.push({ id: 'list:' + lists[i].id, label: lists[i].name, payload: pl, blocked: pl === null });
  }
  options.push({ id: 'manual', label: 'Escribir los datos…', payload: null, blocked: false });
  selected = options[0].id;

  const sourceBox = h('div', { class: 'import-actions', attrs: { role: 'group', 'aria-label': 'Qué lista traspasar' } });
  const sourceBtns: HTMLButtonElement[] = [];
  for (let i = 0; i < options.length; i++) {
    const o = options[i];
    const btn = h('button', {
      class: 'btn',
      text: o.label,
      attrs: { type: 'button', 'aria-pressed': 'false', 'data-focus-key': 'qr-src-' + i },
      on: { click: () => select(o.id) },
    });
    sourceBtns.push(btn);
    sourceBox.appendChild(btn);
  }

  /* --- datos manuales --- */
  const kindUrl = h('button', { class: 'seg-btn', text: 'URL de lista', attrs: { type: 'button', 'aria-pressed': 'true' }, on: { click: () => setKind('url') } });
  const kindX = h('button', { class: 'seg-btn', text: 'Xtream', attrs: { type: 'button', 'aria-pressed': 'false' }, on: { click: () => setKind('xtream') } });
  const mUrl = textInput('https://servidor.com/lista.m3u', 'url');
  const mHost = textInput('servidor.com:8080', 'text');
  const mUser = textInput('usuario', 'text');
  const mPass = textInput('contraseña', 'password');
  const urlFields = h('div', null, field('Dirección de la lista (URL)', mUrl));
  const xFields = h('div', { class: 'hidden' }, field('Servidor', mHost, 'Con el puerto si lo hay.'), field('Usuario', mUser), field('Contraseña', mPass));
  const manualBox = h(
    'div',
    { class: 'hidden' },
    h('div', { class: 'seg', attrs: { role: 'group', 'aria-label': 'Tipo de datos' } }, kindUrl, kindX),
    h('div', { class: 'import-gap' }),
    urlFields,
    xFields,
  );

  function setKind(k: 'url' | 'xtream'): void {
    manualKind = k;
    kindUrl.setAttribute('aria-pressed', k === 'url' ? 'true' : 'false');
    kindX.setAttribute('aria-pressed', k === 'xtream' ? 'true' : 'false');
    urlFields.classList.toggle('hidden', k !== 'url');
    xFields.classList.toggle('hidden', k !== 'xtream');
    hideQr();
    updateWarn();
  }

  /* --- avisos --- */
  const passWarn = h('div', { class: 'notice notice-warn' });
  passWarn.textContent = 'Los datos Xtream viajan en el QR con la contraseña legible: quien lo vea o lo fotografíe podrá usarla. Muéstralo solo a quien quieras y pulsa «Ocultar» al terminar.';
  const msg = h('div', { class: 'msg-error import-msg', attrs: { role: 'alert' } });

  function selectedOption(): SourceOption {
    for (let i = 0; i < options.length; i++) if (options[i].id === selected) return options[i];
    return options[options.length - 1];
  }

  function isXtreamSelected(): boolean {
    const o = selectedOption();
    if (o.id === 'manual') return manualKind === 'xtream';
    return !!o.payload && o.payload.t === 'xtream';
  }

  function updateWarn(): void {
    passWarn.classList.toggle('hidden', !isXtreamSelected());
  }

  function select(id: string): void {
    selected = id;
    for (let i = 0; i < options.length; i++) {
      const on = options[i].id === id;
      sourceBtns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
      sourceBtns[i].classList.toggle('btn-primary', on);
    }
    manualBox.classList.toggle('hidden', id !== 'manual');
    hideQr();
    msg.textContent = '';
    updateWarn();
  }

  /* --- dirección pública --- */
  const urlInfoText = h('div', { class: 'hint' });
  const urlWarn = h('div', { class: 'notice notice-warn hidden' });
  const urlInput = textInput('https://midominio.com/tinta-tv/', 'url');
  const urlErr = h('div', { class: 'msg-error import-msg', attrs: { role: 'alert' } });
  const urlSave = h('button', { class: 'btn btn-primary', text: 'Guardar dirección', attrs: { type: 'button' }, on: { click: () => saveUrl() } });
  const urlEdit = h('div', { class: 'hidden' }, field('Dirección pública de la app', urlInput, 'Se guarda en Ajustes. Déjala vacía para usar la automática.'), urlErr, h('div', { class: 'import-actions' }, urlSave));
  const urlToggle = h('button', { class: 'btn btn-ghost', text: 'Cambiar dirección', attrs: { type: 'button', 'aria-expanded': 'false' }, on: { click: () => toggleUrlEdit() } });
  urlInput.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      saveUrl();
    }
  });

  function toggleUrlEdit(force?: boolean): void {
    const open = force !== undefined ? force : urlEdit.classList.contains('hidden');
    urlEdit.classList.toggle('hidden', !open);
    urlToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) urlInput.focus();
  }

  function saveUrl(): void {
    const r = normalizePublicUrl(urlInput.value);
    if (!r.ok) {
      urlErr.textContent = r.reason;
      urlInput.classList.add('input-error');
      urlInput.focus();
      return;
    }
    urlErr.textContent = '';
    urlInput.classList.remove('input-error');
    updateSettings({ publicUrl: r.url });
    hideQr();
    refreshUrlInfo();
    toast(r.url ? 'Dirección guardada en Ajustes' : 'Se usará la dirección automática', { kind: 'success' });
  }

  function refreshUrlInfo(): void {
    const info = getPublicAppUrl();
    urlInfoText.textContent = info.url ? 'El QR abrirá: ' + info.url + (info.source === 'settings' ? ' (de Ajustes)' : info.source === 'env' ? ' (de la configuración de la app)' : '') : 'Sin dirección pública.';
    urlWarn.textContent = info.warning || '';
    urlWarn.classList.toggle('hidden', !info.warning);
    if (!info.url) {
      urlEdit.classList.remove('hidden');
      urlToggle.setAttribute('aria-expanded', 'true');
    }
    urlInput.value = getSettings().publicUrl;
  }

  /* --- QR --- */
  const qrHost = h('div', { style: { background: '#ffffff', display: 'inline-block', 'line-height': '0', 'border-radius': '6px', 'max-width': '100%' } });
  const qrNotice = h('div', { class: 'notice notice-warn hidden', attrs: { role: 'status' } });
  const qrCaption = h('p', { class: 'hint', text: 'Apunta la cámara del otro dispositivo al código. Tamaño pensado para leerlo desde lejos en la tele.' });
  const copyBtn = h('button', { class: 'btn', attrs: { type: 'button' }, on: { click: () => doCopy() } }, icon('link', { size: 24 }), 'Copiar enlace');
  const hideBtn = h('button', { class: 'btn', text: 'Ocultar', attrs: { type: 'button' }, on: { click: () => hideQr(true) } });
  const qrArea = h('div', { class: 'panel hidden', attrs: { 'aria-live': 'polite' } }, qrNotice, qrHost, qrCaption, h('div', { class: 'import-actions' }, hideBtn, copyBtn));
  const showBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' }, on: { click: () => showQr() } }, icon('qr', { size: 24 }), 'Mostrar QR');

  function hideQr(focus?: boolean): void {
    currentLink = null;
    clear(qrHost);
    qrArea.classList.add('hidden');
    showBtn.classList.remove('hidden');
    if (focus) showBtn.focus();
  }

  function readManual(): TransferPayload | null {
    if (manualKind === 'url') {
      let v = mUrl.value.trim();
      if (v !== '' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = 'https://' + v;
      const p = validatePayload({ v: 1, t: 'url', u: v });
      if (!p) {
        msg.textContent = 'Escribe una dirección http:// o https:// válida.';
        mUrl.focus();
      }
      return p;
    }
    const p = validatePayload({ v: 1, t: 'xtream', h: mHost.value.trim(), u: mUser.value.trim(), p: mPass.value.trim() });
    if (!p) {
      msg.textContent = 'Revisa el servidor (servidor.com:8080), el usuario y la contraseña.';
      (mHost.value.trim() === '' ? mHost : mUser.value.trim() === '' ? mUser : mPass.value.trim() === '' ? mPass : mHost).focus();
    }
    return p;
  }

  function showQr(): void {
    msg.textContent = '';
    const info = getPublicAppUrl();
    if (!info.url) {
      refreshUrlInfo();
      toggleUrlEdit(true);
      msg.textContent = 'Antes de crear el QR escribe la dirección pública de la app.';
      return;
    }
    const o = selectedOption();
    let payload: TransferPayload | null;
    let blocked = false;
    if (o.id === 'manual') {
      payload = readManual();
      if (!payload) return;
    } else {
      payload = o.payload;
      blocked = o.blocked;
    }
    let tl = buildTransferLink(info.url, payload, blocked);
    let matrix = buildQrMatrix(tl.link);
    if (!matrix && tl.included) {
      tl = { link: buildTransferLink(info.url, null).link, included: false, warning: WARN_TOO_BIG };
      matrix = buildQrMatrix(tl.link);
    }
    if (!matrix) {
      msg.textContent = 'No se ha podido crear el QR con esos datos.';
      return;
    }
    const target = api.app.mode() === 'tv' ? 520 : Math.max(200, Math.min(320, (window.innerWidth || 360) - 72));
    const canvas = renderQrCanvas(matrix, target);
    if (!canvas) {
      msg.textContent = 'Este dispositivo no puede dibujar el QR. Usa «Copiar enlace».';
    }
    clear(qrHost);
    if (canvas) qrHost.appendChild(canvas);
    currentLink = tl.link;
    const notes: string[] = [];
    if (tl.warning) notes.push(tl.warning + '. El QR solo abre la app, sin la lista.');
    if (info.warning) notes.push(info.warning);
    if (tl.included && payload && payload.t === 'xtream') notes.push('Este QR contiene la contraseña legible. Ocúltalo cuando termines.');
    qrNotice.textContent = notes.join(' ');
    qrNotice.classList.toggle('hidden', notes.length === 0);
    qrArea.classList.remove('hidden');
    showBtn.classList.add('hidden');
    hideBtn.focus();
    if (typeof qrArea.scrollIntoView === 'function') {
      try {
        qrArea.scrollIntoView({ block: 'nearest' });
      } catch (_e) {
        /* nada */
      }
    }
  }

  function doCopy(): void {
    const link = currentLink;
    if (!link) return;
    copyText(link).then((ok) => {
      if (destroyed) return;
      if (ok) toast('Enlace copiado', { kind: 'success' });
      else {
        toast('No se pudo copiar automáticamente', { kind: 'error' });
        showLinkDialog(link);
      }
    });
  }

  /* --- pegar enlace de traspaso --- */
  const pasteInput = textInput('Pega aquí el enlace de traspaso', 'text');
  const pasteMsg = h('div', { class: 'msg-error import-msg', attrs: { role: 'alert' } });
  const pasteBtn = h('button', { class: 'btn btn-primary', text: 'Importar', attrs: { type: 'button' }, on: { click: () => submitPaste() } });
  pasteInput.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      submitPaste();
    }
  });
  function submitPaste(): void {
    const p = parseAnyLink(pasteInput.value);
    if (p && p.v === 2) {
      pasteMsg.textContent = '';
      pasteInput.classList.remove('input-error');
      if (v2Handler) v2Handler(p, api.app);
      pasteInput.value = '';
      return;
    }
    if (!p) {
      pasteMsg.textContent = 'El enlace no es válido o está incompleto. Copia el enlace completo del otro dispositivo.';
      pasteInput.classList.add('input-error');
      pasteInput.focus();
      return;
    }
    pasteMsg.textContent = '';
    pasteInput.classList.remove('input-error');
    if (api.isAtLimit() && !findExisting(p)) {
      api.run({ label: 'Importando…', run: () => Promise.reject(createImportError('limit', 'Has alcanzado el máximo de listas. Borra alguna para añadir otra.')) });
      return;
    }
    api.run(jobFor(p, findExisting(p), api.getName() || undefined));
    pasteInput.value = '';
  }

  host.appendChild(
    h(
      'div',
      null,
      h('p', { class: 'import-lead', text: 'Pasa una lista a otro dispositivo (por ejemplo, del móvil a la tele) con un QR. El otro dispositivo tiene que poder abrir la dirección de Tinta TV.' }),
      h('h3', { class: 'label', text: '¿Qué lista quieres traspasar?' }),
      sourceBox,
      manualBox,
      passWarn,
      h('div', { class: 'import-gap' }),
      urlInfoText,
      urlWarn,
      urlToggle,
      urlEdit,
      msg,
      h('div', { class: 'import-actions' }, showBtn),
      qrArea,
      h('div', { class: 'import-gap' }),
      h(
        'div',
        { class: 'panel' },
        h('h3', { class: 'panel-title', text: 'Pegar enlace de traspaso' }),
        field(
          'Enlace recibido',
          pasteInput,
          'En iPhone, si instalaste Tinta TV en la pantalla de inicio, el QR abre Safari y no comparte datos con la app instalada: copia el enlace aquí.',
        ),
        pasteMsg,
        h('div', { class: 'import-actions' }, pasteBtn),
      ),
    ),
  );

  select(selected);
  refreshUrlInfo();

  return {
    focus: () => {
      const i = options.length > 0 ? 0 : -1;
      if (i >= 0) sourceBtns[0].focus();
    },
    destroy: () => {
      destroyed = true;
      currentLink = null;
      clear(qrHost);
    },
  };
}

registerImportSource({
  id: 'qr',
  label: 'Traspaso QR',
  icon: 'qr',
  mount: (host, api) => mountQrTab(host, api),
});
