import { describe, expect, it } from 'vitest';
import {
  MAX_ENCODED_LENGTH,
  WARN_NOT_TRANSFERABLE,
  WARN_TOO_BIG,
  base64urlDecode,
  base64urlEncode,
  buildTransferLink,
  decodePayload,
  displayHost,
  encodePayload,
  hostScope,
  normalizePublicUrl,
  parseTransferLink,
  payloadFromPlaylist,
  utf8Decode,
  utf8Encode,
  validatePayload,
} from '../src/qrPayload';
import type { TransferPayload } from '../src/qrPayload';
import type { Playlist } from '../src/types';

const APP = 'https://canal.example.com/app/';

function b64(obj: unknown): string {
  return base64urlEncode(utf8Encode(typeof obj === 'string' ? obj : JSON.stringify(obj)));
}

describe('base64url y UTF-8', () => {
  it('coincide con Buffer en todos los restos de longitud', () => {
    for (let n = 0; n < 40; n++) {
      const bytes: number[] = [];
      for (let i = 0; i < n; i++) bytes.push((i * 37 + 11) & 255);
      const ref = Buffer.from(bytes).toString('base64url');
      expect(base64urlEncode(bytes)).toBe(ref);
      expect(base64urlDecode(ref)).toEqual(bytes);
    }
  });
  it('UTF-8 coincide con Buffer (acentos, emoji, sustitutos sueltos)', () => {
    const s = 'Canal ñandú áéíóú ü € 😀 𝄞 & # % ?=';
    expect(utf8Encode(s)).toEqual(Array.from(Buffer.from(s, 'utf8')));
    expect(utf8Decode(utf8Encode(s))).toBe(s);
    expect(utf8Decode(utf8Encode('\ud800x'))).toBe('�x');
  });
  it('rechaza base64url inválido y UTF-8 inválido', () => {
    expect(base64urlDecode('ab+/')).toBeNull();
    expect(base64urlDecode('abcde')).toBeNull();
    expect(base64urlDecode('ab==')).toBeNull();
    expect(utf8Decode([0xc0, 0x80])).toBeNull(); // sobrelargo
    expect(utf8Decode([0xff])).toBeNull();
    expect(utf8Decode([0xe2, 0x82])).toBeNull(); // truncado
    expect(utf8Decode([0xed, 0xa0, 0x80])).toBeNull(); // sustituto codificado
  });
});

describe('ida y vuelta', () => {
  const cases: TransferPayload[] = [
    { v: 1, t: 'url', u: 'https://ejemplo.com/lista.m3u?a=1&b=%C3%A1#x' },
    { v: 1, t: 'url', u: 'http://192.168.1.5:8080/ñandú/lista 😀'.replace(' ', '%20'), n: 'Mi lista ñ 😀' },
    { v: 1, t: 'xtream', h: 'servidor.com:8080', u: 'usuário', p: 'p&ss#w%rd=ñ😀?' },
    { v: 1, t: 'xtream', h: 'https://srv.tv', u: 'a', p: 'b' },
  ];
  for (const c of cases) {
    it('conserva ' + c.t + ' ' + JSON.stringify(c).slice(0, 40), () => {
      const dec = decodePayload(encodePayload(c));
      expect(dec).toEqual(c);
    });
  }
  it('el enlace usa solo caracteres seguros tras #cfg=', () => {
    const t = buildTransferLink(APP, cases[2]);
    expect(t.link.startsWith(APP + '#cfg=')).toBe(true);
    expect(/^[A-Za-z0-9_-]+$/.test(t.link.slice((APP + '#cfg=').length))).toBe(true);
  });
});

describe('límite de tamaño', () => {
  it('payload corto va incluido', () => {
    const t = buildTransferLink(APP, { v: 1, t: 'url', u: 'https://a.com/l.m3u' });
    expect(t.included).toBe(true);
    expect(t.warning).toBeNull();
  });
  it('payload >= 1500 caracteres: solo la app con el aviso exacto', () => {
    const big: TransferPayload = { v: 1, t: 'url', u: 'https://a.com/' + 'x'.repeat(1100) };
    // 1100 chars caben en el validador (<=1200) pero superan el límite codificado
    expect(encodePayload(big).length).toBeGreaterThanOrEqual(MAX_ENCODED_LENGTH);
    const t = buildTransferLink(APP, big);
    expect(t.included).toBe(false);
    expect(t.link).toBe(APP);
    expect(t.warning).toBe('Lista grande: usa archivo o pegar');
    expect(WARN_TOO_BIG).toBe('Lista grande: usa archivo o pegar');
  });
  it('justo bajo el límite sí se incluye', () => {
    // buscar la longitud máxima que sigue siendo < 1500 codificada
    let len = 900;
    let last: TransferPayload | null = null;
    for (; len < 1200; len++) {
      const p: TransferPayload = { v: 1, t: 'url', u: 'https://a.com/' + 'x'.repeat(len) };
      if (encodePayload(p).length >= MAX_ENCODED_LENGTH) break;
      last = p;
    }
    expect(last).not.toBeNull();
    expect(encodePayload(last as TransferPayload).length).toBeLessThan(MAX_ENCODED_LENGTH);
    expect(buildTransferLink(APP, last).included).toBe(true);
  });
  it('sin payload (archivo/texto/demo): solo la app, con aviso si no es transferible', () => {
    const t = buildTransferLink(APP + '#viejo', null, true);
    expect(t.link).toBe(APP);
    expect(t.included).toBe(false);
    expect(t.warning).toBe(WARN_NOT_TRANSFERABLE);
  });
  it('listas de archivo, texto y demo no son transferibles', () => {
    const base = { id: 'x', name: 'n', createdAt: 1, updatedAt: 1, channelCount: 1 };
    const mk = (p: Partial<Playlist>): Playlist => ({ ...base, kind: 'file', isDemo: false, ...p } as Playlist);
    expect(payloadFromPlaylist(mk({ kind: 'file' }))).toBeNull();
    expect(payloadFromPlaylist(mk({ kind: 'text' }))).toBeNull();
    expect(payloadFromPlaylist(mk({ kind: 'demo', isDemo: true }))).toBeNull();
    expect(payloadFromPlaylist(mk({ kind: 'url', sourceUrl: 'https://a.com/l.m3u' }))).toEqual({ v: 1, t: 'url', u: 'https://a.com/l.m3u' });
    expect(payloadFromPlaylist(mk({ kind: 'xtream', xtream: { host: 's.com:80', username: 'u', password: 'p' } }))).toEqual({
      v: 1,
      t: 'xtream',
      h: 's.com:80',
      u: 'u',
      p: 'p',
    });
    expect(payloadFromPlaylist(mk({ kind: 'url' }))).toBeNull();
  });
});

describe('entradas hostiles', () => {
  const hostile: unknown[] = [
    { v: 1, t: 'url', u: 'javascript:alert(1)' },
    { v: 1, t: 'url', u: 'data:text/html,<script>alert(1)</script>' },
    { v: 1, t: 'url', u: 'file:///etc/passwd' },
    { v: 1, t: 'url', u: 'ftp://a.com/x' },
    { v: 1, t: 'url', u: 'https://' },
    { v: 1, t: 'url', u: 'https://a.com/x y' },
    { v: 1, t: 'url', u: 'https://a.com/\u0000' },
    { v: 1, t: 'url', u: 'https://exa' + String.fromCharCode(0x202e) + 'mple.com/' },
    { v: 1, t: 'url', u: 'https://a.com/' + 'x'.repeat(1300) },
    { v: 1, t: 'url', u: 5 },
    { v: 1, t: 'url' },
    { v: 1, t: 'url', u: ['https://a.com'] },
    { v: 2, t: 'url', u: 'https://a.com/' },
    { v: '1', t: 'url', u: 'https://a.com/' },
    { t: 'url', u: 'https://a.com/' },
    { v: 1, t: 'otro', u: 'https://a.com/' },
    { v: 1, t: 'url', u: 'https://a.com/', n: 5 },
    { v: 1, t: 'url', u: 'https://a.com/', n: 'x'.repeat(61) },
    { v: 1, t: 'xtream', h: 'srv.com', u: 'u' },
    { v: 1, t: 'xtream', h: 'srv.com', u: 'u', p: 1 },
    { v: 1, t: 'xtream', h: 'srv.com', u: '', p: 'p' },
    { v: 1, t: 'xtream', h: 'srv.com', u: '  ', p: 'p' },
    { v: 1, t: 'xtream', h: 'javascript:alert(1)', u: 'u', p: 'p' },
    { v: 1, t: 'xtream', h: 'a b.com', u: 'u', p: 'p' },
    { v: 1, t: 'xtream', h: 'user@srv.com', u: 'u', p: 'p' },
    { v: 1, t: 'xtream', h: 'srv.com/x', u: 'u', p: 'p' },
    { v: 1, t: 'xtream', h: 'srv.com', u: 'u'.repeat(201), p: 'p' },
    { v: 1, t: 'xtream', h: 'srv.com', u: 'u\n', p: 'p' },
    null,
    5,
    'texto',
    [],
    [{ v: 1, t: 'url', u: 'https://a.com' }],
  ];
  for (let i = 0; i < hostile.length; i++) {
    it('rechaza hostil #' + i, () => {
      expect(validatePayload(hostile[i])).toBeNull();
      expect(decodePayload(b64(hostile[i] as object))).toBeNull();
    });
  }
  it('JSON roto, vacío o no UTF-8', () => {
    expect(decodePayload(b64('{"v":1,"t":"url","u":'))).toBeNull();
    expect(decodePayload(b64('no es json'))).toBeNull();
    expect(decodePayload(b64('null'))).toBeNull();
    expect(decodePayload('')).toBeNull();
    expect(decodePayload(base64urlEncode([0xff, 0xfe, 0x41, 0x80]))).toBeNull();
    expect(decodePayload('x'.repeat(7000))).toBeNull();
    expect(decodePayload(undefined as unknown as string)).toBeNull();
    expect(decodePayload(5 as unknown as string)).toBeNull();
  });
  it('__proto__, constructor y claves extra no contaminan ni se copian', () => {
    const txt = '{"v":1,"t":"url","u":"https://a.com/l.m3u","__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}},"extra":"zzz"}';
    const dec = decodePayload(b64(txt));
    expect(dec).toEqual({ v: 1, t: 'url', u: 'https://a.com/l.m3u' });
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(Object.keys(dec as object).sort()).toEqual(['t', 'u', 'v']);
    // t heredado del prototipo no cuenta
    const o = Object.create({ v: 1, t: 'url', u: 'https://a.com/' });
    expect(validatePayload(o)).toBeNull();
  });
  it('un payload válido pero con v:1 duplicado en texto no rompe', () => {
    expect(decodePayload(b64('{"v":1,"v":1,"t":"url","u":"https://a.com/x"}'))).not.toBeNull();
  });
});

describe('enlaces', () => {
  const p: TransferPayload = { v: 1, t: 'xtream', h: 'srv.tv:8080', u: 'ana', p: 'pásw&#%' };
  const enc = encodePayload(p);
  it('acepta enlace completo, con fragmento y solo base64url', () => {
    expect(parseTransferLink(APP + '#cfg=' + enc)).toEqual(p);
    expect(parseTransferLink('#cfg=' + enc)).toEqual(p);
    expect(parseTransferLink('cfg=' + enc)).toEqual(p);
    expect(parseTransferLink(enc)).toEqual(p);
    expect(parseTransferLink('  \n' + APP + '#cfg=' + enc + '\n ')).toEqual(p);
    expect(parseTransferLink('#' + enc)).toEqual(p);
    expect(parseTransferLink(APP + '?x=1#cfg=' + enc + '&utm=1')).toEqual(p);
  });
  it('rechaza enlaces sin payload o inválidos', () => {
    expect(parseTransferLink(APP)).toBeNull();
    expect(parseTransferLink('')).toBeNull();
    expect(parseTransferLink('https://a.com/lista.m3u')).toBeNull();
    expect(parseTransferLink(APP + '#cfg=')).toBeNull();
    expect(parseTransferLink(APP + '#cfg=@@@')).toBeNull();
    expect(parseTransferLink(APP + '#cfg=' + enc.slice(0, -3))).toBeNull();
    expect(parseTransferLink(null as unknown as string)).toBeNull();
  });
  it('buildTransferLink + parseTransferLink son inversos y quitan fragmentos previos', () => {
    const t = buildTransferLink(APP + '#cfg=viejo', p);
    expect(t.link.indexOf('viejo')).toBe(-1);
    expect(parseTransferLink(t.link)).toEqual(p);
  });
  it('displayHost nunca incluye credenciales', () => {
    expect(displayHost(p)).toBe('srv.tv:8080');
    expect(displayHost({ v: 1, t: 'xtream', h: 'https://srv.tv', u: 'a', p: 'b' })).toBe('srv.tv');
    expect(displayHost({ v: 1, t: 'url', u: 'https://usr:secreto@lista.com:81/x.m3u?token=zz' })).toBe('lista.com:81');
  });
});

describe('URL pública', () => {
  it('clasifica hosts', () => {
    expect(hostScope('http://localhost:5173/')).toBe('local');
    expect(hostScope('http://127.0.0.1:4411/')).toBe('local');
    expect(hostScope('http://[::1]:80/')).toBe('local');
    expect(hostScope('http://192.168.1.2/')).toBe('private');
    expect(hostScope('http://172.20.0.1/')).toBe('private');
    expect(hostScope('http://172.32.0.1/')).toBe('public');
    expect(hostScope('http://10.0.0.5/')).toBe('private');
    expect(hostScope('https://canal.example.com/')).toBe('public');
  });
  it('normaliza y valida lo que escribe el usuario', () => {
    expect(normalizePublicUrl('')).toEqual({ ok: true, url: '' });
    expect(normalizePublicUrl(' https://a.com/canal/#x ')).toEqual({ ok: true, url: 'https://a.com/canal/' });
    expect(normalizePublicUrl('a.com/canal')).toEqual({ ok: true, url: 'https://a.com/canal' });
    expect(normalizePublicUrl('host:8080')).toEqual({ ok: true, url: 'https://host:8080' });
    for (const bad of ['javascript:alert(1)', 'ftp://a.com', 'https://', 'https://a b.com', 'http://exa mple', 'data:text/html,x']) {
      expect(normalizePublicUrl(bad).ok).toBe(false);
    }
  });
});
