/**
 * Polyfills mínimos y propios (sin dependencias) para WebViews tipo Chrome 49 (Fire OS 5). Se importa PRIMERO en
 * main.ts: el bundle es un IIFE y sus módulos se evalúan en orden de importación, de modo que esto corre antes que
 * Capacitor core y hls.js, que usan `Object.entries` (Chrome >= 54) en su código de arranque o de uso normal.
 *
 * Cubre: Object.entries, Object.values, Array.prototype.includes, String.prototype.padStart/padEnd,
 * Promise.prototype.finally y NodeList.prototype.forEach. Solo se instalan si faltan (no se pisa nada nativo) y
 * como propiedades no enumerables, para que `for…in` sobre objetos y arrays no vea nada nuevo.
 */

function define(target: object, name: string, value: unknown): void {
  try {
    Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
  } catch (_e) {
    (target as { [k: string]: unknown })[name] = value;
  }
}

/** Instala `impl` en `target[name]` solo si no existe. Devuelve true si lo ha instalado. */
export function polyfill(target: object, name: string, impl: unknown): boolean {
  if (typeof (target as { [k: string]: unknown })[name] === 'function') return false;
  define(target, name, impl);
  return true;
}

const own = Object.prototype.hasOwnProperty;

export function objectEntries(obj: unknown): Array<[string, unknown]> {
  if (obj === null || obj === undefined) throw new TypeError('Cannot convert undefined or null to object');
  const o = Object(obj) as { [k: string]: unknown };
  const out: Array<[string, unknown]> = [];
  const keys = Object.keys(o);
  for (let i = 0; i < keys.length; i++) if (own.call(o, keys[i])) out.push([keys[i], o[keys[i]]]);
  return out;
}

export function objectValues(obj: unknown): unknown[] {
  const e = objectEntries(obj);
  const out: unknown[] = [];
  for (let i = 0; i < e.length; i++) out.push(e[i][1]);
  return out;
}

export function arrayIncludes(this: ArrayLike<unknown>, search: unknown, fromIndex?: number): boolean {
  if (this === null || this === undefined) throw new TypeError('Array.prototype.includes called on null or undefined');
  const o = Object(this) as ArrayLike<unknown>;
  const len = Math.min(Math.max(Math.floor(Number(o.length)) || 0, 0), 9007199254740991);
  let k = Math.floor(Number(fromIndex)) || 0;
  if (k < 0) k = Math.max(len + k, 0);
  for (; k < len; k++) {
    const v = o[k];
    if (v === search || (v !== v && search !== search)) return true; // SameValueZero: NaN incluye a NaN
  }
  return false;
}

function padding(target: string, maxLength: number, fill: unknown): string {
  const len = Math.floor(Number(maxLength)) || 0;
  const f = fill === undefined ? ' ' : String(fill);
  if (len <= target.length || f === '') return '';
  const need = len - target.length;
  let pad = '';
  while (pad.length < need) pad += f;
  return pad.slice(0, need);
}

export function stringPadStart(this: string, maxLength: number, fill?: string): string {
  if (this === null || this === undefined) throw new TypeError('String.prototype.padStart called on null or undefined');
  const s = String(this);
  return padding(s, maxLength, fill) + s;
}

export function stringPadEnd(this: string, maxLength: number, fill?: string): string {
  if (this === null || this === undefined) throw new TypeError('String.prototype.padEnd called on null or undefined');
  const s = String(this);
  return s + padding(s, maxLength, fill);
}

export function promiseFinally<T>(this: Promise<T>, onFinally?: () => unknown): Promise<T> {
  const P = this.constructor as PromiseConstructor;
  if (typeof onFinally !== 'function') return this.then(onFinally as undefined, onFinally as undefined);
  return this.then(
    (value) => P.resolve(onFinally()).then(() => value),
    (reason) =>
      P.resolve(onFinally()).then(() => {
        throw reason;
      }),
  );
}

export function nodeListForEach(this: ArrayLike<unknown>, cb: (value: unknown, index: number, list: unknown) => void, thisArg?: unknown): void {
  for (let i = 0; i < this.length; i++) cb.call(thisArg, this[i], i, this);
}

/** Instala todo lo que falte. Devuelve los nombres instalados (para tests). */
export function installPolyfills(): string[] {
  const done: string[] = [];
  const add = (target: object | undefined, label: string, name: string, impl: unknown): void => {
    if (target && polyfill(target, name, impl)) done.push(label);
  };
  add(Object, 'Object.entries', 'entries', objectEntries);
  add(Object, 'Object.values', 'values', objectValues);
  add(Array.prototype, 'Array.prototype.includes', 'includes', arrayIncludes);
  add(String.prototype, 'String.prototype.padStart', 'padStart', stringPadStart);
  add(String.prototype, 'String.prototype.padEnd', 'padEnd', stringPadEnd);
  if (typeof Promise === 'function') add(Promise.prototype, 'Promise.prototype.finally', 'finally', promiseFinally);
  if (typeof NodeList !== 'undefined') add(NodeList.prototype, 'NodeList.prototype.forEach', 'forEach', nodeListForEach);
  return done;
}

installPolyfills();
