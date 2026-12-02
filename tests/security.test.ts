import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hasXmlEntityDecl, maskSecret, redactUrl, redactUrlsInText } from '../src/security';
import { MAX_CHANNELS, parseM3U } from '../src/parser';
import { redactBackup, stripUrlSecrets, validateBackup } from '../src/library';
import { decodePayload, encodePayload, isHttpUrl, validatePayload } from '../src/qrPayload';
import { buildXtreamUrl } from '../src/importers';
import { DEFAULT_SETTINGS } from '../src/types';
import type { BackupFile } from '../src/types';

describe('hasXmlEntityDecl', () => {
  it('detecta declaraciones de entidades (billion laughs)', () => {
    const bomb = '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]><tv>&lol2;</tv>';
    expect(hasXmlEntityDecl(bomb)).toBe(true);
    expect(hasXmlEntityDecl('<!doctype x [<!entity a "b">]><tv/>')).toBe(true);
    expect(hasXmlEntityDecl('<! ENTITY a SYSTEM "file:///etc/passwd">')).toBe(true);
  });
  it('acepta XMLTV normal con DOCTYPE externo', () => {
    expect(hasXmlEntityDecl('<?xml version="1.0"?><!DOCTYPE tv SYSTEM "xmltv.dtd"><tv><programme channel="a"><title>A &amp; B</title></programme></tv>')).toBe(false);
  });
});

describe('redactUrl', () => {
  it('quita usuario:clave@ y enmascara parámetros sensibles', () => {
    expect(redactUrl('http://u:p@host.tld:8080/a.m3u?x=1&password=secreto&token=abc')).toBe('http://host.tld:8080/a.m3u?x=1&password=***&token=***');
    expect(redactUrl('https://h/get.php?username=u&password=p&type=m3u_plus&output=ts')).toBe('https://h/get.php?username=***&password=***&type=m3u_plus&output=ts');
  });
  it('enmascara usuario y clave de la ruta Xtream', () => {
    expect(redactUrl('http://h:80/live/usr/pwd/12345.m3u8')).toBe('http://h:80/live/***/***/12345.m3u8');
    expect(redactUrl('http://h/usr/pwd/12345')).toBe('http://h/***/***/12345');
  });
  it('no toca URLs sin secretos ni textos que no son URL', () => {
    expect(redactUrl('https://iptv-org.github.io/iptv/countries/es.m3u')).toBe('https://iptv-org.github.io/iptv/countries/es.m3u');
    expect(redactUrl('no es una url')).toBe('no es una url');
  });
  it('redactUrlsInText limpia URLs dentro de mensajes', () => {
    const t = redactUrlsInText('Fallo en http://h/get.php?username=u&password=p al cargar');
    expect(t).not.toContain('password=p');
    expect(t).toContain('password=***');
    expect(redactUrlsInText('sin urls')).toBe('sin urls');
  });
  it('maskSecret no revela la longitud', () => {
    expect(maskSecret('a')).toBe(maskSecret('abcdefghijkl'));
    expect(maskSecret('')).toBe('');
  });
});

describe('URLs y esquemas peligrosos', () => {
  it('el parser descarta javascript:, data:, file: y blob: como canal y como logo', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-logo="javascript:alert(1)",A',
      'javascript:alert(1)',
      '#EXTINF:-1 tvg-logo="data:text/html,<script>alert(1)</script>",B',
      'data:text/html,<script>alert(1)</script>',
      '#EXTINF:-1,C',
      'file:///etc/passwd',
      '#EXTINF:-1,D',
      'blob:http://x/1',
      '#EXTINF:-1 tvg-logo="javascript:alert(2)" group-title="<img src=x onerror=alert(1)>",Ok',
      'http://h/ok.m3u8',
    ].join('\n');
    const r = parseM3U(m3u);
    expect(r.channels).toHaveLength(1);
    expect(r.channels[0].url).toBe('http://h/ok.m3u8');
    expect(r.channels[0].logo).toBe('');
    // El grupo queda como texto: se pinta con textContent, nunca como HTML.
    expect(r.channels[0].group).toContain('<img');
  });
  it('isHttpUrl rechaza esquemas no http(s) y hosts con basura', () => {
    expect(isHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isHttpUrl('data:text/plain,hola')).toBe(false);
    expect(isHttpUrl('http://ok.test/a.m3u')).toBe(true);
    expect(isHttpUrl('http://exa mple.test/')).toBe(false);
    expect(isHttpUrl('http://‮e.test/')).toBe(false);
  });
});

describe('Límites del parser', () => {
  it('corta en MAX_CHANNELS e informa', () => {
    const lines: string[] = ['#EXTM3U'];
    const n = MAX_CHANNELS + 50;
    for (let i = 0; i < n; i++) lines.push('http://h/' + i + '.m3u8');
    const r = parseM3U(lines.join('\n'));
    expect(r.channels).toHaveLength(MAX_CHANNELS);
    expect(r.report.ignored).toBe(50);
    expect(r.report.issues.some((x) => x.reason.indexOf('máximo') >= 0)).toBe(true);
  });
  it('líneas gigantes y entradas sin sentido no tardan ni revientan', () => {
    const t0 = Date.now();
    const big = '#EXTINF:-1 ' + 'a="'.repeat(200000) + ',x\nhttp://h/' + 'a'.repeat(100000);
    const r = parseM3U('#EXTM3U\n' + big + '\nhttp://h/ok');
    expect(r.channels.length).toBeLessThanOrEqual(1);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

function baseBackup(): BackupFile {
  return {
    app: 'canal',
    version: 1,
    exportedAt: 1,
    playlists: [
      { id: 'A', name: 'Normal', kind: 'url', sourceUrl: 'http://u:p@h.test/l.m3u?password=zz&x=1', createdAt: 1, updatedAt: 1, channelCount: 1, isDemo: false },
      { id: 'X', name: 'Xt', kind: 'xtream', xtream: { host: 'h.test', username: 'u', password: 'p' }, createdAt: 1, updatedAt: 1, channelCount: 1, isDemo: false },
    ],
    channels: [
      { id: 'A:0', listId: 'A', name: 'a', url: 'http://h/a', tvgId: '', logo: '', group: '', order: 0, key: 'a' },
      { id: 'X:0', listId: 'X', name: 'x', url: 'http://h/live/u/p/1.ts', tvgId: '', logo: '', group: '', order: 0, key: 'x' },
    ],
    favorites: [
      { listId: 'A', url: 'http://h/a', name: 'a', addedAt: 1 },
      { listId: 'X', url: 'http://h/live/u/p/1.ts', name: 'x', addedAt: 1 },
    ],
    recents: [{ listId: 'X', url: 'http://h/live/u/p/1.ts', name: 'x', watchedAt: 1 }],
    settings: { ...DEFAULT_SETTINGS, activeListId: 'X', lastChannel: { listId: 'X', url: 'http://h/live/u/p/1.ts', name: 'x' } },
  };
}

describe('redactBackup (copia sin contraseñas)', () => {
  it('omite listas Xtream con todos sus datos y limpia la URL de origen', () => {
    const orig = baseBackup();
    const { backup, omittedLists } = redactBackup(orig);
    expect(omittedLists).toBe(1);
    expect(backup.playlists.map((p) => p.id)).toEqual(['A']);
    expect(backup.playlists[0].sourceUrl).toBe('http://h.test/l.m3u?x=1');
    expect(backup.channels.map((c) => c.listId)).toEqual(['A']);
    expect(backup.favorites.map((c) => c.listId)).toEqual(['A']);
    expect(backup.recents).toHaveLength(0);
    expect(backup.settings.activeListId).toBe('A');
    expect(backup.settings.lastChannel).toBeNull();
    const json = JSON.stringify(backup);
    expect(json).not.toContain('"password"');
    expect(json).not.toContain('live/u/p');
    expect(json).not.toContain('zz');
    // el original no se muta
    expect(orig.playlists).toHaveLength(2);
    expect(orig.playlists[0].sourceUrl).toContain('password=zz');
  });
  it('stripUrlSecrets conserva el resto de la URL', () => {
    expect(stripUrlSecrets('https://a.b:81/p/q.m3u?id=3&pwd=1')).toBe('https://a.b:81/p/q.m3u?id=3');
  });
});

describe('validateBackup endurecida', () => {
  it('rechaza sourceUrl no http y host Xtream con barras o @', () => {
    const a = baseBackup();
    a.playlists[0].sourceUrl = 'javascript:alert(1)';
    expect(validateBackup(a).ok).toBe(false);
    const b = baseBackup();
    b.playlists[1].xtream = { host: 'evil.test/@x', username: 'u', password: 'p' };
    expect(validateBackup(b).ok).toBe(false);
    expect(validateBackup(baseBackup()).ok).toBe(true);
  });
  it('__proto__ y constructor en el JSON no contaminan ni se copian', () => {
    const raw = JSON.parse(
      JSON.stringify(baseBackup()).replace('"app":"canal"', '"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted2":true}},"app":"canal"'),
    );
    const r = validateBackup(raw);
    expect(r.ok).toBe(true);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(({} as { polluted2?: boolean }).polluted2).toBeUndefined();
    if (r.ok) expect(Object.prototype.hasOwnProperty.call(r.backup, 'constructor')).toBe(false);
    const s = JSON.parse('{"v":1,"t":"url","u":"http://a.test/x.m3u","__proto__":{"x":1},"constructor":"y"}');
    const p = validatePayload(s);
    expect(p && Object.keys(p).sort()).toEqual(['t', 'u', 'v']);
  });
});

describe('payload #cfg hostil', () => {
  it('rechaza esquemas peligrosos y trozos enormes', () => {
    expect(decodePayload(encodePayload({ v: 1, t: 'url', u: 'http://a.test/x.m3u' }))).not.toBeNull();
    expect(validatePayload({ v: 1, t: 'url', u: 'javascript:alert(1)' })).toBeNull();
    expect(validatePayload({ v: 1, t: 'xtream', h: 'a.test/x', u: 'u', p: 'p' })).toBeNull();
    expect(decodePayload('A'.repeat(7000))).toBeNull();
  });
});

describe('Credenciales Xtream', () => {
  it('la URL de importación codifica caracteres peligrosos en usuario y clave', () => {
    const u = buildXtreamUrl({ host: 'h.test:80', username: 'a&b=c', password: 'p#q?r' });
    expect(u).toBe('http://h.test:80/get.php?username=a%26b%3Dc&password=p%23q%3Fr&type=m3u_plus&output=m3u8');
  });
});

describe('F4 · CSP de index.html', () => {
  const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
  const m = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
  const dir = (name: string): string[] => {
    const parts = (m ? m[1] : '').split(';').map((x) => x.trim());
    for (const p of parts) if (p.split(/\s+/)[0] === name) return p.split(/\s+/).slice(1);
    return [];
  };
  it('img-src y connect-src no admiten data: ni blob:', () => {
    expect(m).not.toBeNull();
    expect(dir('img-src')).toEqual(['*']);
    expect(dir('connect-src')).toEqual(['*']);
  });
  it('hls.js sigue pudiendo usar blob: para el MediaSource y el worker', () => {
    expect(dir('media-src')).toContain('blob:');
    expect(dir('worker-src')).toContain('blob:');
  });
});
