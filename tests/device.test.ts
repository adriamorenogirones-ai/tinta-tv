import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DEVICE_NAME,
  ID_ALPHABET,
  createDeviceManager,
  describeDevice,
  formatDeviceId,
  generateDeviceId,
  isDeviceId,
  normalizeTarget,
  sanitizeDeviceName,
  sanitizeDeviceRecord,
} from '../src/device';
import type { DeviceRecord, DeviceStore } from '../src/device';
import {
  buildTransferLink,
  decodeAnyPayload,
  decodePayload,
  encodePayload,
  parseAnyLink,
  parseTransferLink,
  validateAnyPayload,
} from '../src/qrPayload';
import type { DirectedPayload } from '../src/qrPayload';

/** Almacén simulado (localStorage / IndexedDB) que se puede "borrar" o romper. */
function memStore(initial: unknown = null): DeviceStore & { value: unknown; failWrites: boolean; failReads: boolean; writes: number } {
  const s = {
    value: initial,
    failWrites: false,
    failReads: false,
    writes: 0,
    read(): Promise<unknown> {
      return s.failReads ? Promise.reject(new Error('lectura')) : Promise.resolve(s.value);
    },
    write(rec: DeviceRecord): Promise<void> {
      s.writes++;
      if (s.failWrites) return Promise.reject(new Error('escritura'));
      s.value = JSON.parse(JSON.stringify(rec));
      return Promise.resolve();
    },
  };
  return s;
}

describe('identificador de aparato', () => {
  it('genera 8 caracteres del alfabeto sin ambiguos, con guion', () => {
    for (let i = 0; i < 300; i++) {
      const g = generateDeviceId();
      expect(g.id).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect(g.secure).toBe(true);
      const chars = g.id.replace('-', '');
      for (const c of chars) expect(ID_ALPHABET.indexOf(c)).toBeGreaterThanOrEqual(0);
      expect(/[01ILO]/.test(chars)).toBe(false);
    }
    expect(ID_ALPHABET.length).toBe(31);
  });

  it('no repite en 2.000 generaciones y usa todo el alfabeto (sin sesgo evidente)', () => {
    const seen = new Set<string>();
    const freq: { [c: string]: number } = {};
    for (let i = 0; i < 2000; i++) {
      const id = generateDeviceId().id;
      seen.add(id);
      for (const c of id.replace('-', '')) freq[c] = (freq[c] || 0) + 1;
    }
    expect(seen.size).toBe(2000);
    expect(Object.keys(freq).length).toBe(31);
  });

  it('rechaza bytes que sesgarían (>= 248) y usa los demás', () => {
    // 248..255 se descartan; 0 → 'A', 1 → 'B' ...
    const g = generateDeviceId((n) => [255, 250, 248, 0, 1, 2, 3, 4, 5, 6, 7, 30, 30, 30, 30, 30].slice(0, n));
    expect(g.id).toBe('ABCD-EFGH');
  });

  it('usa Math.random solo si no hay crypto y lo declara', () => {
    const g = generateDeviceId(() => null);
    expect(g.secure).toBe(false);
    expect(g.id).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const m = createDeviceManager([memStore()], () => generateDeviceId(() => null));
    return m.load().then((d) => expect(d.weak).toBe(true));
  });

  it('normaliza lo que dicta o pega el usuario', () => {
    expect(formatDeviceId('k7qd-m2xp')).toBe('K7QD-M2XP');
    expect(formatDeviceId(' K7QD M2XP ')).toBe('K7QD-M2XP');
    expect(formatDeviceId('K7QDM2XP')).toBe('K7QD-M2XP');
    expect(formatDeviceId('K7QD-M2X')).toBeNull();
    expect(formatDeviceId('K7QD-M2XPP')).toBeNull();
    expect(formatDeviceId('K7QD-M2X0')).toBeNull(); // 0 no existe en el alfabeto
    expect(formatDeviceId('K7QD-M2XI')).toBeNull();
    expect(formatDeviceId(undefined)).toBeNull();
    expect(formatDeviceId({})).toBeNull();
    expect(isDeviceId('K7QD-M2XP')).toBe(true);
    expect(normalizeTarget('*')).toBe('*');
    expect(normalizeTarget(' * ')).toBe('*');
    expect(normalizeTarget('k7qdm2xp')).toBe('K7QD-M2XP');
    expect(normalizeTarget('**')).toBeNull();
  });

  it('sanea nombre y registro', () => {
    expect(sanitizeDeviceName('  Fire TV   salón ')).toBe('Fire TV salón');
    expect(sanitizeDeviceName('')).toBe(DEFAULT_DEVICE_NAME);
    expect(sanitizeDeviceName('a\u202eb\u0000c')).toBe('a b c');
    expect(sanitizeDeviceName('x'.repeat(100)).length).toBe(40);
    expect(sanitizeDeviceName(42)).toBe(DEFAULT_DEVICE_NAME);
    expect(sanitizeDeviceRecord(null)).toBeNull();
    expect(sanitizeDeviceRecord([])).toBeNull();
    expect(sanitizeDeviceRecord({ id: 'nope' })).toBeNull();
    expect(sanitizeDeviceRecord({ id: 'k7qdm2xp', name: 5, createdAt: -3 })).toEqual({ id: 'K7QD-M2XP', name: DEFAULT_DEVICE_NAME, createdAt: 0 });
    expect(describeDevice({ id: 'K7QD-M2XP', name: 'Fire TV salón' })).toBe('Fire TV salón (K7QD-M2XP)');
    expect(describeDevice({ id: 'K7QD-M2XP', name: DEFAULT_DEVICE_NAME })).toBe('K7QD-M2XP');
  });
});

describe('persistencia (almacenes simulados)', () => {
  it('primer arranque: genera y escribe en los dos almacenes', async () => {
    const ls = memStore();
    const idb = memStore();
    const m = createDeviceManager([ls, idb], () => ({ id: 'K7QD-M2XP', secure: true }), () => 1000);
    const d = await m.load();
    expect(d).toEqual({ id: 'K7QD-M2XP', name: DEFAULT_DEVICE_NAME, createdAt: 1000 });
    expect(ls.value).toEqual(d);
    expect(idb.value).toEqual(d);
    expect(m.get()).toEqual(d);
  });

  it('sobrevive a borrar localStorage: se recupera de IndexedDB', async () => {
    const ls = memStore();
    const idb = memStore();
    await createDeviceManager([ls, idb], () => ({ id: 'K7QD-M2XP', secure: true })).load();
    ls.value = null; // el usuario borra la caché del navegador
    const m2 = createDeviceManager([ls, idb], () => ({ id: 'AAAA-AAAA', secure: true }));
    const d = await m2.load();
    expect(d.id).toBe('K7QD-M2XP');
    expect((ls.value as DeviceRecord).id).toBe('K7QD-M2XP');
  });

  it('sobrevive a borrar IndexedDB: se recupera de localStorage', async () => {
    const ls = memStore();
    const idb = memStore();
    await createDeviceManager([ls, idb], () => ({ id: 'K7QD-M2XP', secure: true })).load();
    idb.value = null;
    const d = await createDeviceManager([ls, idb], () => ({ id: 'AAAA-AAAA', secure: true })).load();
    expect(d.id).toBe('K7QD-M2XP');
    expect((idb.value as DeviceRecord).id).toBe('K7QD-M2XP');
  });

  it('un valor dañado en un almacén no rompe nada', async () => {
    const ls = memStore({ id: 'basura' });
    const idb = memStore({ id: 'k7qd-m2xp', name: 'Salón', createdAt: 5 });
    const d = await createDeviceManager([ls, idb]).load();
    expect(d).toEqual({ id: 'K7QD-M2XP', name: 'Salón', createdAt: 5 });
    expect((ls.value as DeviceRecord).id).toBe('K7QD-M2XP');
  });

  it('si fallan lecturas y escrituras sigue funcionando en memoria', async () => {
    const a = memStore();
    const b = memStore();
    a.failReads = a.failWrites = b.failReads = b.failWrites = true;
    const m = createDeviceManager([a, b], () => ({ id: 'K7QD-M2XP', secure: true }));
    const d = await m.load();
    expect(d.id).toBe('K7QD-M2XP');
    const r = await m.rename('Cocina');
    expect(r.name).toBe('Cocina');
  });

  it('no reescribe si ya coinciden; dos load() seguidos dan lo mismo', async () => {
    const ls = memStore();
    const idb = memStore();
    const m = createDeviceManager([ls, idb]);
    const [x, y] = await Promise.all([m.load(), m.load()]);
    expect(x).toBe(y);
    const writes = ls.writes;
    await createDeviceManager([ls, idb]).load();
    expect(ls.writes).toBe(writes);
  });

  it('renombrar persiste y avisa; regenerar cambia el id y conserva el nombre', async () => {
    const ls = memStore();
    const idb = memStore();
    let n = 0;
    const ids = ['K7QD-M2XP', 'WWWW-3333'];
    const m = createDeviceManager([ls, idb], () => ({ id: ids[Math.min(n++, 1)], secure: true }));
    const seen: string[] = [];
    m.subscribe((d) => seen.push(d.id + '|' + d.name));
    await m.load();
    await m.rename('  Fire TV salón ');
    expect((idb.value as DeviceRecord).name).toBe('Fire TV salón');
    const r = await m.regenerate();
    expect(r.id).toBe('WWWW-3333');
    expect(r.name).toBe('Fire TV salón');
    expect((ls.value as DeviceRecord).id).toBe('WWWW-3333');
    expect(seen).toEqual(['K7QD-M2XP|Mi aparato', 'K7QD-M2XP|Fire TV salón', 'WWWW-3333|Fire TV salón']);
  });
});

describe('payload v2: enlaces dirigidos', () => {
  const add: DirectedPayload = { v: 2, a: 'add', d: 'K7QD-M2XP', t: 'xtream', h: 'srv.com:8080', u: 'user', p: 'pass', n: 'Casa' };

  it('ida y vuelta de add / update / remove y del QR de aparato', () => {
    const upd: DirectedPayload = { v: 2, a: 'update', d: '*', mh: 'srv.com:8080', mu: 'user', t: 'xtream', h: 'srv.com:8080', u: 'user', p: 'nueva' };
    const rem: DirectedPayload = { v: 2, a: 'remove', d: 'K7QD-M2XP', r: 'casa-1' };
    for (const p of [add, upd, rem, { v: 2 as const, a: 'device' as const, i: 'K7QD-M2XP', n: 'Fire TV salón' }]) {
      const dec = decodeAnyPayload(encodePayload(p));
      expect(dec).toEqual(p);
    }
  });

  it('el id de destino se normaliza y "*" se acepta', () => {
    const p = validateAnyPayload({ v: 2, a: 'remove', d: 'k7qd m2xp', r: 'x' });
    expect(p).toEqual({ v: 2, a: 'remove', d: 'K7QD-M2XP', r: 'x' });
    expect(validateAnyPayload({ v: 2, a: 'remove', d: '*', r: 'x' })).toMatchObject({ d: '*' });
    expect(validateAnyPayload({ v: 2, a: 'remove', d: 'ABC', r: 'x' })).toBeNull();
    expect(validateAnyPayload({ v: 2, a: 'remove', r: 'x' })).toBeNull();
  });

  it('exige los campos de cada acción', () => {
    expect(validateAnyPayload({ v: 2, a: 'add', d: '*' })).toBeNull();
    expect(validateAnyPayload({ v: 2, a: 'add', d: '*', t: 'url', u: 'ftp://x/y' })).toBeNull();
    expect(validateAnyPayload({ v: 2, a: 'add', d: '*', t: 'url', u: 'https://x.com/a.m3u', ml: 'https://x.com/b' })).toBeNull();
    expect(validateAnyPayload({ v: 2, a: 'update', d: '*', n: 'x' })).toBeNull(); // sin cómo localizar
    expect(validateAnyPayload({ v: 2, a: 'update', d: '*', r: 'a' })).toBeNull(); // sin cambios
    expect(validateAnyPayload({ v: 2, a: 'update', d: '*', r: 'a', n: 'Nuevo' })).toMatchObject({ a: 'update', n: 'Nuevo' });
    expect(validateAnyPayload({ v: 2, a: 'remove', d: '*', r: 'a', t: 'url', u: 'https://x.com/a' })).toBeNull(); // remove no lleva datos
    expect(validateAnyPayload({ v: 2, a: 'remove', d: '*', mh: 'srv.com' })).toBeNull(); // mh sin mu
    expect(validateAnyPayload({ v: 2, a: 'add', d: '*', t: 'xtream', h: 'srv.com', u: 'u', p: '' })).toBeNull();
    expect(validateAnyPayload({ v: 2, a: 'zap', d: '*', r: 'a' })).toBeNull();
    expect(validateAnyPayload({ v: 2, a: 'device', i: 'malo' })).toBeNull();
  });

  it('refs hostiles y campos extra', () => {
    expect(validateAnyPayload({ v: 2, a: 'remove', d: '*', r: '../etc' })).toBeNull();
    expect(validateAnyPayload({ v: 2, a: 'remove', d: '*', r: 'x'.repeat(41) })).toBeNull();
    const p = validateAnyPayload(JSON.parse('{"v":2,"a":"remove","d":"*","r":"ok","__proto__":{"polluted":1},"extra":"x"}'));
    expect(p).toEqual({ v: 2, a: 'remove', d: '*', r: 'ok' });
    expect(({} as { polluted?: number }).polluted).toBeUndefined();
    expect(validateAnyPayload({ v: 3, a: 'add' })).toBeNull();
    expect(validateAnyPayload(null)).toBeNull();
    expect(validateAnyPayload([])).toBeNull();
  });

  it('el enlace con v2 cabe por debajo de 1.500 caracteres y se recupera', () => {
    const tl = buildTransferLink('https://canal.example.com/app/', add);
    expect(tl.included).toBe(true);
    expect(tl.link.indexOf('#cfg=')).toBeGreaterThan(0);
    expect(parseAnyLink(tl.link)).toEqual(add);
    const big = { ...add, p: 'x'.repeat(200), u: 'u'.repeat(200), h: 'h'.repeat(100) + '.com', n: 'N'.repeat(60) };
    const t2 = buildTransferLink('https://canal.example.com/app/', big as DirectedPayload);
    expect(t2.included ? t2.link.length : 0).toBeLessThan(1700);
  });

  it('un payload v2 demasiado grande no se incluye y avisa', () => {
    const huge: DirectedPayload = { v: 2, a: 'add', d: '*', t: 'url', u: 'https://x.com/' + 'a'.repeat(1150) };
    const tl = buildTransferLink('https://canal.example.com/', { ...huge, n: 'n'.repeat(60), r: 'r'.repeat(40) });
    expect(tl.included).toBe(false);
    expect(tl.warning).not.toBeNull();
  });
});

describe('compatibilidad con la versión 1', () => {
  it('los enlaces v1 siguen funcionando con los parsers viejos y los nuevos', () => {
    const v1 = { v: 1 as const, t: 'url' as const, u: 'https://x.com/lista.m3u', n: 'Mi lista' };
    const enc = encodePayload(v1);
    expect(decodePayload(enc)).toEqual(v1);
    expect(decodeAnyPayload(enc)).toEqual(v1);
    const link = 'https://canal.example.com/#cfg=' + enc;
    expect(parseTransferLink(link)).toEqual(v1);
    expect(parseAnyLink(link)).toEqual(v1);
    const x = { v: 1 as const, t: 'xtream' as const, h: 'srv.com:8080', u: 'u', p: 'p' };
    expect(parseAnyLink('#cfg=' + encodePayload(x))).toEqual(x);
  });

  it('un v2 no se cuela por las funciones de v1', () => {
    const enc = encodePayload({ v: 2, a: 'remove', d: '*', r: 'x' });
    expect(decodePayload(enc)).toBeNull();
    expect(parseTransferLink('#cfg=' + enc)).toBeNull();
  });
});
