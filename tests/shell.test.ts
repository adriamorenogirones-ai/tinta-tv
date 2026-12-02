import { describe, expect, it } from 'vitest';
import { createDeviceManager } from '../src/device';
import type { DeviceRecord, DeviceStore } from '../src/device';
import {
  FALLBACK_NOTICE,
  isAndroidWebView,
  isRemoteShellLocation,
  parseNativeDevice,
  sanitizeShellInfo,
  shellNotice,
} from '../src/shell';

describe('sanitizeShellInfo / shellNotice', () => {
  it('acepta los tres modos y descarta el resto', () => {
    expect(sanitizeShellInfo({ mode: 'bundled', host: '' })).toEqual({ mode: 'bundled', host: '' });
    expect(sanitizeShellInfo({ mode: 'remote', host: 'a.b.com' })).toEqual({ mode: 'remote', host: 'a.b.com' });
    expect(sanitizeShellInfo({ mode: 'fallback', host: 'a.b.com' })).toEqual({ mode: 'fallback', host: 'a.b.com' });
    expect(sanitizeShellInfo({ mode: 'otro' })).toBeNull();
    expect(sanitizeShellInfo({})).toBeNull();
    expect(sanitizeShellInfo(null)).toBeNull();
    expect(sanitizeShellInfo('fallback')).toBeNull();
    expect(sanitizeShellInfo([])).toBeNull();
    expect(sanitizeShellInfo({ mode: 'remote', host: 7 })).toEqual({ mode: 'remote', host: '' });
  });

  it('solo el modo fallback produce aviso, con el texto pedido', () => {
    expect(shellNotice({ mode: 'fallback', host: 'x.com' })).toBe(FALLBACK_NOTICE);
    expect(FALLBACK_NOTICE).toBe('Sin conexión con la web de Tinta TV: usando la versión instalada');
    expect(shellNotice({ mode: 'remote', host: 'x.com' })).toBeNull();
    expect(shellNotice({ mode: 'bundled', host: '' })).toBeNull();
    expect(shellNotice(null)).toBeNull();
  });
});

describe('isAndroidWebView', () => {
  it('reconoce WebView (con y sin token wv) y no Chrome, Silk, iPhone ni escritorio', () => {
    expect(isAndroidWebView('Mozilla/5.0 (Linux; Android 5.1; AFTT Build/LVY48F; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/49.0.2623.105 Mobile Safari/537.36')).toBe(true);
    expect(isAndroidWebView('Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/110.0.0.0 Mobile Safari/537.36')).toBe(true);
    expect(isAndroidWebView('Mozilla/5.0 (Linux; U; Android 4.4.2; es; X) AppleWebKit/534.30 (KHTML, like Gecko) Version/4.0 Mobile Safari/534.30')).toBe(true);
    expect(isAndroidWebView('Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233) AppleWebKit/537.36 (KHTML, like Gecko) Silk/110.3.1 like Chrome/110.0.0.0 Safari/537.36')).toBe(false);
    expect(isAndroidWebView('Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36')).toBe(false);
    expect(isAndroidWebView('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1')).toBe(false);
    expect(isAndroidWebView('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36')).toBe(false);
    expect(isAndroidWebView('')).toBe(false);
  });
});

describe('isRemoteShellLocation', () => {
  it('solo es la web publicada con puente nativo, https y host no local', () => {
    expect(isRemoteShellLocation(true, 'https:', 'tinta.example.com')).toBe(true);
    expect(isRemoteShellLocation(true, 'https:', 'USER.github.io')).toBe(true);
    expect(isRemoteShellLocation(false, 'https:', 'tinta.example.com')).toBe(false);
    expect(isRemoteShellLocation(true, 'http:', 'localhost')).toBe(false);
    expect(isRemoteShellLocation(true, 'https:', 'localhost')).toBe(false);
    expect(isRemoteShellLocation(true, 'https:', 'a.localhost')).toBe(false);
    expect(isRemoteShellLocation(true, 'http:', 'tinta.example.com')).toBe(false);
    expect(isRemoteShellLocation(true, 'https:', '')).toBe(false);
  });
});

describe('parseNativeDevice', () => {
  it('extrae el JSON guardado por el plugin y descarta lo demás', () => {
    expect(parseNativeDevice({ value: '{"id":"K7QD-M2XP","name":"Salón","createdAt":5}' })).toEqual({ id: 'K7QD-M2XP', name: 'Salón', createdAt: 5 });
    expect(parseNativeDevice({})).toBeNull();
    expect(parseNativeDevice({ value: '' })).toBeNull();
    expect(parseNativeDevice({ value: 'no es json' })).toBeNull();
    expect(parseNativeDevice({ value: 5 })).toBeNull();
    expect(parseNativeDevice({ value: 'x'.repeat(2000) })).toBeNull();
    expect(parseNativeDevice(null)).toBeNull();
    expect(parseNativeDevice('texto')).toBeNull();
  });
});

/** Dos "orígenes" (web publicada y copia instalada): localStorage propio cada uno, almacén nativo compartido. */
function mem(initial: unknown = null): DeviceStore & { value: unknown } {
  const s = {
    value: initial,
    read: () => Promise.resolve(s.value),
    write: (rec: DeviceRecord) => {
      s.value = JSON.parse(JSON.stringify(rec));
      return Promise.resolve();
    },
  };
  return s;
}

describe('identificador de aparato estable entre web publicada y copia instalada', () => {
  it('el segundo origen adopta el identificador que dejó el primero en el almacén nativo', async () => {
    const native = mem();
    const remoteLs = mem();
    const localLs = mem();
    const remote = createDeviceManager([native, remoteLs]);
    const idRemote = (await remote.load()).id;
    expect(native.value).toMatchObject({ id: idRemote });
    // Respaldo: otro origen, otro localStorage vacío, mismo almacén nativo.
    const fallback = createDeviceManager([native, localLs]);
    const idFallback = (await fallback.load()).id;
    expect(idFallback).toBe(idRemote);
    expect(localLs.value).toMatchObject({ id: idRemote });
  });

  it('un renombrado en un origen se ve en el otro; regenerar cambia el código en ambos', async () => {
    const native = mem();
    const a = createDeviceManager([native, mem()]);
    await a.load();
    await a.rename('Fire TV salón');
    const b = createDeviceManager([native, mem()]);
    expect((await b.load()).name).toBe('Fire TV salón');
    const regenerated = await b.regenerate();
    const c = createDeviceManager([native, mem()]);
    expect((await c.load()).id).toBe(regenerated.id);
  });

  it('si el almacén nativo está vacío pero un localStorage tiene registro (APK anterior), se conserva y se copia al nativo', async () => {
    const old: DeviceRecord = { id: 'K7QD-M2XP', name: 'Mi aparato', createdAt: 1 };
    const native = mem();
    const m = createDeviceManager([native, mem(old)]);
    expect((await m.load()).id).toBe('K7QD-M2XP');
    expect(native.value).toMatchObject({ id: 'K7QD-M2XP' });
  });

  it('si el plugin nativo falla, el identificador sigue saliendo de localStorage', async () => {
    const broken: DeviceStore = { read: () => Promise.reject(new Error('sin puente')), write: () => Promise.reject(new Error('sin puente')) };
    const ls = mem();
    const m = createDeviceManager([broken, ls]);
    const id = (await m.load()).id;
    expect(ls.value).toMatchObject({ id });
  });
});
