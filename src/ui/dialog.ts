/**
 * Diálogos modales apilables: role=dialog, trampa de foco, Escape/Backspace (fuera de inputs) cierran,
 * restauran el foco al elemento que los abrió y confirm() devuelve una promesa.
 *
 * El manejador de teclado va en `window` con fase de captura y se registra al importar el módulo, para
 * adelantarse a la navegación global (nav.ts). Las teclas que gestiona (Escape, Backspace, Tab, flechas)
 * se consumen con stopImmediatePropagation. Con un diálogo abierto, nav.ts debe ignorar el resto
 * de teclas: consulta `hasOpenDialog()`.
 */
import { captureFocus, focusableIn, h, isEditable, restoreFocus } from './dom';
import type { FocusToken } from './dom';

export type DialogButtonKind = 'default' | 'primary' | 'danger';

export interface DialogButton {
  label: string;
  kind?: DialogButtonKind;
  /** Valor con el que se cierra el diálogo (llega a onClose). Por defecto, la etiqueta. */
  value?: string;
  /** Devuelve false para mantener el diálogo abierto. */
  onClick?: () => boolean | void;
  /** Foco inicial en este botón. Por defecto, el primario o el primero. */
  autofocus?: boolean;
}

export interface DialogOptions {
  title: string;
  body?: Node | string;
  buttons?: DialogButton[];
  /** Se llama una vez al cerrar. `result` es el valor del botón, o undefined si se descartó (Escape/atrás). */
  onClose?: (result: string | undefined) => void;
  /** false = no se cierra con Escape/atrás/fondo. Por defecto true. */
  dismissable?: boolean;
  /** Clase extra para la tarjeta. */
  className?: string;
  /** Elemento que recibe el foco al abrir (por defecto el botón primario). */
  initialFocus?: HTMLElement;
}

export interface DialogHandle {
  readonly el: HTMLElement;
  /** Contenedor del cuerpo, por si hay que rellenarlo después de abrir. */
  readonly body: HTMLElement;
  close(result?: string): void;
  readonly closed: boolean;
}

interface Entry {
  overlay: HTMLElement;
  card: HTMLElement;
  opts: DialogOptions;
  token: FocusToken;
  closed: boolean;
  lastFocus: HTMLElement | null;
}

const stack: Entry[] = [];
let idSeq = 0;

function appRoot(): HTMLElement | null {
  return document.getElementById('app');
}

function setBackgroundHidden(hidden: boolean): void {
  const app = appRoot();
  if (!app) return;
  if (hidden) app.setAttribute('aria-hidden', 'true');
  else app.removeAttribute('aria-hidden');
}

export function hasOpenDialog(): boolean {
  return stack.length > 0;
}

export function dialogCount(): number {
  return stack.length;
}

function closeEntry(en: Entry, result: string | undefined): void {
  if (en.closed) return;
  en.closed = true;
  const i = stack.indexOf(en);
  if (i >= 0) stack.splice(i, 1);
  if (en.overlay.parentNode) en.overlay.parentNode.removeChild(en.overlay);
  if (stack.length === 0) setBackgroundHidden(false);
  if (stack.length > 0) {
    const below = stack[stack.length - 1];
    if (!restoreFocus(en.token)) focusInto(below);
    else if (!below.card.contains(document.activeElement)) focusInto(below);
  } else {
    restoreFocus(en.token);
  }
  if (en.opts.onClose) en.opts.onClose(result);
}

function focusInto(en: Entry): void {
  if (en.lastFocus && en.card.contains(en.lastFocus) && focusableIn(en.card).indexOf(en.lastFocus) >= 0) {
    en.lastFocus.focus();
    return;
  }
  const f = focusableIn(en.card);
  if (f.length) f[0].focus();
  else en.card.focus();
}

/** Cierra el diálogo superior. Devuelve true si había uno (aunque no sea descartable): la tecla "atrás" queda consumida. */
export function closeTopDialog(): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  if (top.opts.dismissable !== false) closeEntry(top, undefined);
  return true;
}

export function closeAllDialogs(): void {
  while (stack.length) closeEntry(stack[stack.length - 1], undefined);
}

export function openDialog(options: DialogOptions): DialogHandle {
  const token = captureFocus();
  const id = 'dlg-' + ++idSeq;
  const buttons = options.buttons && options.buttons.length ? options.buttons : [{ label: 'Cerrar', kind: 'primary' as DialogButtonKind }];

  const bodyEl = h('div', { class: 'dialog-body', attrs: { id: id + '-body' } });
  if (typeof options.body === 'string') bodyEl.appendChild(h('p', { class: 'dialog-text', text: options.body }));
  else if (options.body) bodyEl.appendChild(options.body);

  let entry!: Entry;
  const btnEls: HTMLButtonElement[] = [];
  const actions = h('div', { class: 'dialog-actions' });
  for (let i = 0; i < buttons.length; i++) {
    const b = buttons[i];
    const kind = b.kind || 'default';
    const el = h('button', {
      class: 'btn' + (kind === 'primary' ? ' btn-primary' : kind === 'danger' ? ' btn-danger' : ''),
      text: b.label,
      attrs: { type: 'button' },
      on: {
        click: () => {
          if (b.onClick && b.onClick() === false) return;
          closeEntry(entry, b.value !== undefined ? b.value : b.label);
        },
      },
    });
    btnEls.push(el);
    actions.appendChild(el);
  }

  const card = h(
    'div',
    {
      class: 'dialog' + (options.className ? ' ' + options.className : ''),
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': id + '-title', 'aria-describedby': id + '-body', tabindex: -1 },
    },
    h('h2', { class: 'dialog-title', text: options.title, attrs: { id: id + '-title' } }),
    bodyEl,
    actions,
  );
  const overlay = h('div', { class: 'dialog-overlay' }, card);
  overlay.addEventListener('mousedown', (ev) => {
    if (ev.target === overlay && options.dismissable !== false) closeEntry(entry, undefined);
  });
  card.addEventListener('focusin', (ev) => {
    entry.lastFocus = ev.target as HTMLElement;
  });

  entry = { overlay, card, opts: options, token, closed: false, lastFocus: null };
  stack.push(entry);
  setBackgroundHidden(true);
  document.body.appendChild(overlay);

  let initial: HTMLElement | null = options.initialFocus || null;
  if (!initial) {
    for (let i = 0; i < buttons.length && !initial; i++) if (buttons[i].autofocus) initial = btnEls[i];
    for (let i = 0; i < buttons.length && !initial; i++) if (buttons[i].kind === 'primary') initial = btnEls[i];
    if (!initial) initial = btnEls[0];
  }
  initial.focus();

  return {
    el: card,
    body: bodyEl,
    close: (result?: string) => closeEntry(entry, result),
    get closed() {
      return entry.closed;
    },
  };
}

export interface ConfirmOptions {
  title: string;
  message?: string | Node;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Botón de confirmar en rojo y foco inicial en Cancelar. */
  danger?: boolean;
}

/** Diálogo de confirmación: resuelve true al confirmar, false al cancelar o descartar. */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    openDialog({
      title: opts.title,
      body: opts.message,
      buttons: [
        { label: opts.cancelLabel || 'Cancelar', value: 'cancel', autofocus: !!opts.danger },
        { label: opts.confirmLabel || 'Aceptar', value: 'ok', kind: opts.danger ? 'danger' : 'primary' },
      ],
      onClose: (r) => resolve(r === 'ok'),
    });
  });
}
export { confirmDialog as confirm };

/* ------------------------------ teclado ------------------------------ */

type Dir = 'up' | 'down' | 'left' | 'right';

function dirOf(e: KeyboardEvent): Dir | null {
  switch (e.key) {
    case 'ArrowUp':
    case 'Up':
      return 'up';
    case 'ArrowDown':
    case 'Down':
      return 'down';
    case 'ArrowLeft':
    case 'Left':
      return 'left';
    case 'ArrowRight':
    case 'Right':
      return 'right';
  }
  return null;
}

function isBack(e: KeyboardEvent): boolean {
  return e.key === 'Escape' || e.key === 'Esc' || e.key === 'Backspace' || e.key === 'GoBack' || e.keyCode === 27 || e.keyCode === 4;
}

function spatialNext(root: HTMLElement, cur: HTMLElement, dir: Dir): HTMLElement | null {
  const list = focusableIn(root);
  const cr = cur.getBoundingClientRect();
  const cx = cr.left + cr.width / 2;
  const cy = cr.top + cr.height / 2;
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (let i = 0; i < list.length; i++) {
    const el = list[i];
    if (el === cur) continue;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const dx = x - cx;
    const dy = y - cy;
    let main: number;
    let cross: number;
    if (dir === 'down') {
      main = dy;
      cross = Math.abs(dx);
    } else if (dir === 'up') {
      main = -dy;
      cross = Math.abs(dx);
    } else if (dir === 'right') {
      main = dx;
      cross = Math.abs(dy);
    } else {
      main = -dx;
      cross = Math.abs(dy);
    }
    if (main <= 1) continue;
    const score = main + cross * 2;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

function consume(e: KeyboardEvent): void {
  e.preventDefault();
  e.stopImmediatePropagation();
}

function onKeyDown(e: KeyboardEvent): void {
  const top = stack[stack.length - 1];
  if (!top) return;
  const target = e.target as HTMLElement;
  const editable = isEditable(target);

  if (isBack(e)) {
    if (e.key === 'Backspace' && editable) return;
    consume(e);
    if (top.opts.dismissable !== false) closeEntry(top, undefined);
    return;
  }

  if (e.key === 'Tab') {
    const f = focusableIn(top.card);
    if (f.length === 0) {
      consume(e);
      top.card.focus();
      return;
    }
    const first = f[0];
    const last = f[f.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (!active || !top.card.contains(active)) {
      consume(e);
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && active === first) {
      consume(e);
      last.focus();
    } else if (!e.shiftKey && active === last) {
      consume(e);
      first.focus();
    }
    return;
  }

  const dir = dirOf(e);
  if (!dir) return;
  if (editable) {
    const t = target as HTMLInputElement | HTMLTextAreaElement;
    if (dir === 'left' || dir === 'right') return; // caret
    if (target.tagName === 'TEXTAREA') {
      const atStart = t.selectionStart === 0 && t.selectionEnd === 0;
      const atEnd = t.selectionStart === t.value.length;
      if ((dir === 'up' && !atStart) || (dir === 'down' && !atEnd)) return;
    }
  } else if (target.tagName === 'SELECT' && (dir === 'up' || dir === 'down')) {
    return;
  }
  consume(e);
  const active = document.activeElement as HTMLElement | null;
  if (!active || !top.card.contains(active) || active === top.card) {
    focusInto(top);
    return;
  }
  const next = spatialNext(top.card, active, dir);
  if (next) next.focus();
}

if (typeof window !== 'undefined') window.addEventListener('keydown', onKeyDown, true);
