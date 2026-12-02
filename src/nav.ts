/**
 * Navegación con mando / teclado (D-pad) para TV y escritorio.
 *
 * - Parte pura (probada en vitest, sin DOM): `mapKey`, `pickNeighbor`, `rankNeighbors`, `caretAllowsNav`.
 * - Parte DOM: `startNav` instala UN listener de teclado en `window` (captura). Se registra después del de
 *   dialog.ts (que se registra al importarlo), así que con un diálogo abierto dialog.ts ya ha consumido
 *   Escape/Backspace/Tab/flechas y aquí solo se ignora el resto (`hasOpenDialog()`).
 * - Atrás: diálogo -> pila `pushBack` (un solo uso, el último primero) -> `onBack`. `handleSystemBack()` hace lo
 *   mismo para popstate / botón atrás de Capacitor; devuelve false si no había nada que cerrar (raíz).
 * - El foco nunca se pierde: si el elemento activo es body/nulo/desconectado/oculto, la primera tecla
 *   restaura el último foco válido (o el fallback), y un MutationObserver barato lo recupera si el elemento
 *   enfocado se elimina (solo tras haber usado el teclado).
 * - Sin dependencias nuevas; ES2015 sin APIs modernas.
 */
import { hasOpenDialog, closeTopDialog } from './ui/dialog';
import { isEditable } from './ui/dom';
import { getVirtualList } from './ui/virtualList';
import type { VirtualList } from './ui/virtualList';

export type Dir = 'up' | 'down' | 'left' | 'right';
export type MediaAction = 'playpause' | 'chup' | 'chdown' | 'play' | 'stop' | 'rewind' | 'ffwd';
export type NavAction = Dir | 'enter' | 'back' | MediaAction;

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface KeyLike {
  key?: string;
  keyCode?: number;
  which?: number;
}

/* ============================ parte pura ============================ */

const BY_KEY: { [k: string]: NavAction } = {
  ArrowUp: 'up',
  Up: 'up',
  ArrowDown: 'down',
  Down: 'down',
  ArrowLeft: 'left',
  Left: 'left',
  ArrowRight: 'right',
  Right: 'right',
  Enter: 'enter',
  Escape: 'back',
  Esc: 'back',
  Backspace: 'back',
  GoBack: 'back',
  BrowserBack: 'back',
  MediaPlayPause: 'playpause',
  MediaPause: 'playpause',
  MediaPlay: 'play',
  MediaStop: 'stop',
  MediaRewind: 'rewind',
  MediaTrackPrevious: 'rewind',
  MediaFastForward: 'ffwd',
  MediaTrackNext: 'ffwd',
  ChannelUp: 'chup',
  ChannelDown: 'chdown',
};

const BY_KEYCODE: { [k: number]: NavAction } = {
  37: 'left',
  38: 'up',
  39: 'right',
  40: 'down',
  19: 'up', // Android DPAD_UP...
  20: 'down',
  21: 'left',
  22: 'right',
  13: 'enter',
  23: 'enter', // DPAD_CENTER
  66: 'enter', // KEYCODE_ENTER
  27: 'back',
  8: 'back',
  4: 'back', // KEYCODE_BACK de Android si llega al WebView
  166: 'chup',
  167: 'chdown',
  179: 'playpause',
  85: 'playpause',
  127: 'playpause',
  126: 'play',
  178: 'stop',
  86: 'stop',
  412: 'rewind',
  89: 'rewind',
  417: 'ffwd',
  90: 'ffwd',
};

function own(o: object, k: string | number): boolean {
  return Object.prototype.hasOwnProperty.call(o, k);
}

/**
 * Traduce un evento de teclado. Primero `key`; el `keyCode` solo se usa si `key` falta, está vacía,
 * es 'Unidentified' o es un nombre no reconocido (los mandos de TV lo hacen). Una tecla imprimible
 * (un carácter) nunca se interpreta por keyCode: 'y' (89) no es "rebobinar".
 */
export function mapKey(e: KeyLike): NavAction | null {
  const key = e.key;
  if (typeof key === 'string' && key.length > 0 && own(BY_KEY, key)) return BY_KEY[key];
  if (typeof key === 'string' && key.length === 1) return null;
  const code = e.keyCode || e.which || 0;
  return code && own(BY_KEYCODE, code) ? BY_KEYCODE[code] : null;
}

export function isMediaAction(a: NavAction | null): a is MediaAction {
  return a === 'playpause' || a === 'chup' || a === 'chdown' || a === 'play' || a === 'stop' || a === 'rewind' || a === 'ffwd';
}

export function isDirAction(a: NavAction | null): a is Dir {
  return a === 'up' || a === 'down' || a === 'left' || a === 'right';
}

const OVERLAP_MIN = 2;
const NOT_OVERLAPPING = 100000;

/** Puntuación (menor = mejor) de `c` como vecino de `cur` en `dir`; null si no está en esa dirección. */
function scoreOf(cur: Rect, c: Rect, dir: Dir): number | null {
  const horiz = dir === 'left' || dir === 'right';
  const curCenterMain = horiz ? (cur.left + cur.right) / 2 : (cur.top + cur.bottom) / 2;
  const cCenterMain = horiz ? (c.left + c.right) / 2 : (c.top + c.bottom) / 2;
  const curCenterPerp = horiz ? (cur.top + cur.bottom) / 2 : (cur.left + cur.right) / 2;
  const cCenterPerp = horiz ? (c.top + c.bottom) / 2 : (c.left + c.right) / 2;
  let gap: number;
  if (dir === 'right') {
    if (!(cCenterMain > curCenterMain + 0.5 && c.right > cur.right + 0.5)) return null;
    gap = c.left - cur.right;
  } else if (dir === 'left') {
    if (!(cCenterMain < curCenterMain - 0.5 && c.left < cur.left - 0.5)) return null;
    gap = cur.left - c.right;
  } else if (dir === 'down') {
    if (!(cCenterMain > curCenterMain + 0.5 && c.bottom > cur.bottom + 0.5)) return null;
    gap = c.top - cur.bottom;
  } else {
    if (!(cCenterMain < curCenterMain - 0.5 && c.top < cur.top - 0.5)) return null;
    gap = cur.top - c.bottom;
  }
  const main = gap > 0 ? gap : 0;
  const ps = horiz ? 'top' : 'left';
  const pe = horiz ? 'bottom' : 'right';
  const overlap = Math.min(cur[pe], c[pe]) - Math.max(cur[ps], c[ps]);
  const offset = Math.abs(cCenterPerp - curCenterPerp);
  if (overlap > OVERLAP_MIN) return main + offset * 0.5;
  const perpGap = -overlap > 0 ? -overlap : 0;
  return NOT_OVERLAPPING + main + perpGap * 2 + offset * 0.5;
}

/**
 * Candidatos en la dirección dada, del mejor al peor: eje principal (distancia entre bordes) + solape en el
 * eje perpendicular (los que solapan van siempre antes) + penalización por desalineación de centros.
 */
export function rankNeighbors<T extends { rect: Rect }>(current: Rect, candidates: T[], dir: Dir): T[] {
  const scored: Array<{ c: T; s: number; i: number }> = [];
  for (let i = 0; i < candidates.length; i++) {
    const s = scoreOf(current, candidates[i].rect, dir);
    if (s !== null) scored.push({ c: candidates[i], s, i });
  }
  scored.sort((a, b) => a.s - b.s || a.i - b.i);
  const out: T[] = [];
  for (let i = 0; i < scored.length; i++) out.push(scored[i].c);
  return out;
}

/** Vecino más cercano por geometría, o null si no hay nada en esa dirección. */
export function pickNeighbor<T extends { rect: Rect }>(current: Rect, candidates: T[], dir: Dir): T | null {
  let best: T | null = null;
  let bestScore = Infinity;
  for (let i = 0; i < candidates.length; i++) {
    const s = scoreOf(current, candidates[i].rect, dir);
    if (s !== null && s < bestScore) {
      bestScore = s;
      best = candidates[i];
    }
  }
  return best;
}

/**
 * ¿Debe la flecha salir del campo de texto (navegar) en lugar de mover el cursor?
 * Campo vacío o tipo sin cursor: siempre. Con selección: no (la flecha la colapsa). Input: izquierda solo con
 * el cursor al principio, derecha al final, arriba/abajo siempre. Textarea: arriba solo en la primera línea,
 * abajo solo en la última.
 */
export function caretAllowsNav(
  kind: 'input' | 'textarea',
  dir: Dir,
  value: string,
  start: number | null,
  end: number | null,
): boolean {
  if (start === null || end === null || value.length === 0) return true;
  if (start !== end) return false;
  if (dir === 'left') return start === 0;
  if (dir === 'right') return end === value.length;
  if (kind === 'input') return true;
  if (dir === 'up') return value.slice(0, start).indexOf('\n') < 0;
  return value.indexOf('\n', end) < 0;
}

/* ====================== pila de "atrás" (sin DOM) ====================== */

const backStack: Array<() => void> = [];

/**
 * Registra un manejador de "atrás" (p. ej. cerrar un submenú). Se invoca UNA vez, el último registrado primero,
 * y se retira solo. Devuelve una función para retirarlo antes (si el submenú se cerró por otra vía).
 */
export function pushBack(handler: () => void): () => void {
  backStack.push(handler);
  return () => {
    const i = backStack.lastIndexOf(handler);
    if (i >= 0) backStack.splice(i, 1);
  };
}

export function backStackSize(): number {
  return backStack.length;
}

export interface NavOptions {
  /** Contenedor de la interfaz (normalmente #app). Los candidatos de foco salen de aquí (y de .toast-host). */
  root: HTMLElement;
  /** "Atrás" cuando no hay diálogo ni handlers. Devuelve false si no hay nada a donde volver (raíz). */
  onBack?: () => boolean | void;
  /** Teclas multimedia/canal. Devuelve false para dejar pasar la tecla. */
  onMedia?: (action: MediaAction, ev: KeyboardEvent) => boolean | void;
  isPlayerOpen?: () => boolean;
  /** Con el reproductor abierto, se llama antes de procesar cada tecla; true = consumida. */
  onPlayerKey?: (action: NavAction, ev: KeyboardEvent) => boolean | void;
  /** Elemento al que enviar el foco si no hay uno anterior válido. */
  fallback?: () => HTMLElement | null;
  /** Atributo con el nombre de zona (memoria de último foco por zona). Por defecto data-focus-zone. */
  zoneAttr?: string;
  /** Si el reproductor está abierto, los candidatos se limitan a este elemento. Por defecto [data-nav-scope="player"], .player. */
  playerSelector?: string;
}

export interface NavHandle {
  stop(): void;
  focusFirst(): boolean;
  /** Restaura el foco si está perdido. Devuelve true si hubo que restaurar y se consiguió. */
  ensureFocus(): boolean;
  handleSystemBack(): boolean;
}

/** Atrás del sistema (popstate, backbutton de Capacitor): diálogo -> pila -> onBack. true = se consumió. */
export function handleSystemBack(): boolean {
  if (closeTopDialog()) return true;
  if (backStack.length > 0) {
    const fn = backStack.pop() as () => void;
    try {
      fn();
    } catch (e) {
      if (typeof console !== 'undefined') console.error(e);
    }
    return true;
  }
  if (cfg && cfg.onBack) {
    let r: boolean | void;
    try {
      r = cfg.onBack();
    } catch (e) {
      if (typeof console !== 'undefined') console.error(e);
      return true;
    }
    return r !== false;
  }
  return false;
}

/* ============================== parte DOM ============================== */

interface Cand {
  el: HTMLElement;
  rect: Rect;
}

let cfg: NavOptions | null = null;
let teardown: (() => void) | null = null;

const SEL =
  'a[href],button,input:not([type="hidden"]),select,textarea,[tabindex]:not([tabindex="-1"]),[contenteditable="true"],[data-vl-item]';
const HIDDEN_SEL = '[hidden],[aria-hidden="true"],[inert],[data-nav-skip]';
const ROLE_CLICK = /^(button|tab|menuitem|option|link|checkbox|switch|radio)$/;
const NATIVE = /^(A|BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY)$/;

function raf(fn: () => void): void {
  if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(fn);
  else window.setTimeout(fn, 16);
}

function connected(el: Element): boolean {
  return document.documentElement.contains(el);
}

function visible(el: Element): boolean {
  return el.getClientRects().length > 0 && !el.closest(HIDDEN_SEL);
}

/** null = sin comprobar. Chrome < 61 no lee las opciones de scrollIntoView y trata el objeto como `true` (alinea arriba). */
let scrollOptionsSupported: boolean | null = null;

function detectScrollOptions(): boolean {
  let read = false;
  try {
    const probe: { inline: string; block?: string } = { inline: 'nearest' };
    Object.defineProperty(probe, 'block', {
      enumerable: true,
      get: () => {
        read = true;
        return 'nearest';
      },
    });
    // Sobre un elemento suelto (sin documento): no desplaza nada, pero convierte las opciones igualmente.
    document.createElement('div').scrollIntoView(probe as ScrollIntoViewOptions);
  } catch (_e) {
    read = false;
  }
  return read;
}

function safeScroll(el: Element | null): void {
  if (!el) return;
  if (scrollOptionsSupported === null) scrollOptionsSupported = detectScrollOptions();
  try {
    if (scrollOptionsSupported) {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' } as ScrollIntoViewOptions);
      return;
    }
    // WebView antiguo: scrollIntoViewIfNeeded(false) = borde más cercano; si no existe, alinear abajo.
    const legacy = (el as { scrollIntoViewIfNeeded?: (center?: boolean) => void }).scrollIntoViewIfNeeded;
    if (typeof legacy === 'function') legacy.call(el, false);
    else el.scrollIntoView(false);
  } catch (_e) {
    /* WebView sin scrollIntoView */
  }
}

function tryFocus(el: HTMLElement): boolean {
  try {
    el.focus({ preventScroll: true } as FocusOptions);
  } catch (_e) {
    try {
      el.focus();
    } catch (_e2) {
      return false;
    }
  }
  return document.activeElement === el;
}

/** Rect visible de un elemento; una fila de lista virtual se recorta con su contenedor. null si no se ve. */
function rectOf(el: HTMLElement): Rect | null {
  const b = el.getBoundingClientRect();
  if (b.width <= 0 && b.height <= 0) return null;
  let r: Rect = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  if (el.hasAttribute('data-vl-item')) {
    const vl = getVirtualList(el);
    if (vl) {
      const c = vl.container.getBoundingClientRect();
      r = {
        left: Math.max(r.left, c.left),
        top: Math.max(r.top, c.top),
        right: Math.min(r.right, c.right),
        bottom: Math.min(r.bottom, c.bottom),
      };
      if (r.right <= r.left || r.bottom <= r.top) return null;
    }
  }
  return r;
}

function collect(scopes: Element[], exclude: Element | null): Cand[] {
  const out: Cand[] = [];
  const seen: Element[] = [];
  for (let s = 0; s < scopes.length; s++) {
    const list = scopes[s].querySelectorAll<HTMLElement>(SEL);
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      if (el === exclude || seen.indexOf(el) >= 0) continue;
      if ((el as HTMLInputElement).disabled) continue;
      if (!visible(el)) continue;
      const rect = rectOf(el);
      if (!rect) continue;
      seen.push(el);
      out.push({ el, rect });
    }
  }
  return out;
}

function toastHost(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.toast-host');
}

/* ---- estado del DOM (se reinicia en cada startNav) ---- */

let lastEl: HTMLElement | null = null;
let lastRect: Rect | null = null;
let lastKey: string | null = null;
let lastVl: VirtualList<unknown> | null = null;
let lastVlIdx = -1;
let vlMemory: { get(k: VirtualList<unknown>): number | undefined; set(k: VirtualList<unknown>, v: number): void } | null = null;
let zones: { [name: string]: HTMLElement } = {};
let keyboardUsed = false;

function zoneName(el: Element | null): string | null {
  if (!el || !cfg) return null;
  const attr = cfg.zoneAttr || 'data-focus-zone';
  const z = el.closest('[' + attr + ']');
  return z ? z.getAttribute(attr) : null;
}

function scopes(): Element[] {
  const c = cfg as NavOptions;
  const out: Element[] = [];
  let main: Element = c.root;
  if (c.isPlayerOpen && c.isPlayerOpen()) {
    const p = c.root.querySelector(c.playerSelector || '[data-nav-scope="player"],.player');
    if (p) main = p;
  }
  out.push(main);
  const t = toastHost();
  if (t) out.push(t);
  return out;
}

function inApp(el: Element): boolean {
  const c = cfg as NavOptions;
  if (c.root.contains(el)) return true;
  const t = toastHost();
  return !!t && t.contains(el);
}

function isLost(ae: Element | null): boolean {
  if (!ae || ae === document.body || ae === document.documentElement) return true;
  if (!connected(ae) || !visible(ae)) return true;
  if (!inApp(ae)) return !ae.closest('.dialog-overlay');
  return false;
}

function onFocusIn(ev: FocusEvent): void {
  const t = ev.target as HTMLElement | null;
  if (!cfg || !t || t.nodeType !== 1 || t === document.body || !inApp(t)) return;
  if (t.classList.contains('vl-list')) return;
  lastEl = t;
  lastKey = t.getAttribute('data-focus-key');
  try {
    const b = t.getBoundingClientRect();
    lastRect = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  } catch (_e) {
    lastRect = null;
  }
  const vl = getVirtualList(t);
  const idx = vl ? vl.indexOfNode(t) : -1;
  if (vl && idx >= 0 && vlMemory) {
    vlMemory.set(vl, idx);
    lastVl = vl;
    lastVlIdx = idx;
  } else {
    lastVl = null;
    lastVlIdx = -1;
  }
  const z = zoneName(t);
  if (z) zones[z] = t;
}

/** Da foco a un candidato. Al entrar en una lista virtual desde fuera usa el índice recordado o el más cercano. */
function focusEl(el: HTMLElement, from: HTMLElement | null): boolean {
  const vl = getVirtualList(el);
  const idx = vl ? vl.indexOfNode(el) : -1;
  if (vl && idx >= 0) {
    const inside = from ? vl.indexOfNode(from) >= 0 : false;
    if (!inside) {
      const mem = vlMemory ? vlMemory.get(vl) : undefined;
      const n = vl.getItems().length;
      const target = mem !== undefined && mem >= 0 && mem < n ? mem : idx;
      if (vl.focusIndex(target)) return true;
    }
  }
  return tryFocus(el);
}

function nonEditableFirst(cands: Cand[]): Cand[] {
  const a: Cand[] = [];
  const b: Cand[] = [];
  for (let i = 0; i < cands.length; i++) (isEditable(cands[i].el) ? b : a).push(cands[i]);
  return a.concat(b);
}

/** Da foco al primer elemento navegable de `root` ([data-autofocus] primero, luego orden de documento). */
export function focusFirst(root: HTMLElement): boolean {
  const pref = root.querySelectorAll<HTMLElement>('[data-autofocus]');
  for (let i = 0; i < pref.length; i++) {
    if (visible(pref[i]) && focusEl(pref[i], null)) {
      safeScroll(document.activeElement);
      return true;
    }
  }
  const cands = nonEditableFirst(collect([root], null));
  for (let i = 0; i < cands.length; i++) {
    if (focusEl(cands[i].el, null)) {
      safeScroll(document.activeElement);
      return true;
    }
  }
  return false;
}

function nearestTo(rect: Rect, cands: Cand[]): Cand[] {
  const cx = (rect.left + rect.right) / 2;
  const cy = (rect.top + rect.bottom) / 2;
  const arr = cands.map((c, i) => ({
    c,
    i,
    d: Math.abs((c.rect.left + c.rect.right) / 2 - cx) + Math.abs((c.rect.top + c.rect.bottom) / 2 - cy),
  }));
  arr.sort((a, b) => a.d - b.d || a.i - b.i);
  return arr.map((x) => x.c);
}

/** Devuelve el foco a algo válido. true si lo consigue. */
function restoreLost(): boolean {
  const c = cfg as NavOptions;
  if (lastVl && lastVlIdx >= 0 && connected(lastVl.container) && visible(lastVl.container)) {
    const n = lastVl.getItems().length;
    if (n > 0 && lastVl.focusIndex(Math.min(lastVlIdx, n - 1))) return done();
  } else if (lastEl && connected(lastEl) && visible(lastEl) && c.root.contains(lastEl) && tryFocus(lastEl)) {
    return done();
  }
  if (lastKey) {
    const keyed = c.root.querySelectorAll<HTMLElement>('[data-focus-key]');
    for (let i = 0; i < keyed.length; i++) {
      if (keyed[i].getAttribute('data-focus-key') === lastKey && visible(keyed[i]) && tryFocus(keyed[i])) return done();
    }
  }
  if (c.fallback) {
    const f = c.fallback();
    if (f && connected(f) && visible(f) && focusEl(f, null)) return done();
  }
  const cands = nonEditableFirst(collect(scopes(), null));
  if (lastRect) {
    const near = nearestTo(lastRect, cands);
    for (let i = 0; i < near.length && i < 8; i++) if (focusEl(near[i].el, null)) return done();
  }
  for (let i = 0; i < cands.length; i++) if (focusEl(cands[i].el, null)) return done();
  return false;
}

function done(): boolean {
  safeScroll(document.activeElement);
  return true;
}

function zoneTarget(top: Cand, cur: HTMLElement, ranked: Cand[]): Cand | null {
  const zt = zoneName(top.el);
  if (zt === null || zt === zoneName(cur)) return null;
  const mem = zones[zt];
  if (!mem || !connected(mem)) return null;
  for (let i = 0; i < ranked.length; i++) if (ranked[i].el === mem) return ranked[i];
  return null;
}

function geometryMove(cur: HTMLElement, dir: Dir): boolean {
  const curRect = rectOf(cur);
  if (!curRect) return false;
  const ranked = rankNeighbors(curRect, collect(scopes(), cur), dir);
  if (ranked.length === 0) return false;
  const order: Cand[] = [];
  const zt = zoneTarget(ranked[0], cur, ranked);
  if (zt) order.push(zt);
  for (let i = 0; i < ranked.length && order.length < 6; i++) if (ranked[i] !== zt) order.push(ranked[i]);
  for (let i = 0; i < order.length; i++) {
    if (focusEl(order[i].el, cur) && document.activeElement !== cur && !isLost(document.activeElement)) {
      safeScroll(document.activeElement);
      return true;
    }
  }
  return false;
}

type TextKind = 'input' | 'textarea' | 'select' | 'range' | 'ce' | 'other';

function kindOf(el: HTMLElement): TextKind {
  const tag = el.tagName;
  if (tag === 'TEXTAREA') return 'textarea';
  if (tag === 'SELECT') return 'select';
  if (tag === 'INPUT') {
    const t = ((el as HTMLInputElement).type || 'text').toLowerCase();
    if (t === 'range') return 'range';
    return isEditable(el) ? 'input' : 'other';
  }
  return el.isContentEditable === true ? 'ce' : 'other';
}

function stepSelect(sel: HTMLSelectElement, delta: number): void {
  const n = sel.options.length;
  let i = sel.selectedIndex + delta;
  while (i >= 0 && i < n && sel.options[i].disabled) i += delta;
  if (i < 0 || i >= n || i === sel.selectedIndex) return;
  sel.selectedIndex = i;
  sel.dispatchEvent(new Event('input', { bubbles: true }));
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Movimiento direccional. Devuelve true si la tecla se consumió. */
function move(dir: Dir, ev: KeyboardEvent): boolean {
  const ae = document.activeElement as HTMLElement | null;
  if (isLost(ae)) {
    restoreLost();
    return true;
  }
  const el = ae as HTMLElement;
  const kind = kindOf(el);
  if (kind === 'input' || kind === 'textarea') {
    if (ev.shiftKey) return false;
    const f = el as HTMLInputElement;
    let s: number | null = null;
    let e: number | null = null;
    try {
      s = f.selectionStart;
      e = f.selectionEnd;
    } catch (_x) {
      s = null;
      e = null;
    }
    if (!caretAllowsNav(kind, dir, f.value || '', s, e)) return false;
  } else if (kind === 'ce') {
    if (dir === 'left' || dir === 'right') return false;
  } else if (kind === 'range') {
    if (dir === 'left' || dir === 'right') return false;
  } else if (kind === 'select') {
    if (dir === 'left' || dir === 'right') {
      stepSelect(el as HTMLSelectElement, dir === 'left' ? -1 : 1);
      return true;
    }
  }

  const vl = getVirtualList(el);
  if (vl && (vl.indexOfNode(el) >= 0 || el === vl.container)) {
    if (vl.moveFocus(dir)) {
      safeScroll(document.activeElement);
      return true;
    }
    if (el === vl.container && document.activeElement !== el) return true;
  }
  if (geometryMove(el, dir)) return true;
  // Sin vecino: izquierda/derecha no deben mover la página; arriba/abajo dejan el scroll nativo.
  return dir === 'left' || dir === 'right';
}

let moveLocked = false;

function onKeyDown(ev: KeyboardEvent): void {
  const c = cfg;
  if (!c || ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  const action = mapKey(ev);
  if (!action) return;
  if (hasOpenDialog()) return;
  if (isDirAction(action) || action === 'enter') keyboardUsed = true;

  const playerOpen = !!(c.isPlayerOpen && c.isPlayerOpen());
  if (playerOpen && c.onPlayerKey && c.onPlayerKey(action, ev) === true) {
    ev.preventDefault();
    return;
  }

  if (isMediaAction(action)) {
    if (c.onMedia && c.onMedia(action, ev) !== false) ev.preventDefault();
    return;
  }

  const ae = document.activeElement as HTMLElement | null;

  if (action === 'back') {
    if (ev.repeat) {
      ev.preventDefault();
      return;
    }
    const editable = !!ae && isEditable(ae);
    if (ev.key === 'Backspace' || (!ev.key && ev.keyCode === 8)) {
      if (editable) return; // Backspace borra
    }
    ev.preventDefault();
    const handled = handleSystemBack();
    if (editable && !handled && ae) leaveField(ae);
    afterBack();
    return;
  }

  if (action === 'enter') {
    if (isLost(ae)) {
      ev.preventDefault();
      restoreLost();
      return;
    }
    const el = ae as HTMLElement;
    if (ev.repeat) {
      if (el.tagName === 'A' || el.tagName === 'BUTTON') ev.preventDefault();
      return;
    }
    if (!NATIVE.test(el.tagName) && !isEditable(el) && !getVirtualList(el)) {
      const role = el.getAttribute('role');
      if ((role && ROLE_CLICK.test(role)) || el.hasAttribute('data-nav-click')) {
        ev.preventDefault();
        el.click();
      }
    }
    return;
  }

  // dirección
  if (ev.repeat) {
    if (moveLocked) {
      ev.preventDefault();
      return;
    }
    moveLocked = true;
    raf(() => {
      moveLocked = false;
    });
  }
  if (move(action, ev)) ev.preventDefault();
}

/** Escape en un campo de texto sin nada que cerrar: saca el foco del campo hacia un vecino. */
function leaveField(ae: HTMLElement): void {
  const order: Dir[] = ['up', 'left', 'down', 'right'];
  for (let i = 0; i < order.length; i++) if (geometryMove(ae, order[i])) return;
}

/** Tras "atrás" la pantalla puede haber cambiado: si el foco quedó huérfano, lo recupera. */
function afterBack(): void {
  window.setTimeout(() => {
    if (cfg && !hasOpenDialog() && isLost(document.activeElement)) restoreLost();
  }, 0);
}

/**
 * Instala la navegación. Solo una a la vez (una segunda llamada sustituye a la primera).
 * Activa también en escritorio/móvil con teclado: solo escucha `keydown`, no toca táctil ni ratón.
 */
export function startNav(options: NavOptions): NavHandle {
  if (teardown) teardown();
  cfg = options;
  lastEl = null;
  lastRect = null;
  lastKey = null;
  lastVl = null;
  lastVlIdx = -1;
  zones = {};
  keyboardUsed = false;
  moveLocked = false;
  vlMemory = typeof WeakMap === 'function' ? new WeakMap<VirtualList<unknown>, number>() : null;
  if (!vlMemory) {
    const arrK: VirtualList<unknown>[] = [];
    const arrV: number[] = [];
    vlMemory = {
      get: (k) => {
        const i = arrK.indexOf(k);
        return i >= 0 ? arrV[i] : undefined;
      },
      set: (k, v) => {
        const i = arrK.indexOf(k);
        if (i >= 0) arrV[i] = v;
        else {
          arrK.push(k);
          arrV.push(v);
        }
      },
    };
  }

  window.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('focusin', onFocusIn, true);

  let mo: MutationObserver | null = null;
  let pending = false;
  if (typeof MutationObserver === 'function') {
    mo = new MutationObserver(() => {
      if (!keyboardUsed || pending) return;
      pending = true;
      raf(() => {
        pending = false;
        if (!cfg || hasOpenDialog()) return;
        if (isLost(document.activeElement)) restoreLost();
      });
    });
    mo.observe(options.root, { childList: true, subtree: true });
  }

  const handle: NavHandle = {
    stop: () => {
      if (teardown) teardown();
    },
    focusFirst: () => focusFirst(options.root),
    ensureFocus: () => (cfg && isLost(document.activeElement) ? restoreLost() : false),
    handleSystemBack,
  };

  teardown = () => {
    window.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('focusin', onFocusIn, true);
    if (mo) mo.disconnect();
    cfg = null;
    teardown = null;
    lastEl = null;
    lastVl = null;
  };
  return handle;
}
