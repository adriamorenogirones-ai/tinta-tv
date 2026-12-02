import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  alternativesFor,
  getImportReport,
  importDemo,
  importFromFile,
  importFromText,
  importFromUrl,
  importFromXtream,
  refreshList,
  buildXtreamUrl,
  decodeBytes,
  fetchText,
  isMixedContent,
  looksLikeHtml,
  normalizeCloudUrl,
  parseXtreamUrl,
  prepareUrl,
} from '../src/importers';
import { DEMO_M3U, DEMO_URL, ensureDemoFallback } from '../src/demo';
import { clearAll, getChannels, getPlaylists, setFavorite, getFavorites } from '../src/db';
import { parseM3U } from '../src/parser';
import { isImportError } from '../src/types';
import type { ImportErrorKind } from '../src/types';

const KINDS: ImportErrorKind[] = ['cors', 'timeout', 'http', 'drive-html', 'not-m3u', 'empty', 'mixed-content', 'offline', 'limit', 'invalid-url'];

function resp(body: string | Uint8Array, init: { status?: number; url?: string; headers?: Record<string, string> } = {}) {
  const status = init.status === undefined ? 200 : init.status;
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  const headers = init.headers || {};
  return {
    ok: status >= 200 && status < 300,
    status,
    url: init.url || '',
    headers: { get: (k: string) => (headers[k.toLowerCase()] === undefined ? null : headers[k.toLowerCase()]) },
    arrayBuffer: () => Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
  };
}

async function kindOf(p: Promise<unknown>): Promise<{ kind: string; message: string; status?: number }> {
  try {
    await p;
  } catch (e) {
    if (isImportError(e)) return { kind: e.kind, message: e.message, status: e.status };
    throw e;
  }
  throw new Error('no ha fallado');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('normalizeCloudUrl', () => {
  it('Dropbox: dl=0 y sin dl pasan a dl=1', () => {
    expect(normalizeCloudUrl('https://www.dropbox.com/s/abc123/lista.m3u?dl=0')).toBe('https://www.dropbox.com/s/abc123/lista.m3u?dl=1');
    expect(normalizeCloudUrl('https://www.dropbox.com/s/abc123/lista.m3u')).toBe('https://www.dropbox.com/s/abc123/lista.m3u?dl=1');
    expect(normalizeCloudUrl('https://dropbox.com/s/abc/l.m3u?raw=1')).toBe('https://www.dropbox.com/s/abc/l.m3u?dl=1');
  });
  it('Dropbox /scl/ conserva rlkey y reemplaza dl=0 en su sitio', () => {
    const u = 'https://www.dropbox.com/scl/fi/xyz/lista.m3u?rlkey=KEY123&st=abc&dl=0';
    expect(normalizeCloudUrl(u)).toBe('https://www.dropbox.com/scl/fi/xyz/lista.m3u?rlkey=KEY123&st=abc&dl=1');
    expect(normalizeCloudUrl('https://www.dropbox.com/scl/fi/xyz/l.m3u?rlkey=K')).toBe('https://www.dropbox.com/scl/fi/xyz/l.m3u?rlkey=K&dl=1');
  });
  it('GitHub blob → raw.githubusercontent.com', () => {
    expect(normalizeCloudUrl('https://github.com/user/repo/blob/main/listas/es.m3u')).toBe('https://raw.githubusercontent.com/user/repo/main/listas/es.m3u');
    expect(normalizeCloudUrl('https://github.com/user/repo/blob/main/es.m3u?raw=true')).toBe('https://raw.githubusercontent.com/user/repo/main/es.m3u');
    expect(normalizeCloudUrl('https://github.com/user/repo')).toBe('https://github.com/user/repo');
  });
  it('Gist → raw', () => {
    expect(normalizeCloudUrl('https://gist.github.com/user/abcdef123')).toBe('https://gist.githubusercontent.com/user/abcdef123/raw');
  });
  it('Drive: view, open?id= y uc?id= → uc?export=download', () => {
    const want = 'https://drive.google.com/uc?export=download&id=1AbC_dEf-9';
    expect(normalizeCloudUrl('https://drive.google.com/file/d/1AbC_dEf-9/view?usp=sharing')).toBe(want);
    expect(normalizeCloudUrl('https://drive.google.com/open?id=1AbC_dEf-9')).toBe(want);
    expect(normalizeCloudUrl('https://drive.google.com/uc?id=1AbC_dEf-9&export=view')).toBe(want);
    expect(normalizeCloudUrl('https://drive.google.com/file/u/0/d/1AbC_dEf-9/edit')).toBe(want);
  });
  it('otras URLs no se tocan; sin esquema se añade https', () => {
    expect(normalizeCloudUrl('  https://ejemplo.com/a.m3u ')).toBe('https://ejemplo.com/a.m3u');
    expect(normalizeCloudUrl('ejemplo.com/a.m3u')).toBe('https://ejemplo.com/a.m3u');
    expect(normalizeCloudUrl('http://ejemplo.com/a.m3u')).toBe('http://ejemplo.com/a.m3u');
  });
});

describe('prepareUrl', () => {
  it('rechaza vacío y basura con invalid-url', () => {
    for (const bad of ['', '   ', 'hola mundo', 'ftp://x.com/a']) {
      try {
        prepareUrl(bad);
        throw new Error('debía fallar: ' + bad);
      } catch (e) {
        expect(isImportError(e) && e.kind).toBe('invalid-url');
      }
    }
  });
});

describe('isMixedContent', () => {
  it('solo https → http remoto', () => {
    expect(isMixedContent('http://a.com/x.m3u', 'https:')).toBe(true);
    expect(isMixedContent('https://a.com/x.m3u', 'https:')).toBe(false);
    expect(isMixedContent('http://a.com/x.m3u', 'http:')).toBe(false);
    expect(isMixedContent('http://localhost:8080/x.m3u', 'https:')).toBe(false);
    expect(isMixedContent('http://127.0.0.1/x.m3u', 'https:')).toBe(false);
  });
});

describe('Xtream', () => {
  it('URL exacta con http por defecto', () => {
    expect(buildXtreamUrl({ host: 'srv.tv:8080', username: 'u', password: 'p' })).toBe(
      'http://srv.tv:8080/get.php?username=u&password=p&type=m3u_plus&output=m3u8',
    );
    expect(buildXtreamUrl({ host: 'srv.tv:8080', username: 'u', password: 'p' }, 'ts')).toContain('output=ts');
  });
  it('limpia esquema, barras, ruta y respeta https', () => {
    expect(buildXtreamUrl({ host: ' http://srv.tv:80/c/ ', username: 'u', password: 'p' })).toBe('http://srv.tv:80/get.php?username=u&password=p&type=m3u_plus&output=m3u8');
    expect(buildXtreamUrl({ host: 'HTTPS://srv.tv/', username: 'u', password: 'p' })).toBe('https://srv.tv/get.php?username=u&password=p&type=m3u_plus&output=m3u8');
    expect(buildXtreamUrl({ host: '192.168.1.5:25461', username: 'u', password: 'p' })).toContain('http://192.168.1.5:25461/get.php');
  });
  it('codifica usuario y contraseña', () => {
    const u = buildXtreamUrl({ host: 'srv.tv', username: 'a b&c', password: 'p/ñ=#' });
    expect(u).toBe('http://srv.tv/get.php?username=a%20b%26c&password=p%2F%C3%B1%3D%23&type=m3u_plus&output=m3u8');
    expect(parseXtreamUrl(u)).toEqual({ host: 'srv.tv', username: 'a b&c', password: 'p/ñ=#' });
  });
  it('rechaza datos incompletos o raros', () => {
    for (const c of [
      { host: '', username: 'u', password: 'p' },
      { host: 'srv tv', username: 'u', password: 'p' },
      { host: 'srv.tv', username: '', password: 'p' },
      { host: 'srv.tv', username: 'u', password: '' },
      { host: 'a@b.tv', username: 'u', password: 'p' },
    ]) {
      try {
        buildXtreamUrl(c);
        throw new Error('debía fallar');
      } catch (e) {
        expect(isImportError(e) && e.kind).toBe('invalid-url');
      }
    }
  });
  it('parseXtreamUrl inverso (ida y vuelta) y null si no es get.php', () => {
    const creds = { host: 'https://srv.tv:8443', username: 'user', password: 'pass' };
    expect(parseXtreamUrl(buildXtreamUrl(creds))).toEqual(creds);
    expect(parseXtreamUrl('http://srv.tv/get.php?username=u&password=p&type=m3u&output=m3u8')).toEqual({ host: 'srv.tv', username: 'u', password: 'p' });
    expect(parseXtreamUrl('http://srv.tv/lista.m3u?username=u&password=p')).toBeNull();
    expect(parseXtreamUrl('http://srv.tv/get.php?username=u')).toBeNull();
    expect(parseXtreamUrl('texto')).toBeNull();
  });
});

describe('decodeBytes', () => {
  const utf8 = new TextEncoder().encode('Canal Español ñ € 😀');
  it('UTF-8 con y sin TextDecoder', () => {
    expect(decodeBytes(utf8)).toBe('Canal Español ñ € 😀');
    expect(decodeBytes(utf8, false)).toBe('Canal Español ñ € 😀');
  });
  it('quita BOM manual y cae a latin1 si no es UTF-8 válido', () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, 0x41]);
    expect(decodeBytes(bom, false)).toBe('A');
    const lat = new Uint8Array([0x45, 0x73, 0x70, 0x61, 0xf1, 0x61]); // "Españ a" en latin1
    expect(decodeBytes(lat)).toBe('España');
    expect(decodeBytes(lat, false)).toBe('España');
  });
});

describe('looksLikeHtml', () => {
  it('distingue HTML de M3U y XMLTV', () => {
    expect(looksLikeHtml('<!DOCTYPE html><html>')).toBe(true);
    expect(looksLikeHtml('\n  <html lang="es">')).toBe(true);
    expect(looksLikeHtml('#EXTM3U\n#EXTINF')).toBe(false);
    expect(looksLikeHtml('<?xml version="1.0"?><tv></tv>')).toBe(false);
  });
});

describe('alternativesFor', () => {
  it('nunca vacío y cors incluye file y text', () => {
    for (const k of KINDS) expect(alternativesFor(k).length).toBeGreaterThan(0);
    expect(alternativesFor('cors')).toEqual(expect.arrayContaining(['file', 'text']));
  });
});

describe('demo embebida', () => {
  it('8-10 canales, todos https y .m3u8, sin errores', () => {
    const r = parseM3U(DEMO_M3U);
    expect(r.channels.length).toBeGreaterThanOrEqual(8);
    expect(r.channels.length).toBeLessThanOrEqual(10);
    expect(r.report.ignored).toBe(0);
    for (const c of r.channels) {
      expect(c.url.indexOf('https://')).toBe(0);
      expect(c.url).toContain('.m3u8');
      expect(c.name).not.toBe('');
    }
  });
});

describe('fetchText (fetch simulado)', () => {
  const M3U = '#EXTM3U\n#EXTINF:-1,Uno\nhttps://a.com/1.m3u8\n';

  it('éxito: devuelve el texto y llama con la URL normalizada', async () => {
    const f = vi.fn(() => Promise.resolve(resp(M3U)));
    vi.stubGlobal('fetch', f);
    const t = await fetchText('https://github.com/u/r/blob/main/a.m3u');
    expect(t).toBe(M3U);
    expect((f.mock.calls[0] as unknown[])[0]).toBe('https://raw.githubusercontent.com/u/r/main/a.m3u');
  });
  it('TypeError de fetch → cors con el texto exacto', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    const e = await kindOf(fetchText('https://a.com/x.m3u'));
    expect(e.kind).toBe('cors');
    expect(e.message).toBe('Tu proveedor bloquea la descarga desde navegador: importa el archivo o pega el texto');
  });
  it('TypeError con navigator.onLine=false → offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('x')));
    expect((await kindOf(fetchText('https://a.com/x.m3u'))).kind).toBe('offline');
  });
  it('HTTP 404 y 500', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(resp('no', { status: 404 })));
    const a = await kindOf(fetchText('https://a.com/x.m3u'));
    expect(a).toMatchObject({ kind: 'http', status: 404 });
    vi.stubGlobal('fetch', () => Promise.resolve(resp('no', { status: 503 })));
    expect(await kindOf(fetchText('https://a.com/x.m3u'))).toMatchObject({ kind: 'http', status: 503 });
  });
  it('HTML de Drive → drive-html con el texto exacto', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(resp('<!DOCTYPE html><html><body>Sign in</body></html>', { url: 'https://accounts.google.com/ServiceLogin' })));
    const e = await kindOf(fetchText('https://drive.google.com/file/d/ABC/view'));
    expect(e.kind).toBe('drive-html');
    expect(e.message).toBe('Ese enlace de Drive no es de descarga directa');
  });
  it('otro HTML → not-m3u', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(resp('<html><body>404</body></html>')));
    expect((await kindOf(fetchText('https://a.com/x.m3u'))).kind).toBe('not-m3u');
  });
  it('vacío → empty', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(resp('  \n ')));
    expect((await kindOf(fetchText('https://a.com/x.m3u'))).kind).toBe('empty');
  });
  it('demasiado grande (content-length) → limit', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(resp(M3U, { headers: { 'content-length': String(70 * 1024 * 1024) } })));
    expect((await kindOf(fetchText('https://a.com/x.m3u'))).kind).toBe('limit');
  });
  it('URL inválida → invalid-url sin llamar a fetch', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    expect((await kindOf(fetchText('nada'))).kind).toBe('invalid-url');
    expect(f).not.toHaveBeenCalled();
  });
  it('offline antes de pedir', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    expect((await kindOf(fetchText('https://a.com/x.m3u'))).kind).toBe('offline');
    expect(f).not.toHaveBeenCalled();
  });
  it('mixed-content: página https + URL http', async () => {
    vi.stubGlobal('location', { protocol: 'https:' });
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    const e = await kindOf(fetchText('http://a.com/x.m3u'));
    expect(e.kind).toBe('mixed-content');
    expect(e.message).toContain('http');
    expect(f).not.toHaveBeenCalled();
  });
  it('timeout si la cabecera nunca llega (ignora el abort)', async () => {
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    expect((await kindOf(fetchText('https://a.com/x.m3u', { timeoutMs: 40 }))).kind).toBe('timeout');
  });
  it('timeout que cubre también el cuerpo', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, status: 200, url: '', headers: { get: () => null }, arrayBuffer: () => new Promise(() => undefined) }));
    expect((await kindOf(fetchText('https://a.com/x.m3u', { timeoutMs: 40 }))).kind).toBe('timeout');
  });
  it('cancelación externa → AbortError (no ImportError)', async () => {
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    const ac = new AbortController();
    const p = fetchText('https://a.com/x.m3u', { timeoutMs: 5000, signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('decodifica latin1 si no es UTF-8', async () => {
    const bytes = new Uint8Array([0x23, 0x45, 0x58, 0x54, 0x4d, 0x33, 0x55, 0x0a, 0x45, 0x73, 0x70, 0x61, 0xf1, 0x61]);
    vi.stubGlobal('fetch', () => Promise.resolve(resp(bytes)));
    expect(await fetchText('https://a.com/x.m3u')).toContain('España');
  });
  it('el mensaje de error nunca incluye credenciales de la URL', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(resp('x', { status: 403 })));
    const e = await kindOf(fetchText('http://srv.tv/get.php?username=SECRETO&password=CLAVE&type=m3u_plus&output=ts'));
    expect(e.message).not.toContain('SECRETO');
    expect(e.message).not.toContain('CLAVE');
  });
});


describe('funciones de alto nivel (base en memoria)', () => {
  const L1 = '#EXTM3U\n#EXTINF:-1 group-title="G",Uno\nhttps://a.com/1.m3u8\n#EXTINF:-1,Dos\nhttps://a.com/2.m3u8\n';
  const L2 = '#EXTM3U\n#EXTINF:-1,Uno\nhttps://a.com/1.m3u8\n#EXTINF:-1,Tres\nhttps://a.com/3.m3u8\n';
  const reset = async () => {
    await clearAll();
  };

  it('importFromText guarda lista y canales; vacío y basura no guardan nada', async () => {
    await reset();
    const r = await importFromText(L1, 'Mi lista');
    expect(r.playlist).toMatchObject({ name: 'Mi lista', kind: 'text', channelCount: 2, isDemo: false });
    expect((await getChannels(r.playlist.id)).length).toBe(2);
    expect((await kindOf(importFromText('   '))).kind).toBe('empty');
    let err: unknown = null;
    try {
      await importFromText('esto no es una lista\nnada de nada');
    } catch (e) {
      err = e;
    }
    expect(isImportError(err) && err.kind).toBe('not-m3u');
    expect(getImportReport(err)).not.toBeNull();
    expect((await getPlaylists()).length).toBe(1);
  });

  it('texto pegado que es una URL se trata como URL', async () => {
    await reset();
    vi.stubGlobal('fetch', () => Promise.resolve(resp(L1)));
    const r = await importFromText('  https://a.com/lista.m3u  ');
    expect(r.playlist.kind).toBe('url');
    expect(r.playlist.sourceUrl).toBe('https://a.com/lista.m3u');
  });

  it('importFromFile usa el nombre sin extensión; archivo vacío falla', async () => {
    await reset();
    const r = await importFromFile(new File([L1], 'canales.m3u8'));
    expect(r.playlist.name).toBe('canales');
    expect(r.playlist.kind).toBe('file');
    expect((await kindOf(importFromFile(new File([''], 'x.m3u')))).kind).toBe('empty');
  });

  it('Xtream: guarda credenciales solo en la lista; get.php pegado como URL también', async () => {
    await reset();
    const f = vi.fn(() => Promise.resolve(resp(L1)));
    vi.stubGlobal('fetch', f);
    const r = await importFromXtream({ host: 'srv.tv:8080', username: 'u', password: 'p' });
    // la API no existe (el servidor falso responde M3U): cae a get.php con HLS
    expect((f.mock.calls[0] as unknown[])[0]).toBe('http://srv.tv:8080/player_api.php?username=u&password=p');
    expect((f.mock.calls[1] as unknown[])[0]).toBe('http://srv.tv:8080/get.php?username=u&password=p&type=m3u_plus&output=m3u8');
    expect(r.playlist.kind).toBe('xtream');
    expect(r.playlist.xtream).toEqual({ host: 'srv.tv:8080', username: 'u', password: 'p' });
    expect(r.playlist.sourceUrl).toBeUndefined();
    const r2 = await importFromUrl('http://srv2.tv/get.php?username=a&password=b&type=m3u_plus&output=ts');
    expect(r2.playlist.kind).toBe('xtream');
    expect(r2.playlist.xtream).toEqual({ host: 'srv2.tv', username: 'a', password: 'b' });
  });

  it('límite de 10 listas antes de descargar', async () => {
    await reset();
    for (let i = 0; i < 10; i++) await importFromText(L1, 'L' + i);
    const f = vi.fn(() => Promise.resolve(resp(L1)));
    vi.stubGlobal('fetch', f);
    expect((await kindOf(importFromUrl('https://a.com/x.m3u'))).kind).toBe('limit');
    expect((await kindOf(importFromText(L1))).kind).toBe('limit');
    expect(f).not.toHaveBeenCalled();
  });

  it('refreshList conserva id, nombre y favoritos; 0 canales no toca nada', async () => {
    await reset();
    vi.stubGlobal('fetch', () => Promise.resolve(resp(L1)));
    const r = await importFromUrl('https://a.com/x.m3u', { name: 'Remota' });
    await setFavorite(r.playlist.id, 'https://a.com/1.m3u8', 'Uno', true);
    vi.stubGlobal('fetch', () => Promise.resolve(resp(L2)));
    const r2 = await refreshList(r.playlist);
    expect(r2.playlist.id).toBe(r.playlist.id);
    expect(r2.playlist.name).toBe('Remota');
    expect(r2.playlist.channelCount).toBe(2);
    const names = (await getChannels(r.playlist.id)).map((c) => c.name);
    expect(names).toEqual(['Uno', 'Tres']);
    expect((await getFavorites(r.playlist.id)).length).toBe(1);
    expect((await getPlaylists()).length).toBe(1);
    vi.stubGlobal('fetch', () => Promise.resolve(resp('#EXTM3U\n')));
    const e = await kindOf(refreshList(r.playlist));
    expect(['empty', 'not-m3u']).toContain(e.kind);
    expect((await getChannels(r.playlist.id)).length).toBe(2);
    const fl = await importFromText(L1, 'Pegada');
    expect((await kindOf(refreshList(fl.playlist))).kind).toBe('invalid-url');
  });

  it('importDemo: remota si funciona, embebida si no, y no duplica', async () => {
    await reset();
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('bloqueado')));
    const a = await importDemo();
    expect(a.usedFallback).toBe(true);
    expect(a.playlist).toMatchObject({ name: 'Demo', isDemo: true, kind: 'demo' });
    expect(a.playlist.channelCount).toBe(parseM3U(DEMO_M3U).channels.length);
    const f = vi.fn(() => Promise.resolve(resp(L1)));
    vi.stubGlobal('fetch', f);
    const b = await importDemo();
    expect((f.mock.calls[0] as unknown[])[0]).toBe(DEMO_URL);
    expect(b.usedFallback).toBe(false);
    expect(b.playlist.id).toBe(a.playlist.id);
    expect(b.playlist.channelCount).toBe(2);
    expect((await getPlaylists()).length).toBe(1);
  });

  it('ensureDemoFallback solo crea la demo si no hay listas', async () => {
    await reset();
    const p = await ensureDemoFallback();
    expect(p && p.isDemo).toBe(true);
    expect(await ensureDemoFallback()).toBeNull();
    expect((await getPlaylists()).length).toBe(1);
  });
});
