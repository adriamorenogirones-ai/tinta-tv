/**
 * Lista / rejilla virtualizada de altura fija con reciclaje de nodos.
 *
 * - El contenedor (overflow-y: auto) contiene un "sizer" con la altura total y `slots` absolutos.
 *   Cada slot guarda el elemento creado por el renderer; solo existen los de la ventana visible
 *   (+ overscan), así que el número de nodos es constante sea cual sea el tamaño de la lista.
 * - El foco sobrevive al reciclaje: el slot con el foco se conserva (anclado a su índice) aunque salga de
 *   la ventana, y se libera cuando el foco se va a otro sitio.
 * - T7 (nav): para moverse con el mando use `getVirtualList(document.activeElement)?.moveFocus(dir)`;
 *   devuelve false en el borde (entonces nav aplica su geometría hacia otros paneles).
 */
import { registerFocusCapturer } from './dom';

export type Dir = 'up' | 'down' | 'left' | 'right';
export type ScrollAlign = 'nearest' | 'start' | 'center';

/** Paso vertical (alto de la fila + 8px de aire para el anillo de foco) en TV: fila visible de 72px. */
export const TV_ROW_PITCH = 80;
/** Paso vertical en móvil: fila visible de 60px (táctil >= 44px). */
export const MOBILE_ROW_PITCH = 68;

export interface VirtualRenderer<T> {
  /** Crea un elemento de fila vacío (se reutilizará para muchos ítems). */
  create(): HTMLElement;
  /** Rellena el elemento con el ítem (se llama en cada reciclaje). */
  update(el: HTMLElement, item: T, index: number): void;
}

export interface VirtualListOptions<T> {
  /** Alto de cada fila/celda en px, incluido el aire para el foco (ver TV_ROW_PITCH). */
  rowHeight: number;
  columns?: number;
  /** Filas extra por arriba y por abajo. Por defecto 2. */
  overscan?: number;
  renderer?: VirtualRenderer<T>;
  onActivate?: (index: number, item: T, ev: Event) => void;
  /** Se invoca (con rAF, coalescido) al hacer scroll. */
  onScroll?: (scrollTop: number) => void;
  /** Maneja flechas/Inicio/Fin/RePág/AvPág en el propio contenedor (útil sin nav.ts). Por defecto false. */
  keyboard?: boolean;
}

export interface VirtualList<T> {
  readonly container: HTMLElement;
  setItems(items: T[], opts?: { keepScroll?: boolean }): void;
  getItems(): T[];
  setRenderer(renderer: VirtualRenderer<T>): void;
  setColumns(columns: number): void;
  setRowHeight(px: number): void;
  setOnActivate(cb: ((index: number, item: T, ev: Event) => void) | null): void;
  setOnScroll(cb: ((scrollTop: number) => void) | null): void;
  scrollToIndex(index: number, align?: ScrollAlign): void;
  /** Hace scroll hasta el índice, asegura su nodo y le da el foco. */
  focusIndex(index: number): boolean;
  /** Índice con el foco, o -1. */
  getFocusedIndex(): number;
  /** Índice de la fila a la que pertenece un nodo del contenedor, o -1. */
  indexOfNode(node: Node | null): number;
  /** Mueve el foco una celda. Devuelve false si no hay más en esa dirección (borde). */
  moveFocus(dir: Dir): boolean;
  /** Vuelve a renderizar un ítem (o todos) con los datos actuales. */
  invalidate(index?: number): void;
  /** Recalcula tamaños (tras mostrar el contenedor, cambiar de pantalla, etc.). */
  refresh(): void;
  /** Nodos de fila creados (activos en el DOM + libres reservados fuera de él). */
  getNodeCount(): number;
  destroy(): void;
}

interface Slot {
  node: HTMLElement;
  row: HTMLElement;
  index: number;
  version: number;
  top: number;
  col: number;
  tab: number;
}

/** Mínimo de DOM que necesita `syncChildOrder` (HTMLElement/Node lo cumplen; los tests usan un DOM falso). */
export interface OrderNode {
  readonly parentNode: unknown;
  readonly nextSibling: OrderNode | null;
}
export interface OrderParent {
  readonly firstChild: OrderNode | null;
  insertBefore(node: OrderNode, ref: OrderNode | null): unknown;
}

/**
 * Deja los hijos `order` de `parent` en ese orden con el mínimo de movimientos: se conserva la subsecuencia creciente
 * más larga de lo que ya hay en el DOM y solo se recolocan los demás (en un scroll normal, 1-2 nodos). `pivot` es el
 * índice (de `order`) del nodo con el foco: NUNCA se mueve, porque mover un nodo enfocado en el DOM le quita el foco;
 * los demás se colocan a su alrededor. Los nodos que no están en `parent` se insertan. Devuelve los movimientos.
 */
export function syncChildOrder(parent: OrderParent, order: OrderNode[], pivot: number): number {
  const n = order.length;
  const pos = new Map<OrderNode, number>();
  let i = 0;
  for (let c = parent.firstChild; c; c = c.nextSibling) pos.set(c, i++);
  const at = (k: number): number => {
    const v = pos.get(order[k]);
    return v === undefined ? -1 : v;
  };
  const kept: boolean[] = [];
  for (let k = 0; k < n; k++) kept.push(false);
  // Subsecuencia creciente más larga de las posiciones DOM de order[from..to) comprendidas en (lo, hi).
  const lis = (from: number, to: number, lo: number, hi: number): void => {
    const idx: number[] = [];
    for (let k = from; k < to; k++) {
      const v = at(k);
      if (v > lo && v < hi) idx.push(k);
    }
    const len: number[] = [];
    const prev: number[] = [];
    let best = -1;
    for (let a = 0; a < idx.length; a++) {
      len.push(1);
      prev.push(-1);
      for (let b = 0; b < a; b++) {
        if (at(idx[b]) < at(idx[a]) && len[b] + 1 > len[a]) {
          len[a] = len[b] + 1;
          prev[a] = b;
        }
      }
      if (best < 0 || len[a] > len[best]) best = a;
    }
    for (let a = best; a >= 0; a = prev[a]) kept[idx[a]] = true;
  };
  const pv = pivot >= 0 && pivot < n && at(pivot) >= 0 ? pivot : -1;
  if (pv >= 0) {
    kept[pv] = true;
    lis(0, pv, -1, at(pv));
    lis(pv + 1, n, at(pv), Infinity);
  } else {
    lis(0, n, -1, Infinity);
  }
  let moves = 0;
  let ref: OrderNode | null = null;
  for (let k = n - 1; k >= 0; k--) {
    if (!kept[k]) {
      parent.insertBefore(order[k], ref);
      moves++;
    }
    ref = order[k];
  }
  return moves;
}

const registry = new WeakMap<HTMLElement, VirtualList<unknown>>();

/** Lista virtual asociada al contenedor o a cualquiera de sus descendientes. */
export function getVirtualList(el: Element | null): VirtualList<unknown> | null {
  let cur: Element | null = el;
  while (cur) {
    const vl = registry.get(cur as HTMLElement);
    if (vl) return vl;
    cur = cur.parentElement;
  }
  return null;
}

registerFocusCapturer((el) => {
  const vl = getVirtualList(el);
  if (!vl) return null;
  const idx = vl.indexOfNode(el);
  if (idx < 0) return null;
  return () => vl.focusIndex(idx);
});

let passiveOK: boolean | null = null;
function passiveOpt(): AddEventListenerOptions | boolean {
  if (passiveOK === null) {
    passiveOK = false;
    try {
      const opts = Object.defineProperty({}, 'passive', {
        get: () => {
          passiveOK = true;
          return true;
        },
      });
      window.addEventListener('vl-test', () => undefined, opts);
      window.removeEventListener('vl-test', () => undefined, opts);
    } catch (_e) {
      passiveOK = false;
    }
  }
  return passiveOK ? { passive: true } : false;
}

function raf(fn: () => void): number {
  return typeof window.requestAnimationFrame === 'function'
    ? window.requestAnimationFrame(fn)
    : window.setTimeout(fn, 16);
}

function cancelRaf(id: number): void {
  if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(id);
  else window.clearTimeout(id);
}

const NATIVE_FOCUS = /^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/;

export function createVirtualList<T>(container: HTMLElement, options: VirtualListOptions<T>): VirtualList<T> {
  let rowH = Math.max(1, options.rowHeight);
  let cols = Math.max(1, Math.floor(options.columns || 1));
  const overscan = options.overscan === undefined ? 2 : options.overscan;
  let renderer: VirtualRenderer<T> | null = options.renderer || null;
  let onActivate = options.onActivate || null;
  let onScrollCb = options.onScroll || null;
  let items: T[] = [];
  let version = 1;
  let destroyed = false;
  let rafId = 0;
  let scrolledFlag = false;
  let reportedTop = -1;
  let lastTotal = -1;
  let anchor = 0;

  const active = new Map<number, Slot>();
  let free: Slot[] = [];
  const slotOf = new WeakMap<HTMLElement, Slot>();

  container.classList.add('vl-list');
  if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex', '-1');
  const sizer = document.createElement('div');
  sizer.className = 'vl-sizer';
  // Lista accesible: cada slot activo es un listitem con su posición real (aria-posinset/aria-setsize), y el DOM
  // mantiene el mismo orden que el visual (ver syncChildOrder), que es lo que lee un lector de pantalla.
  sizer.setAttribute('role', 'list');
  const containerLabel = container.getAttribute('aria-label');
  if (containerLabel) sizer.setAttribute('aria-label', containerLabel);
  container.appendChild(sizer);
  // Slots libres: fuera del DOM (en un fragmento), así nunca interfieren en el orden ni en el árbol de accesibilidad.
  const pool = document.createDocumentFragment();

  function indexOfNode(node: Node | null): number {
    if (!node || !container.contains(node)) return -1;
    let cur: Node | null = node;
    while (cur && cur !== container) {
      const s = slotOf.get(cur as HTMLElement);
      if (s) return s.index;
      cur = cur.parentNode;
    }
    return -1;
  }

  function getFocusedIndex(): number {
    return indexOfNode(document.activeElement);
  }

  function makeSlot(): Slot {
    const node = document.createElement('div');
    node.className = 'vl-slot';
    node.setAttribute('role', 'listitem');
    const row = renderer!.create();
    row.setAttribute('data-vl-item', '');
    node.appendChild(row);
    const slot: Slot = { node, row, index: -1, version: 0, top: -1, col: -1, tab: 99 };
    slotOf.set(node, slot);
    return slot;
  }

  function bind(slot: Slot, i: number): void {
    const row = Math.floor(i / cols);
    const col = i - row * cols;
    const top = row * rowH;
    if (slot.index !== i || slot.top !== top) {
      slot.node.style.top = top + 'px';
      slot.top = top;
    }
    if (slot.col !== col || slot.index < 0) {
      slot.node.style.left = (col * 100) / cols + '%';
      slot.node.style.width = 100 / cols + '%';
      slot.col = col;
    }
    slot.node.style.height = rowH + 'px';
    slot.node.setAttribute('aria-posinset', String(i + 1));
    slot.node.setAttribute('aria-setsize', String(items.length));
    slot.index = i;
    slot.version = version;
    renderer!.update(slot.row, items[i], i);
    slot.row.setAttribute('data-vl-index', String(i));
    active.set(i, slot);
  }

  function release(slot: Slot): void {
    active.delete(slot.index);
    if (slot.node.contains(document.activeElement)) {
      try {
        container.focus({ preventScroll: true } as FocusOptions);
      } catch (_e) {
        container.focus();
      }
    }
    pool.appendChild(slot.node);
    slot.index = -1;
    free.push(slot);
  }

  function dropAllSlots(): void {
    active.forEach((s) => s.node.parentNode && s.node.parentNode.removeChild(s.node));
    for (let i = 0; i < free.length; i++) {
      const n = free[i].node;
      if (n.parentNode) n.parentNode.removeChild(n);
    }
    active.clear();
    free = [];
  }

  function viewHeight(): number {
    return container.clientHeight || window.innerHeight || 600;
  }

  function render(): void {
    if (destroyed) return;
    const n = items.length;
    const rows = Math.ceil(n / cols);
    const total = rows * rowH;
    if (total !== lastTotal) {
      sizer.style.height = total + 'px';
      lastTotal = total;
    }
    if (!renderer || n === 0) {
      active.forEach((s) => release(s));
      return;
    }
    const st = container.scrollTop;
    const vh = viewHeight();
    const firstRow = Math.max(0, Math.floor(st / rowH) - overscan);
    const lastRow = Math.min(rows - 1, Math.floor((st + vh) / rowH) + overscan);
    const start = firstRow * cols;
    const end = Math.min(n - 1, lastRow * cols + cols - 1);
    const focusIdx = getFocusedIndex();

    active.forEach((s, idx) => {
      if ((idx < start || idx > end) && idx !== focusIdx) release(s);
    });
    for (let i = start; i <= end; i++) {
      const s = active.get(i);
      if (!s) bind(free.pop() || makeSlot(), i);
      else if (s.version !== version) bind(s, i);
    }
    if (focusIdx >= 0) {
      const s = active.get(focusIdx);
      if (s && s.version !== version && focusIdx < n) bind(s, focusIdx);
    }

    // Orden del DOM = orden visual. El slot con el foco (si lo hay) no se mueve nunca.
    const order: Slot[] = [];
    active.forEach((s) => order.push(s));
    order.sort((a, b) => a.index - b.index);
    const nodes: HTMLElement[] = [];
    let pivot = -1;
    for (let k = 0; k < order.length; k++) {
      nodes.push(order[k].node);
      if (order[k].index === focusIdx) pivot = k;
    }
    syncChildOrder(sizer, nodes, pivot);

    const keep = cols * 2 + 2;
    while (free.length > keep) {
      const s = free.pop()!;
      if (s.node.parentNode) s.node.parentNode.removeChild(s.node);
    }

    // tabindex en "roving": solo una fila entra en el orden de tabulación.
    let tabIdx = focusIdx >= 0 ? focusIdx : anchor;
    if (!active.has(tabIdx)) tabIdx = Math.min(Math.max(start, 0), n - 1);
    active.forEach((s, idx) => {
      const want = idx === tabIdx ? 0 : -1;
      if (s.tab !== want) {
        s.row.setAttribute('tabindex', String(want));
        s.tab = want;
      }
    });
  }

  function flush(): void {
    rafId = 0;
    render();
    if (scrolledFlag) {
      scrolledFlag = false;
      const st = container.scrollTop;
      if (onScrollCb && st !== reportedTop) onScrollCb(st);
      reportedTop = st;
    }
  }

  function schedule(fromScroll: boolean): void {
    if (destroyed) return;
    if (fromScroll) scrolledFlag = true;
    if (!rafId) rafId = raf(flush);
  }

  function maxScroll(): number {
    const rows = Math.ceil(items.length / cols);
    return Math.max(0, rows * rowH - viewHeight());
  }

  function scrollToIndex(index: number, align: ScrollAlign = 'nearest'): void {
    if (items.length === 0) return;
    const i = Math.min(Math.max(0, index), items.length - 1);
    const rowTop = Math.floor(i / cols) * rowH;
    const vh = viewHeight();
    const st = container.scrollTop;
    let target = st;
    if (align === 'start') target = rowTop;
    else if (align === 'center') target = rowTop - (vh - rowH) / 2;
    else if (rowTop < st) target = rowTop;
    else if (rowTop + rowH > st + vh) target = rowTop + rowH - vh;
    target = Math.min(Math.max(0, target), maxScroll());
    if (target !== st) container.scrollTop = target;
    render();
  }

  function focusIndex(index: number): boolean {
    if (items.length === 0 || !renderer) return false;
    const i = Math.min(Math.max(0, index), items.length - 1);
    scrollToIndex(i, 'nearest');
    const s = active.get(i);
    if (!s) return false;
    anchor = i;
    try {
      s.row.focus({ preventScroll: true } as FocusOptions);
    } catch (_e) {
      s.row.focus();
    }
    const ok = document.activeElement === s.row || s.row.contains(document.activeElement);
    if (ok) render();
    return ok;
  }

  function moveFocus(dir: Dir): boolean {
    const n = items.length;
    if (n === 0) return false;
    const cur = getFocusedIndex();
    if (cur < 0) return focusIndex(Math.min(Math.max(anchor, 0), n - 1));
    let next = cur;
    if (dir === 'up') next = cur - cols;
    else if (dir === 'down') {
      next = cur + cols;
      if (next >= n) {
        // fila final incompleta: baja a la última celda solo si hay una fila más debajo
        const lastRow = Math.floor((n - 1) / cols);
        next = Math.floor(cur / cols) < lastRow ? n - 1 : -1;
      }
    } else if (dir === 'left') next = cur % cols === 0 ? -1 : cur - 1;
    else next = cur % cols === cols - 1 || cur + 1 >= n ? -1 : cur + 1;
    if (next < 0 || next >= n || next === cur) return false;
    return focusIndex(next);
  }

  function setItems(list: T[], opts?: { keepScroll?: boolean }): void {
    const prevFocus = getFocusedIndex();
    items = list;
    version++;
    if (!(opts && opts.keepScroll)) container.scrollTop = 0;
    render();
    // el scrollTop pudo recortarse al encoger la lista
    render();
    if (prevFocus >= 0) {
      if (list.length === 0) {
        container.focus();
      } else if (!container.contains(document.activeElement) || getFocusedIndex() < 0) {
        focusIndex(Math.min(prevFocus, list.length - 1));
      } else if (prevFocus >= list.length) {
        focusIndex(list.length - 1);
      }
    }
  }

  function setRenderer(r: VirtualRenderer<T>): void {
    const prevFocus = getFocusedIndex();
    dropAllSlots();
    renderer = r;
    version++;
    render();
    if (prevFocus >= 0) focusIndex(prevFocus);
  }

  function invalidate(index?: number): void {
    if (index === undefined) {
      version++;
      render();
      return;
    }
    const s = active.get(index);
    if (s && index >= 0 && index < items.length) renderer!.update(s.row, items[index], index);
  }

  function setColumns(c: number): void {
    const n = Math.max(1, Math.floor(c));
    if (n === cols) return;
    const fi = getFocusedIndex();
    cols = n;
    version++;
    active.forEach((s) => {
      s.col = -1;
      s.top = -1;
    });
    render();
    if (fi >= 0) focusIndex(fi);
  }

  function setRowHeight(px: number): void {
    const v = Math.max(1, px);
    if (v === rowH) return;
    rowH = v;
    version++;
    active.forEach((s) => (s.top = -1));
    render();
  }

  /* ---- eventos ---- */

  const onScrollEvt = (): void => schedule(true);
  const onFocusIn = (ev: FocusEvent): void => {
    const i = indexOfNode(ev.target as Node);
    if (i >= 0) {
      anchor = i;
      schedule(false);
    }
  };
  const onFocusOut = (): void => schedule(false);
  const onClick = (ev: MouseEvent): void => {
    if (!onActivate) return;
    const i = indexOfNode(ev.target as Node);
    if (i >= 0 && i < items.length) onActivate(i, items[i], ev);
  };
  const onKey = (ev: KeyboardEvent): void => {
    const t = ev.target as HTMLElement;
    const i = indexOfNode(t);
    if (i < 0) return;
    if (ev.key === 'Enter' || ev.keyCode === 13 || ev.keyCode === 23) {
      // Los elementos nativos (button, a) ya generan click; el resto se activa aquí.
      if (!NATIVE_FOCUS.test(t.tagName) && onActivate && i < items.length) {
        ev.preventDefault();
        onActivate(i, items[i], ev);
      }
      return;
    }
    if (!options.keyboard) return;
    const per = Math.max(1, Math.floor(viewHeight() / rowH)) * cols;
    let handled = false;
    switch (ev.key) {
      case 'ArrowUp':
        handled = moveFocus('up');
        break;
      case 'ArrowDown':
        handled = moveFocus('down');
        break;
      case 'ArrowLeft':
        handled = moveFocus('left');
        break;
      case 'ArrowRight':
        handled = moveFocus('right');
        break;
      case 'PageUp':
        handled = focusIndex(Math.max(0, i - per));
        break;
      case 'PageDown':
        handled = focusIndex(Math.min(items.length - 1, i + per));
        break;
      case 'Home':
        handled = focusIndex(0);
        break;
      case 'End':
        handled = focusIndex(items.length - 1);
        break;
    }
    if (handled) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  };
  const onResize = (): void => schedule(false);

  container.addEventListener('scroll', onScrollEvt, passiveOpt());
  container.addEventListener('focusin', onFocusIn);
  container.addEventListener('focusout', onFocusOut);
  container.addEventListener('click', onClick);
  container.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);
  let ro: { observe(el: Element): void; disconnect(): void } | null = null;
  const RO = (window as unknown as { ResizeObserver?: new (cb: () => void) => { observe(el: Element): void; disconnect(): void } }).ResizeObserver;
  if (RO) {
    ro = new RO(onResize);
    ro.observe(container);
  }

  const api: VirtualList<T> = {
    container,
    setItems,
    getItems: () => items,
    setRenderer,
    setColumns,
    setRowHeight,
    setOnActivate: (cb) => {
      onActivate = cb;
    },
    setOnScroll: (cb) => {
      onScrollCb = cb;
    },
    scrollToIndex,
    focusIndex,
    getFocusedIndex,
    indexOfNode,
    moveFocus,
    invalidate,
    refresh: () => {
      version++;
      render();
    },
    getNodeCount: () => active.size + free.length,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (rafId) cancelRaf(rafId);
      container.removeEventListener('scroll', onScrollEvt);
      container.removeEventListener('focusin', onFocusIn);
      container.removeEventListener('focusout', onFocusOut);
      container.removeEventListener('click', onClick);
      container.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      if (ro) ro.disconnect();
      registry.delete(container);
      dropAllSlots();
      if (sizer.parentNode) sizer.parentNode.removeChild(sizer);
      container.classList.remove('vl-list');
      items = [];
    },
  };
  registry.set(container, api as unknown as VirtualList<unknown>);
  if (renderer) render();
  return api;
}
