import { describe, expect, it } from 'vitest';
import { sanitizeSettings } from '../src/settings';
import { DEFAULT_SETTINGS } from '../src/types';

describe('sanitizeSettings', () => {
  it('devuelve los valores por defecto ante basura', () => {
    for (const bad of [null, undefined, 5, 'x', [], true]) {
      expect(sanitizeSettings(bad)).toEqual(DEFAULT_SETTINGS);
    }
    expect(sanitizeSettings({})).toEqual(DEFAULT_SETTINGS);
  });

  it('no comparte referencias con DEFAULT_SETTINGS', () => {
    const s = sanitizeSettings(null);
    expect(s).not.toBe(DEFAULT_SETTINGS);
  });

  it('acota retries 1-5 y timeout 5-30 y redondea', () => {
    expect(sanitizeSettings({ retries: 0 }).retries).toBe(1);
    expect(sanitizeSettings({ retries: 99 }).retries).toBe(5);
    expect(sanitizeSettings({ retries: 2.6 }).retries).toBe(3);
    expect(sanitizeSettings({ timeoutSec: 1 }).timeoutSec).toBe(5);
    expect(sanitizeSettings({ timeoutSec: 500 }).timeoutSec).toBe(30);
    expect(sanitizeSettings({ timeoutSec: 12 }).timeoutSec).toBe(12);
  });

  it('usa el valor por defecto con números no finitos o de tipo erróneo', () => {
    expect(sanitizeSettings({ retries: NaN }).retries).toBe(3);
    expect(sanitizeSettings({ retries: Infinity }).retries).toBe(3);
    expect(sanitizeSettings({ timeoutSec: '20' }).timeoutSec).toBe(10);
    expect(sanitizeSettings({ volume: 'alto' }).volume).toBe(1);
  });

  it('acota el volumen a 0-1', () => {
    expect(sanitizeSettings({ volume: -3 }).volume).toBe(0);
    expect(sanitizeSettings({ volume: 7 }).volume).toBe(1);
    expect(sanitizeSettings({ volume: 0.35 }).volume).toBe(0.35);
  });

  it('valida enumerados y booleanos', () => {
    const s = sanitizeSettings({ mode: 'tv', theme: 'contrast', fontSize: 'large', sort: 'recent', aspect: '16:9', autoplayLast: true, muted: true });
    expect(s).toMatchObject({ mode: 'tv', theme: 'contrast', fontSize: 'large', sort: 'recent', aspect: '16:9', autoplayLast: true, muted: true });
    const bad = sanitizeSettings({ mode: 'pc', theme: 1, fontSize: 'xl', sort: 'x', aspect: '4:3', autoplayLast: 'yes', muted: 1 });
    expect(bad).toEqual(DEFAULT_SETTINGS);
  });

  it('sanea publicUrl y activeListId', () => {
    expect(sanitizeSettings({ publicUrl: '  https://a.b/c  ' }).publicUrl).toBe('https://a.b/c');
    expect(sanitizeSettings({ publicUrl: 'x'.repeat(5000) }).publicUrl).toBe('');
    expect(sanitizeSettings({ publicUrl: 7 }).publicUrl).toBe('');
    expect(sanitizeSettings({ activeListId: 'abc' }).activeListId).toBe('abc');
    expect(sanitizeSettings({ activeListId: '' }).activeListId).toBeNull();
    expect(sanitizeSettings({ activeListId: 4 }).activeListId).toBeNull();
  });

  it('sanea lastChannel', () => {
    expect(sanitizeSettings({ lastChannel: { listId: 'l', url: 'http://x', name: 'N' } }).lastChannel).toEqual({ listId: 'l', url: 'http://x', name: 'N' });
    expect(sanitizeSettings({ lastChannel: { listId: 'l', url: '', name: 'N' } }).lastChannel).toBeNull();
    expect(sanitizeSettings({ lastChannel: { listId: 'l', url: 'u' } }).lastChannel).toEqual({ listId: 'l', url: 'u', name: '' });
    expect(sanitizeSettings({ lastChannel: 'x' }).lastChannel).toBeNull();
    expect(sanitizeSettings({ lastChannel: [] }).lastChannel).toBeNull();
  });

  it('ignora campos desconocidos y es idempotente', () => {
    const once = sanitizeSettings({ retries: 9, extra: 'x', volume: 2 });
    expect('extra' in once).toBe(false);
    expect(sanitizeSettings(once)).toEqual(once);
  });
});
