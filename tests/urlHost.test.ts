import { describe, expect, it } from 'vitest';
import { displayHost, hostOfUrl, hostScope, isHttpUrl, parseHttpUrlFallback, validatePayload, validateV2 } from '../src/qrPayload';
import { hostOfUrl as lanHostOfUrl, parseLanEvent } from '../src/lanLogic';
import { checkRemoteUrl } from '../src/remoteConfig';

describe('F1 · hostScope solo clasifica IPv4 literales completos', () => {
  it('prefijos falsos son públicos', () => {
    for (const u of ['http://127.evil.invalid/x.json', 'http://10.evil.invalid/', 'http://192.168.evil.invalid/', 'http://172.16.evil.invalid/', 'http://169.254.evil.invalid/', 'http://fcevil.invalid/', 'http://10.0.0.1.evil.invalid/', 'http://10.0.0.256/', 'http://010.0.0.1.evil.invalid/', 'http://localhost.evil.invalid/', 'http://0.0.0.0.evil.invalid/']) {
      expect(hostScope(u), u).toBe('public');
    }
  });
  it('literales reales siguen siendo locales o privados', () => {
    expect(hostScope('http://127.0.0.1:80/')).toBe('local');
    expect(hostScope('http://127.9.9.9/')).toBe('local');
    expect(hostScope('http://localhost/')).toBe('local');
    expect(hostScope('http://app.localhost:3000/')).toBe('local');
    expect(hostScope('http://[::1]/')).toBe('local');
    expect(hostScope('http://10.255.255.255/')).toBe('private');
    expect(hostScope('http://192.168.0.10:8080/')).toBe('private');
    expect(hostScope('http://169.254.1.1/')).toBe('private');
    expect(hostScope('http://172.16.0.1/')).toBe('private');
    expect(hostScope('http://172.31.255.255/')).toBe('private');
    expect(hostScope('http://172.15.0.1/')).toBe('public');
    expect(hostScope('http://172.32.0.1/')).toBe('public');
    expect(hostScope('http://[fd12:3456::1]/')).toBe('private');
    expect(hostScope('http://[fc00::1]/')).toBe('private');
    expect(hostScope('http://[fe80::1]/')).toBe('private');
    expect(hostScope('http://[febf::1]/')).toBe('private');
    expect(hostScope('http://[fec0::1]/')).toBe('public');
    expect(hostScope('http://[2001:db8::1]/')).toBe('public');
    expect(hostScope('http://tele.local/')).toBe('private');
  });
  it('IPv6 que no es local y formas raras de IPv4 son públicas', () => {
    expect(hostScope('http://[fdevil::1]/')).toBe('public');
    expect(hostScope('http://[::ffff:127.0.0.1]/')).toBe('public');
    expect(hostScope('https://example.com/')).toBe('public');
  });
  it('la URL de configuración remota con falso prefijo privado exige https', () => {
    for (const u of ['http://127.evil.invalid/x.json', 'http://10.evil.invalid/', 'http://192.168.evil.invalid/']) {
      const r = checkRemoteUrl(u);
      expect(r.ok, u).toBe(false);
    }
    expect(checkRemoteUrl('http://192.168.1.20/canal.json').ok).toBe(true);
    expect(checkRemoteUrl('http://localhost:4480/c.json').ok).toBe(true);
    expect(checkRemoteUrl('https://example.com/c.json').ok).toBe(true);
  });
});

describe('F3 · el host mostrado es el real', () => {
  const trap = 'http://evil.invalid\\@good.example.com/a.m3u';
  it('hostOfUrl devuelve el host de WHATWG', () => {
    expect(hostOfUrl(trap)).toBe('evil.invalid');
    expect(lanHostOfUrl(trap)).toBe('evil.invalid');
    expect(hostOfUrl('http://good.example.com@evil.invalid/a')).toBe('evil.invalid');
    expect(hostOfUrl('http://a:b@c@d.test:8080/x')).toBe('d.test:8080');
    expect(hostOfUrl('https://u:p@srv.com:443/x')).toBe('srv.com');
    expect(hostOfUrl('http://[::1]:8080/x')).toBe('[::1]:8080');
    expect(hostOfUrl('http://EXAMPLE.com/x')).toBe('example.com');
    expect(hostOfUrl('http://x.test:99999/')).toBe(null);
    expect(displayHost({ v: 1, t: 'url', u: trap })).toBe('evil.invalid');
  });
  it('el parser propio (sin URL) replica WHATWG para \\, @, puertos e IPv6', () => {
    const f = (u: string) => {
      const p = parseHttpUrlFallback(u);
      return p ? p.host : null;
    };
    expect(f(trap)).toBe('evil.invalid');
    expect(f('http://good.example.com@evil.invalid/a')).toBe('evil.invalid');
    expect(f('http://a:b@c@d.test:8080/x')).toBe('d.test:8080');
    expect(f('https://u:p@srv.com:443/x')).toBe('srv.com');
    expect(f('http://srv.com:80/x')).toBe('srv.com');
    expect(f('http://[::1]:8080/x')).toBe('[::1]:8080');
    expect(f('http://EXAMPLE.com?x=@y')).toBe('example.com');
    expect(f('http:\\\\a.test\\x')).toBe('a.test');
    expect(f('http://x.test:99999/')).toBe(null);
    expect(f('http://x.test:abc/')).toBe(null);
    expect(f('http:///x')).toBe('x'); // WHATWG ignora barras de más tras el esquema
    expect(f('http://[::1/x')).toBe(null);
  });
  it('isHttpUrl rechaza barra invertida, credenciales y controles', () => {
    expect(isHttpUrl(trap)).toBe(false);
    expect(isHttpUrl('http://a.test/x\\y')).toBe(false);
    expect(isHttpUrl('http://user:pass@a.test/x')).toBe(false);
    expect(isHttpUrl('http://user@a.test/x')).toBe(false);
    expect(isHttpUrl('http://good.example.com@evil.invalid/')).toBe(false);
    expect(isHttpUrl('http://a.test/x\u0007')).toBe(false);
    expect(isHttpUrl('http://a.test/x?token=a@b')).toBe(true);
    expect(isHttpUrl('http://a.test/@usuario/lista.m3u')).toBe(true);
  });
  it('los payloads con esas URLs se rechazan', () => {
    expect(validatePayload({ v: 1, t: 'url', u: trap })).toBe(null);
    expect(validatePayload({ v: 1, t: 'url', u: 'http://u:p@a.test/x.m3u' })).toBe(null);
    expect(validateV2({ v: 2, a: 'add', d: '*', t: 'url', u: trap })).toBe(null);
    expect(validateV2({ v: 2, a: 'update', d: '*', ml: 'http://u:p@a.test/x.m3u', n: 'x' })).toBe(null);
  });
  it('LAN: la URL se valida igual', () => {
    const mk = (url: string) => parseLanEvent({ id: 'abcdef12', action: 'add', ip: '192.168.1.5', payload: { type: 'url', url, name: 'x' } });
    expect(mk(trap).ok).toBe(false);
    expect(mk('http://u:p@a.test/x').ok).toBe(false);
    expect(mk('http://a.test/x.m3u').ok).toBe(true);
  });
});
