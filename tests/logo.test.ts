import { describe, expect, it, beforeEach } from 'vitest';
import {
  MAX_FAILED_LOGOS,
  clearFailedLogos,
  failedLogoCount,
  firstLogoSrc,
  hasLogoFailed,
  httpsVariant,
  initialsOf,
  markFailed,
  usableLogoUrl,
} from '../src/ui/logo';
import { parseM3U } from '../src/parser';
import { DEMO_M3U } from '../src/demo';

describe('logo: esquemas permitidos', () => {
  it('solo http y https absolutas', () => {
    expect(usableLogoUrl('http://a.example/x.png')).toBe(true);
    expect(usableLogoUrl('HTTPS://a.example/x.png')).toBe(true);
    expect(usableLogoUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(usableLogoUrl('javascript:alert(1)')).toBe(false);
    expect(usableLogoUrl('blob:https://a/b')).toBe(false);
    expect(usableLogoUrl('file:///x.png')).toBe(false);
    expect(usableLogoUrl('//a.example/x.png')).toBe(false);
    expect(usableLogoUrl('/x.png')).toBe(false);
    expect(usableLogoUrl('http://')).toBe(false);
    expect(usableLogoUrl('')).toBe(false);
  });
});

describe('logo: variante https', () => {
  it('cambia solo el esquema y conserva host, ruta y consulta', () => {
    expect(httpsVariant('http://h.example:8080/p/a.png?x=1#f')).toBe('https://h.example:8080/p/a.png?x=1#f');
    expect(httpsVariant('HTTP://h.example/a.png')).toBe('https://h.example/a.png');
    expect(httpsVariant('https://h.example/a.png')).toBeNull();
    expect(httpsVariant('ftp://h.example/a.png')).toBeNull();
  });
  it('en página https prueba antes https://; en http (APK) carga tal cual', () => {
    expect(firstLogoSrc('http://h.example/a.png', true)).toBe('https://h.example/a.png');
    expect(firstLogoSrc('http://h.example/a.png', false)).toBe('http://h.example/a.png');
    expect(firstLogoSrc('https://h.example/a.png', true)).toBe('https://h.example/a.png');
    expect(firstLogoSrc('https://h.example/a.png', false)).toBe('https://h.example/a.png');
  });
});

describe('logo: caché de fallos', () => {
  beforeEach(() => clearFailedLogos());
  it('recuerda y olvida', () => {
    expect(hasLogoFailed('http://a/x.png')).toBe(false);
    markFailed('http://a/x.png');
    markFailed('http://a/x.png');
    expect(hasLogoFailed('http://a/x.png')).toBe(true);
    expect(failedLogoCount()).toBe(1);
    clearFailedLogos();
    expect(hasLogoFailed('http://a/x.png')).toBe(false);
  });
  it('tiene tope: descarta las más antiguas y conserva las recientes', () => {
    for (let i = 0; i < MAX_FAILED_LOGOS * 3; i++) markFailed('http://a/' + i + '.png');
    expect(failedLogoCount()).toBeLessThanOrEqual(MAX_FAILED_LOGOS);
    expect(hasLogoFailed('http://a/0.png')).toBe(false);
    expect(hasLogoFailed('http://a/' + (MAX_FAILED_LOGOS * 3 - 1) + '.png')).toBe(true);
  });
});

describe('logo: iniciales', () => {
  it('dos palabras, una palabra y vacío', () => {
    expect(initialsOf('La Sexta')).toBe('LS');
    expect(initialsOf('Telecinco')).toBe('TE');
    expect(initialsOf('  ')).toBe('?');
  });
});

describe('parser: logos y carátulas', () => {
  const one = (attrs: string) => parseM3U('#EXTM3U\n#EXTINF:-1 ' + attrs + ',Peli\nhttp://s.example/v.m3u8\n').channels[0].logo;
  it('acepta tvg-logo, logo, tvg-logo-small, cover y poster', () => {
    expect(one('tvg-logo="https://i/a.png"')).toBe('https://i/a.png');
    expect(one('logo="https://i/b.png"')).toBe('https://i/b.png');
    expect(one('tvg-logo-small="https://i/c.png"')).toBe('https://i/c.png');
    expect(one('cover="https://i/d.jpg"')).toBe('https://i/d.jpg');
    expect(one('poster=https://i/e.jpg')).toBe('https://i/e.jpg');
  });
  it('prioriza tvg-logo sobre el resto, sea cual sea el orden', () => {
    expect(one('poster="https://i/p.jpg" logo="https://i/l.png" tvg-logo="https://i/t.png"')).toBe('https://i/t.png');
    expect(one('cover="https://i/c.jpg" poster="https://i/p.jpg"')).toBe('https://i/c.jpg');
  });
  it('un atributo inválido no pisa a uno válido y solo valen http(s)', () => {
    expect(one('tvg-logo="javascript:alert(1)" poster="https://i/p.jpg"')).toBe('https://i/p.jpg');
    expect(one('cover="data:image/png;base64,AAAA"')).toBe('');
    expect(one('tvg-logo="" logo="file:///x.png"')).toBe('');
  });
});

describe('demo: logos embebidos', () => {
  it('los 10 canales llevan tvg-logo https', () => {
    const r = parseM3U(DEMO_M3U);
    expect(r.channels).toHaveLength(10);
    for (const c of r.channels) expect(c.logo).toMatch(/^https:\/\//);
  });
});
