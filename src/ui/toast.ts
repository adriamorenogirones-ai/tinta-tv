/**
 * Toasts inferiores. aria-live, no roban el foco. El botón de acción (p. ej. Deshacer) es un
 * <button> real: alcanzable con las flechas en TV, con la tecla Menú o con focusToastAction().
 * Si un toast con el foco desaparece, el foco vuelve al elemento anterior.
 */
import { captureFocus, captureFocusOf, h, restoreFocus } from './dom';
import type { FocusToken } from './dom';
import { redactUrlsInText } from '../security';

export type ToastKind = 'info' | 'success' | 'error' | 'warn';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  kind?: ToastKind;
  /** ms; 0 = no se oculta solo. Por defecto 3500 (6000 con acción, 5000 si es error). */
  duration?: number;
  action?: ToastAction;
}

export interface ToastHandle {
  readonly el: HTMLElement;
  dismiss(): void;
}

interface ToastItem {
  el: HTMLElement;
  button: HTMLButtonElement | null;
  timer: number;
  gone: boolean;
  prev: FocusToken | null;
}

const MAX_TOASTS = 3;
const items: ToastItem[] = [];
let host: HTMLElement | null = null;
let keyBound = false;

function getHost(): HTMLElement {
  if (host && document.body.contains(host)) return host;
  host = h('div', {
    class: 'toast-host',
    attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'false' },
  });
  document.body.appendChild(host);
  return host;
}

function animated(): boolean {
  const root = document.documentElement;
  if (root.classList.contains('mode-tv')) return false;
  try {
    return !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (_e) {
    return true;
  }
}

function dismissItem(it: ToastItem): void {
  if (it.gone) return;
  it.gone = true;
  window.clearTimeout(it.timer);
  const i = items.indexOf(it);
  if (i >= 0) items.splice(i, 1);
  const hadFocus = it.el.contains(document.activeElement);
  const finish = (): void => {
    if (it.el.parentNode) it.el.parentNode.removeChild(it.el);
  };
  if (hadFocus) {
    // Mueve el foco antes de retirar el nodo para que no caiga en <body>.
    const target = it.prev;
    finish();
    restoreFocus(target);
    return;
  }
  if (animated()) {
    it.el.classList.add('toast-out');
    window.setTimeout(finish, 160);
  } else {
    finish();
  }
}

function arm(it: ToastItem, ms: number): void {
  window.clearTimeout(it.timer);
  if (ms > 0) it.timer = window.setTimeout(() => dismissItem(it), ms);
}

function onKey(e: KeyboardEvent): void {
  const menu = e.key === 'ContextMenu' || e.key === 'Menu' || (e.keyCode === 82 && e.key !== 'r' && e.key !== 'R');
  if (!menu) return;
  if (document.querySelector('.dialog-overlay')) return;
  if (focusToastAction()) e.preventDefault();
}

/** Muestra un toast. Devuelve un manejador para cerrarlo antes de tiempo. */
export function toast(message: string, options?: ToastOptions): ToastHandle {
  const opts = options || {};
  const kind: ToastKind = opts.kind || 'info';
  const action = opts.action;
  const duration =
    opts.duration !== undefined ? opts.duration : action ? 6000 : kind === 'error' ? 5000 : 3500;

  const msg = h('span', { class: 'toast-msg', text: redactUrlsInText(message) });
  const el = h('div', { class: 'toast toast-' + kind, attrs: { role: kind === 'error' ? 'alert' : null } }, msg);
  const it: ToastItem = { el, button: null, timer: 0, gone: false, prev: null };

  if (action) {
    let used = false;
    const btn = h('button', {
      class: 'toast-action',
      text: action.label,
      attrs: { type: 'button' },
      on: {
        click: () => {
          if (used) return;
          used = true;
          try {
            action.onClick();
          } finally {
            dismissItem(it);
          }
        },
      },
    });
    it.button = btn;
    el.appendChild(btn);
  }

  // Pausa el temporizador mientras el toast tiene el foco y recuerda de dónde vino.
  el.addEventListener('focusin', (ev: FocusEvent) => {
    const from = ev.relatedTarget as Node | null;
    if (!it.prev && (!from || !el.contains(from))) it.prev = captureFocusOf(from as Element | null);
    window.clearTimeout(it.timer);
  });
  el.addEventListener('focusout', (ev: FocusEvent) => {
    if (ev.relatedTarget && el.contains(ev.relatedTarget as Node)) return;
    it.prev = null;
    arm(it, 2500);
  });
  el.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' || ev.key === 'Backspace' || ev.keyCode === 4) {
      ev.preventDefault();
      dismissItem(it);
    }
  });

  const hostEl = getHost();
  hostEl.appendChild(el);
  items.push(it);
  while (items.length > MAX_TOASTS) dismissItem(items[0]);
  arm(it, duration);

  if (!keyBound) {
    keyBound = true;
    document.addEventListener('keydown', onKey);
  }
  return { el, dismiss: () => dismissItem(it) };
}

/** True si hay un toast con botón de acción visible. */
export function hasToastAction(): boolean {
  for (let i = 0; i < items.length; i++) if (items[i].button) return true;
  return false;
}

/** Da el foco al botón de acción del toast más reciente que lo tenga. Devuelve si lo logró. */
export function focusToastAction(): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.button && !it.gone) {
      if (!it.el.contains(document.activeElement)) it.prev = captureFocus();
      it.button.focus();
      return document.activeElement === it.button;
    }
  }
  return false;
}

/** Cierra todos los toasts (p. ej. al borrar todos los datos). */
export function dismissAllToasts(): void {
  const copy = items.slice();
  for (let i = 0; i < copy.length; i++) dismissItem(copy[i]);
}
