import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApiUrl, buildGetPhpUrl, buildLiveUrl, buildXmltvUrl, categoryOrder, chooseExt, convertLiveStreams, isNotApiError, parseAccountInfo, parseCategories } from '../src/xtream';
import type { XtreamTarget } from '../src/xtream';
import { importFromXtream, refreshList } from '../src/importers';
import { clearAll, getChannels, getPlaylists } from '../src/db';
import { isImportError } from '../src/types';

const T: XtreamTarget = { scheme: 'http', hostPort: 'srv.tv:8080', username: 'demo', password: 'demo' };
const NOW = 1_800_000_000;

describe('URLs Xtream', () => {
  it('API, get.php, xmltv y canal', () => {
    expect(buildApiUrl(T)).toBe('http://srv.tv:8080/player_api.php?username=demo&password=demo');
    expect(buildApiUrl(T, 'get_live_streams')).toBe('http://srv.tv:8080/player_api.php?username=demo&password=demo&action=get_live_streams');
    expect(buildGetPhpUrl(T, 'm3u8')).toBe('http://srv.tv:8080/get.php?username=demo&password=demo&type=m3u_plus&output=m3u8');
    expect(buildGetPhpUrl(T, 'ts')).toContain('output=ts');
    expect(buildXmltvUrl(T)).toBe('http://srv.tv:8080/xmltv.php?username=demo&password=demo');
    expect(buildLiveUrl(T, '123', 'm3u8')).toBe('http://srv.tv:8080/live/demo/demo/123.m3u8');
    expect(buildLiveUrl(T, '123', 'ts')).toBe('http://srv.tv:8080/live/demo/demo/123.ts');
  });
  it('https, sin puerto y caracteres especiales codificados', () => {
    const t: XtreamTarget = { scheme: 'https', hostPort: 'srv.tv', username: 'a b&c', password: 'p/ñ=#?' };
    expect(buildLiveUrl(t, '9', 'm3u8')).toBe('https://srv.tv/live/a%20b%26c/p%2F%C3%B1%3D%23%3F/9.m3u8');
    expect(buildApiUrl(t)).toBe('https://srv.tv/player_api.php?username=a%20b%26c&password=p%2F%C3%B1%3D%23%3F');
  });
  it('formato: HLS salvo que solo ofrezca ts', () => {
    expect(chooseExt({ formats: [] })).toBe('m3u8');
    expect(chooseExt({ formats: ['m3u8', 'ts'] })).toBe('m3u8');
    expect(chooseExt({ formats: ['ts'] })).toBe('ts');
    expect(chooseExt({ formats: ['rtmp'] })).toBe('m3u8');
  });
});

describe('parseAccountInfo', () => {
  const ok = (extra: Record<string, unknown> = {}) => ({ user_info: { auth: 1, status: 'Active', exp_date: String(NOW + 1000), allowed_output_formats: ['M3U8', 'ts'], ...extra }, server_info: {} });
  const kindOf = (fn: () => unknown): string => {
    try {
      fn();
    } catch (e) {
      return isImportError(e) ? e.kind + ':' + e.message : isNotApiError(e) ? 'not-api' : 'other';
    }
    return 'ok';
  };
  it('cuenta válida: formatos en minúsculas; exp_date nulo o 0 = sin caducidad', () => {
    expect(parseAccountInfo(ok(), NOW).formats).toEqual(['m3u8', 'ts']);
    expect(parseAccountInfo(ok({ exp_date: null }), NOW).formats.length).toBe(2);
    expect(parseAccountInfo(ok({ exp_date: '0', allowed_output_formats: undefined }), NOW).formats).toEqual([]);
  });
  it('auth 0, caducada, baneada o desactivada', () => {
    expect(kindOf(() => parseAccountInfo({ user_info: { auth: 0 } }, NOW))).toMatch(/^auth:Usuario o contraseña incorrectos/);
    expect(kindOf(() => parseAccountInfo(ok({ auth: '0' }), NOW))).toMatch(/^auth:/);
    expect(kindOf(() => parseAccountInfo(ok({ status: 'Expired' }), NOW))).toMatch(/^auth:La cuenta ha caducado/);
    expect(kindOf(() => parseAccountInfo(ok({ exp_date: String(NOW - 5) }), NOW))).toMatch(/^auth:La cuenta ha caducado/);
    expect(kindOf(() => parseAccountInfo(ok({ status: 'Banned' }), NOW))).toMatch(/^auth:La cuenta está desactivada/);
    expect(kindOf(() => parseAccountInfo(ok({ status: 'Disabled' }), NOW))).toMatch(/^auth:La cuenta está desactivada/);
  });
  it('lo que no es la API se distingue (para caer a get.php)', () => {
    expect(kindOf(() => parseAccountInfo('hola', NOW))).toBe('not-api');
    expect(kindOf(() => parseAccountInfo([], NOW))).toBe('not-api');
    expect(kindOf(() => parseAccountInfo({ foo: 1 }, NOW))).toBe('not-api');
  });
});

describe('conversión de canales', () => {
  const cats = parseCategories([
    { category_id: '1', category_name: 'Deportes' },
    { category_id: 2, category_name: ' Cine, "Estrenos" ' },
    { category_id: '3' },
    'basura',
  ]);
  it('categorías: ids numéricos o texto, entradas rotas ignoradas', () => {
    expect(cats).toEqual({ '1': 'Deportes', '2': 'Cine, "Estrenos"' });
    expect(parseCategories(null)).toEqual({});
  });
  it('mapea nombre, logo, tvg-id, grupo y URL HLS', () => {
    const r = convertLiveStreams(
      [
        { num: 1, name: 'La 1, HD "dir"', stream_id: 101, stream_icon: 'https://x.tv/l.png', epg_channel_id: 'La1.es', category_id: '1' },
        { num: 2, name: 'Sin logo', stream_id: '102', stream_icon: '', epg_channel_id: null, category_id: '99' },
        { num: 3, name: 'Logo malo', stream_id: '103', stream_icon: 'javascript:alert(1)', category_id: 2 },
      ],
      cats,
      T,
      'm3u8',
    );
    expect(r.channels).toEqual([
      { name: 'La 1, HD "dir"', url: 'http://srv.tv:8080/live/demo/demo/101.m3u8', tvgId: 'La1.es', logo: 'https://x.tv/l.png', group: 'Deportes' },
      { name: 'Sin logo', url: 'http://srv.tv:8080/live/demo/demo/102.m3u8', tvgId: '', logo: '', group: '' },
      { name: 'Logo malo', url: 'http://srv.tv:8080/live/demo/demo/103.m3u8', tvgId: '', logo: '', group: 'Cine, "Estrenos"' },
    ]);
    expect(r.report.imported).toBe(3);
  });
  it('ordena por num; sin num conserva el orden original; los sin num van al final', () => {
    const a = convertLiveStreams([{ name: 'B', stream_id: 2, num: 2 }, { name: 'A', stream_id: 1, num: 1 }, { name: 'Z', stream_id: 9 }, { name: 'C', stream_id: 3, num: '3' }], {}, T, 'm3u8');
    expect(a.channels.map((c) => c.name)).toEqual(['A', 'B', 'C', 'Z']);
    const b = convertLiveStreams([{ name: 'B', stream_id: 2 }, { name: 'A', stream_id: 1 }], {}, T, 'm3u8');
    expect(b.channels.map((c) => c.name)).toEqual(['B', 'A']);
  });
  it('ignora entradas sin id válido y repetidas; nombre vacío usa el id; ts', () => {
    const r = convertLiveStreams([{ name: 'X' }, { name: 'Y', stream_id: '../1' }, null, { name: '', stream_id: 5 }, { name: 'dup', stream_id: 5 }], {}, T, 'ts');
    expect(r.channels.length).toBe(1);
    expect(r.channels[0].name).toBe('Canal 5');
    expect(r.channels[0].url.endsWith('/5.ts')).toBe(true);
    expect(r.report.duplicates).toBe(1);
    expect(r.report.ignored).toBe(4);
  });
  it('lo que no es una lista no es la API', () => {
    expect(() => convertLiveStreams({ user_info: {} }, {}, T, 'm3u8')).toThrow();
  });
});

describe('importación Xtream (flujo)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const resp = (body: string, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    url: '',
    headers: { get: () => null },
    arrayBuffer: () => Promise.resolve(new TextEncoder().encode(body).buffer),
  });
  const json = (o: unknown) => resp(JSON.stringify(o));
  const creds = { host: 'srv.tv:8080', username: 'demo', password: 'S3cr3t&Pw' };
  const info = { user_info: { auth: 1, status: 'Active', exp_date: null, allowed_output_formats: ['m3u8', 'ts'] } };
  const streams: Array<Record<string, unknown>> = [
    { num: 2, name: 'Dos', stream_id: 12, category_id: '1' },
    { num: 1, name: 'Uno', stream_id: 11, category_id: '1', epg_channel_id: 'uno.es' },
  ];
  const M3U = '#EXTM3U\n#EXTINF:-1 group-title="G",Canal\nhttp://a.tv/1.m3u8\n';

  function router(handlers: Record<string, () => unknown>) {
    const calls: string[] = [];
    const f = vi.fn((url: string) => {
      calls.push(url);
      for (const k in handlers) if (url.indexOf(k) >= 0) return Promise.resolve(handlers[k]());
      return Promise.resolve(resp('', 404));
    });
    vi.stubGlobal('fetch', f);
    return calls;
  }
  async function failure(p: Promise<unknown>): Promise<{ kind: string; message: string }> {
    try {
      await p;
    } catch (e) {
      if (isImportError(e)) return { kind: e.kind, message: e.message };
      throw e;
    }
    throw new Error('no ha fallado');
  }

  it('usa player_api: cuenta, categorías y canales, ordenados y en HLS', async () => {
    await clearAll();
    const progress: string[] = [];
    const calls = router({
      'action=get_live_categories': () => json([{ category_id: '1', category_name: 'Noticias' }]),
      'action=get_live_streams': () => json(streams),
      'player_api.php': () => json(info),
    });
    const r = await importFromXtream(creds, undefined, { onProgress: (t) => progress.push(t) });
    expect(calls.length).toBe(3);
    expect(calls.some((u) => u.indexOf('get.php') >= 0)).toBe(false);
    const ch = await getChannels(r.playlist.id);
    expect(ch.map((c) => c.name)).toEqual(['Uno', 'Dos']);
    expect(ch[0].url).toBe('http://srv.tv:8080/live/demo/S3cr3t%26Pw/11.m3u8');
    expect(ch[0].group).toBe('Noticias');
    expect(ch[0].tvgId).toBe('uno.es');
    expect(r.playlist.kind).toBe('xtream');
    expect(r.notice).toBeUndefined();
    expect(progress[0]).toBe('Conectando con el servidor…');
    expect(progress.some((t) => t.indexOf('Descargando categorías') === 0)).toBe(true);
    expect(progress.some((t) => t === 'Procesando 2 canales…')).toBe(true);
    expect((await getPlaylists()).length).toBe(1);
  });

  it('servidor que solo ofrece ts: usa .ts y lo avisa; categorías caídas no impiden importar', async () => {
    await clearAll();
    router({
      'action=get_live_categories': () => resp('', 500),
      'action=get_live_streams': () => json(streams),
      'player_api.php': () => json({ user_info: { auth: 1, allowed_output_formats: ['ts'] } }),
    });
    const r = await importFromXtream(creds);
    const ch = await getChannels(r.playlist.id);
    expect(ch[0].url.endsWith('/11.ts')).toBe(true);
    expect(ch[0].group).toBe('');
    expect(r.notice).toMatch(/MPEG-TS/);
  });

  it('credenciales malas, cuenta caducada y desactivada: error auth sin la contraseña y sin tocar get.php', async () => {
    await clearAll();
    for (const [u, re] of [
      [{ user_info: { auth: 0 } }, /incorrectos/],
      [{ user_info: { auth: 1, status: 'Expired' } }, /caducado/],
      [{ user_info: { auth: 1, status: 'Banned' } }, /desactivada/],
    ] as Array<[unknown, RegExp]>) {
      const calls = router({ 'player_api.php': () => json(u) });
      const e = await failure(importFromXtream(creds));
      expect(e.kind).toBe('auth');
      expect(e.message).toMatch(re);
      expect(e.message).not.toContain('S3cr3t');
      expect(calls.length).toBe(1);
    }
    expect((await getPlaylists()).length).toBe(0);
  });

  it('sin API (404 o no JSON): cae a get.php con m3u8 y avisa', async () => {
    await clearAll();
    const calls = router({ 'output=m3u8': () => resp(M3U) });
    const r = await importFromXtream(creds);
    expect(calls[0]).toContain('player_api.php');
    expect(calls[calls.length - 1]).toContain('get.php');
    expect(calls[calls.length - 1]).toContain('output=m3u8');
    expect(r.playlist.channelCount).toBe(1);
    expect(r.notice).toMatch(/lista M3U/);
  });

  it('get.php: si m3u8 falla prueba ts y avisa; si todo falla, error sin contraseña', async () => {
    await clearAll();
    const calls = router({ 'output=ts': () => resp(M3U) });
    const r = await importFromXtream(creds);
    expect(calls[calls.length - 1]).toContain('output=ts');
    expect(r.notice).toMatch(/MPEG-TS/);

    await clearAll();
    router({ 'get.php': () => resp('', 503) });
    const e = await failure(importFromXtream(creds));
    expect(e.kind).toBe('http');
    expect(e.message).not.toContain('S3cr3t');
    expect(e.message).not.toContain('demo');
  });

  it('API bloqueada (403 en todo): mensaje claro, sin credenciales', async () => {
    await clearAll();
    router({ 'player_api.php': () => resp('', 403), 'get.php': () => resp('', 403) });
    const e = await failure(importFromXtream(creds));
    expect(e.kind).toBe('auth');
    expect(e.message).toMatch(/rechaza el acceso/);
    expect(e.message).not.toContain('S3cr3t');
  });

  it('streams HTML o con forma de error: cae a get.php', async () => {
    await clearAll();
    const calls = router({
      'action=get_live_categories': () => json([]),
      'action=get_live_streams': () => json({ error: 'x' }),
      'player_api.php': () => json(info),
      'output=m3u8': () => resp(M3U),
    });
    const r = await importFromXtream(creds);
    expect(r.playlist.channelCount).toBe(1);
    expect(calls.some((u) => u.indexOf('get.php') >= 0)).toBe(true);
  });

  it('sin conexión y servidor caído: error propio, sin contraseña', async () => {
    await clearAll();
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    const e = await failure(importFromXtream(creds));
    expect(['cors', 'offline']).toContain(e.kind);
    expect(e.message).not.toContain('S3cr3t');
  });

  it('respuesta demasiado grande por content-length: error de límite claro', async () => {
    await clearAll();
    const big = { ...json(streams), headers: { get: (k: string) => (k.toLowerCase() === 'content-length' ? String(80 * 1024 * 1024) : null) } };
    router({ 'action=get_live_categories': () => json([]), 'action=get_live_streams': () => big, 'player_api.php': () => json(info) });
    const e = await failure(importFromXtream(creds));
    expect(e.kind).toBe('limit');
    expect(e.message).toMatch(/demasiado grande/);
    expect(e.message).not.toContain('S3cr3t');
  });

  it('timeout de la cuenta: "El servidor no responde"', async () => {
    await clearAll();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    const p = failure(importFromXtream(creds));
    await vi.advanceTimersByTimeAsync(21000);
    const e = await p;
    vi.useRealTimers();
    expect(e.kind).toBe('timeout');
    expect(e.message).toMatch(/El servidor no responde/);
    expect(e.message).not.toContain('S3cr3t');
  });

  it('refreshList de una lista Xtream usa la API y conserva el id', async () => {
    await clearAll();
    router({
      'action=get_live_categories': () => json([]),
      'action=get_live_streams': () => json(streams),
      'player_api.php': () => json(info),
    });
    const first = await importFromXtream(creds);
    router({
      'action=get_live_categories': () => json([]),
      'action=get_live_streams': () => json(streams.concat([{ num: 3, name: 'Tres', stream_id: 13 }])),
      'player_api.php': () => json(info),
    });
    const r = await refreshList(first.playlist);
    expect(r.playlist.id).toBe(first.playlist.id);
    expect(r.playlist.channelCount).toBe(3);
  });

  it('cancelar rechaza con AbortError', async () => {
    await clearAll();
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    const ctrl = new AbortController();
    const p = importFromXtream(creds, undefined, { signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 10);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('orden del proveedor', () => {
  it('los canales van por categoría, en el orden en que el servidor las manda, y dentro por num', () => {
    const json = [{ category_id: '30', category_name: 'TIVIFY' }, { category_id: '2', category_name: 'DEPORTES' }, { category_id: '11', category_name: 'CINE' }];
    const order = categoryOrder(json);
    expect(order).toEqual(['TIVIFY', 'DEPORTES', 'CINE']);
    const streams = [
      { name: 'c', stream_id: 1, num: 1, category_id: '11' },
      { name: 'suelto', stream_id: 5, num: 0, category_id: '99' },
      { name: 'd2', stream_id: 2, num: 9, category_id: '2' },
      { name: 'd1', stream_id: 3, num: 2, category_id: '2' },
      { name: 't', stream_id: 4, num: 7, category_id: '30' },
    ];
    expect(convertLiveStreams(streams, parseCategories(json), T, 'm3u8', order).channels.map((c) => c.name)).toEqual(['t', 'd1', 'd2', 'c', 'suelto']);
    expect(categoryOrder(null)).toEqual([]);
  });
});
