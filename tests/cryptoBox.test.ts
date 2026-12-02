import { describe, expect, it } from 'vitest';
import {
  CryptoBoxError,
  ENC_FORMAT,
  PBKDF2_ITER,
  b64ToBytes,
  bytesToB64,
  clearKeyCache,
  decryptText,
  encryptText,
  isEncryptedText,
  parseEnvelope,
} from '../src/cryptoBox';
import { checkNewPassword, openFileText, sealConfigText } from '../src/gistPanel';
import { MSG_LOCKED, MSG_WRONG_PASSWORD, parseRemoteConfig, resolveRemoteText, sanitizeStatus } from '../src/remoteConfig';

const FAST = 10000;
const PW = 'correcto-caballo-9';
const PLAIN = JSON.stringify({ canal: 1, devices: { 'K7QD-M2XP': { lists: [{ ref: 'a', name: 'Ñandú ✓ 😀', type: 'url', url: 'https://example.com/a.m3u' }] } } });

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return e instanceof CryptoBoxError ? e.code : 'other';
  }
}

describe('cryptoBox: base64', () => {
  it('ida y vuelta y rechazo de basura', () => {
    for (const n of [0, 1, 2, 3, 4, 17, 255]) {
      const b = new Uint8Array(n).map((_, i) => (i * 37 + 11) & 255);
      if (n > 0) expect(Array.from(b64ToBytes(bytesToB64(b)) as Uint8Array)).toEqual(Array.from(b));
    }
    expect(b64ToBytes('abc')).toBeNull();
    expect(b64ToBytes('ab!d')).toBeNull();
    expect(b64ToBytes('')).toBeNull();
  });
});

describe('cryptoBox: cifrado', () => {
  it('ida y vuelta con tildes y emoji', async () => {
    const env = await encryptText(PLAIN, PW, FAST);
    expect(isEncryptedText(env)).toBe(true);
    const o = JSON.parse(env);
    expect(o.tinta).toBe(ENC_FORMAT);
    expect(o.kdf).toBe('PBKDF2-SHA256');
    expect(o.iter).toBe(FAST);
    expect(env).not.toContain('example.com');
    expect(await decryptText(env, PW)).toBe(PLAIN);
  });

  it('usa los parámetros por defecto del módulo', async () => {
    expect(PBKDF2_ITER).toBeGreaterThanOrEqual(100000);
    expect(PBKDF2_ITER).toBeLessThanOrEqual(150000);
  });

  it('sal e IV nuevos en cada guardado', async () => {
    const a = JSON.parse(await encryptText(PLAIN, PW, FAST));
    const b = JSON.parse(await encryptText(PLAIN, PW, FAST));
    expect(a.salt).not.toBe(b.salt);
    expect(a.iv).not.toBe(b.iv);
    expect(a.data).not.toBe(b.data);
  });

  it('contraseña incorrecta → code password, sin datos sensibles en el mensaje', async () => {
    const env = await encryptText(PLAIN, PW, FAST);
    let msg = '';
    try {
      await decryptText(env, 'otra-contraseña-1');
    } catch (e) {
      msg = (e as Error).message;
      expect((e as CryptoBoxError).code).toBe('password');
    }
    expect(msg).not.toContain(PW);
    expect(msg).not.toContain('otra-contraseña-1');
    expect(msg).not.toContain('example.com');
  });

  it('datos manipulados: GCM falla (data, iv, iter y sal)', async () => {
    const env = JSON.parse(await encryptText(PLAIN, PW, FAST));
    const flip = (b64: string): string => {
      const b = b64ToBytes(b64) as Uint8Array;
      b[0] ^= 1;
      return bytesToB64(b);
    };
    clearKeyCache();
    expect(await codeOf(decryptText(JSON.stringify({ ...env, data: flip(env.data) }), PW))).toBe('password');
    expect(await codeOf(decryptText(JSON.stringify({ ...env, iv: flip(env.iv) }), PW))).toBe('password');
    expect(await codeOf(decryptText(JSON.stringify({ ...env, salt: flip(env.salt) }), PW))).toBe('password');
    expect(await codeOf(decryptText(JSON.stringify({ ...env, iter: FAST + 1 }), PW))).toBe('password');
  });

  it('formato inválido', async () => {
    const env = JSON.parse(await encryptText(PLAIN, PW, FAST));
    const bad: unknown[] = [
      'no es json',
      '[]',
      '{}',
      { ...env, tinta: 'enc2' },
      { ...env, kdf: 'PBKDF2-SHA1' },
      { ...env, iter: 5 },
      { ...env, iter: 99999999 },
      { ...env, iter: 12.5 },
      { ...env, salt: 'AAAA' },
      { ...env, iv: 'AAAA' },
      { ...env, data: 'AAAA' },
      { ...env, data: '***' },
      { ...env, data: 5 },
    ];
    for (const b of bad) {
      const t = typeof b === 'string' ? b : JSON.stringify(b);
      expect(await codeOf(decryptText(t, PW))).toBe('format');
    }
    expect(() => parseEnvelope('x'.repeat(300000))).toThrow();
  });

  it('contraseña vacía o demasiado larga', async () => {
    expect(await codeOf(encryptText(PLAIN, '', FAST))).toBe('args');
    expect(await codeOf(encryptText(PLAIN, 'x'.repeat(201), FAST))).toBe('args');
    expect(await codeOf(encryptText(PLAIN, PW, 5))).toBe('args');
  });

  it('isEncryptedText distingue el claro', () => {
    expect(isEncryptedText(PLAIN)).toBe(false);
    expect(isEncryptedText('')).toBe(false);
    expect(isEncryptedText('{"tinta": 1}')).toBe(false);
  });
});

describe('archivo remoto cifrado en el aparato', () => {
  it('claro: se acepta tal cual', async () => {
    const r = await resolveRemoteText(PLAIN, '');
    expect(r).toEqual({ ok: true, text: PLAIN });
  });

  it('cifrado: descifra y lo entiende parseRemoteConfig', async () => {
    const env = await encryptText(PLAIN, PW, FAST);
    const r = await resolveRemoteText(env, PW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const p = parseRemoteConfig(r.text, 'K7QD-M2XP');
      expect(p.ok && p.lists.length).toBe(1);
    }
  });

  it('sin contraseña: estado locked sin tocar nada', async () => {
    const env = await encryptText(PLAIN, PW, FAST);
    const r = await resolveRemoteText(env, '');
    expect(r).toEqual({ ok: false, kind: 'locked', message: MSG_LOCKED });
  });

  it('contraseña incorrecta: locked con mensaje claro y sin la contraseña', async () => {
    const env = await encryptText(PLAIN, PW, FAST);
    const r = await resolveRemoteText(env, 'incorrecta-123');
    expect(r).toEqual({ ok: false, kind: 'locked', message: MSG_WRONG_PASSWORD });
    expect(JSON.stringify(r)).not.toContain('incorrecta-123');
  });

  it('formato roto: error, no locked', async () => {
    const r = await resolveRemoteText('{"tinta":"enc1","kdf":"x"}', PW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.kind).toBe('error');
  });

  it('el estado guardado del remoto no tiene sitio para la contraseña', () => {
    const s = sanitizeStatus({ lastKind: 'locked', lastMessage: MSG_LOCKED, password: PW, pw: PW, log: [{ t: 1, kind: 'error', text: MSG_LOCKED, password: PW }] });
    expect(s.lastKind).toBe('locked');
    expect(JSON.stringify(s)).not.toContain(PW);
  });
});

describe('panel: abrir y sellar', () => {
  it('claro se lee y marca encrypted:false; cifrado pide contraseña', async () => {
    expect(await openFileText(PLAIN, PW)).toEqual({ ok: true, plain: PLAIN, encrypted: false });
    expect(await openFileText(null, null)).toEqual({ ok: true, plain: '', encrypted: false });
    const sealed = await sealConfigText(PLAIN, PW);
    expect(await openFileText(sealed, PW)).toEqual({ ok: true, plain: PLAIN, encrypted: true });
    const locked = await openFileText(sealed, null);
    expect(locked.ok).toBe(false);
    const wrong = await openFileText(sealed, 'incorrecta-123');
    expect(wrong.ok === false && wrong.reason).toBe('wrong');
    expect(JSON.stringify(wrong)).not.toContain('incorrecta-123');
  });

  it('contraseña nueva: longitud y confirmación', () => {
    expect(checkNewPassword('corta', 'corta').ok).toBe(false);
    expect(checkNewPassword(PW, 'distinta-12345').ok).toBe(false);
    expect(checkNewPassword(PW, PW).ok).toBe(true);
  });
});
