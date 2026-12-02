import { describe, expect, it } from 'vitest';
import { arrayIncludes, installPolyfills, nodeListForEach, objectEntries, objectValues, promiseFinally, stringPadEnd, stringPadStart } from '../src/polyfills';

describe('F8 · polyfills propios coinciden con los nativos', () => {
  it('Object.entries / values', () => {
    const o = { a: 1, b: 'x', 3: true };
    expect(objectEntries(o)).toEqual(Object.entries(o));
    expect(objectValues(o)).toEqual(Object.values(o));
    expect(objectEntries('ab')).toEqual([['0', 'a'], ['1', 'b']]);
    expect(objectEntries([7, 8])).toEqual([['0', 7], ['1', 8]]);
    const proto = Object.create({ heredada: 1 }) as { propia?: number };
    proto.propia = 2;
    expect(objectEntries(proto)).toEqual([['propia', 2]]);
    expect(() => objectEntries(null)).toThrow(TypeError);
    expect(() => objectValues(undefined)).toThrow(TypeError);
  });
  it('Array.prototype.includes (NaN, fromIndex, negativos, array-like)', () => {
    expect(arrayIncludes.call([1, 2, 3], 2)).toBe(true);
    expect(arrayIncludes.call([1, 2, 3], 4)).toBe(false);
    expect(arrayIncludes.call([NaN], NaN)).toBe(true);
    expect(arrayIncludes.call([1, 2, 3], 1, 1)).toBe(false);
    expect(arrayIncludes.call([1, 2, 3], 3, -1)).toBe(true);
    expect(arrayIncludes.call([1, 2, 3], 1, -1)).toBe(false);
    expect(arrayIncludes.call([0], -0)).toBe(true);
    expect(arrayIncludes.call({ length: 2, 0: 'a', 1: 'b' }, 'b')).toBe(true);
    expect(arrayIncludes.call([undefined], undefined)).toBe(true);
    expect(() => arrayIncludes.call(null as unknown as ArrayLike<unknown>, 1)).toThrow(TypeError);
  });
  it('padStart / padEnd', () => {
    for (const [s, n, f] of [['5', 3, '0'], ['abc', 2, 'x'], ['abc', 8, '12'], ['abc', 6, undefined], ['abc', 6, ''], ['', 3, 'ab']] as Array<[string, number, string | undefined]>) {
      expect(stringPadStart.call(s, n, f)).toBe(s.padStart(n, f));
      expect(stringPadEnd.call(s, n, f)).toBe(s.padEnd(n, f));
    }
  });
  it('Promise.prototype.finally', async () => {
    const log: string[] = [];
    const v = await promiseFinally.call(Promise.resolve(5), () => {
      log.push('a');
    });
    expect(v).toBe(5);
    let err: unknown = null;
    try {
      await promiseFinally.call(Promise.reject(new Error('x')), () => {
        log.push('b');
      });
    } catch (e) {
      err = e;
    }
    expect((err as Error).message).toBe('x');
    expect(log).toEqual(['a', 'b']);
  });
  it('NodeList.forEach', () => {
    const seen: Array<[unknown, number]> = [];
    nodeListForEach.call({ length: 2, 0: 'a', 1: 'b' } as ArrayLike<unknown>, (v, i) => seen.push([v, i]));
    expect(seen).toEqual([['a', 0], ['b', 1]]);
  });
  it('installPolyfills instala lo que falta y no pisa lo nativo', () => {
    const savedE = Object.entries;
    const savedP = String.prototype.padStart;
    const savedI = Array.prototype.includes;
    try {
      expect(installPolyfills()).toEqual([]);
      // Simula Chrome 49: sin Object.entries, padStart ni includes.
      delete (Object as unknown as { entries?: unknown }).entries;
      delete (String.prototype as unknown as { padStart?: unknown }).padStart;
      delete (Array.prototype as unknown as { includes?: unknown }).includes;
      const done = installPolyfills();
      expect(done).toContain('Object.entries');
      expect(done).toContain('String.prototype.padStart');
      expect(done).toContain('Array.prototype.includes');
      expect(Object.entries({ a: 1 })).toEqual([['a', 1]]);
      expect('7'.padStart(3, '0')).toBe('007');
      expect([NaN].includes(NaN)).toBe(true);
      // No enumerable: no se cuela en for…in.
      const keys: string[] = [];
      for (const k in [1, 2]) keys.push(k);
      expect(keys).toEqual(['0', '1']);
    } finally {
      Object.defineProperty(Object, 'entries', { value: savedE, writable: true, configurable: true });
      Object.defineProperty(String.prototype, 'padStart', { value: savedP, writable: true, configurable: true });
      Object.defineProperty(Array.prototype, 'includes', { value: savedI, writable: true, configurable: true });
    }
  });
});

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('F8 · orden de los polyfills en el bundle (solo si hay dist/)', () => {
  const dir = resolve(__dirname, '../dist/assets');
  const file = existsSync(dir) ? readdirSync(dir).filter((f) => /^index-.*\.js$/.test(f))[0] : undefined;
  it.skipIf(!file)('el polyfill va al principio, antes de cualquier uso de Object.entries/values/includes/padStart', () => {
    const text = readFileSync(resolve(dir, file as string), 'utf8');
    const mark = text.indexOf('Array.prototype.includes called on null or undefined');
    const first = text.search(/Object\.(entries|values)\(|\.includes\(|\.padStart\(|\.padEnd\(/);
    expect(text.startsWith('(function(){')).toBe(true);
    expect(mark).toBeGreaterThan(0);
    expect(mark).toBeLessThan(3000);
    expect(first).toBeGreaterThan(mark);
  });
});
