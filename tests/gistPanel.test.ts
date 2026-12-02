import { describe, expect, it } from 'vitest';
import {
  GIST_FILE,
  GITHUB_API,
  assertGithubApi,
  blankList,
  buildConfigText,
  canonicalText,
  deviceSetupLink,
  emptyDraft,
  forgetCredentials,
  generateRef,
  hasConflict,
  isPanelRoute,
  isPlausibleToken,
  isXtreamHost,
  listProblems,
  loadCredentials,
  loadGist,
  parseConfigText,
  parseGistId,
  rawGistUrl,
  saveCredentials,
  saveGist,
} from '../src/gistPanel';
import type { DraftConfig, DraftList, HttpRequest, HttpResponse, Transport } from '../src/gistPanel';
import { parseRemoteConfig } from '../src/remoteConfig';
import { parseAnyLink } from '../src/qrPayload';

const ID = '599e0db18f89119a80a84f1966fed281';
const DEV = 'KZ2P-SCYE';
const REAL_JSON = '{"canal":1,"devices":{"KZ2P-SCYE":{"label":"Tele del salón","lists":[]}}}';

function mem(): { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void; data: { [k: string]: string } } {
  const data: { [k: string]: string } = {};
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v;
    },
    removeItem: (k) => {
      delete data[k];
    },
  };
}

function xt(ref = 'x1'): DraftList {
  return { ...blankList('xtream', ref), name: 'Xtream demo', host: 'http://demo.example.com:8080', username: 'demo', password: 'demo' };
}
function m3u(ref = 'm1'): DraftList {
  return { ...blankList('url', ref), name: 'Casa', url: 'https://example.com/casa.m3u' };
}
function draftWith(lists: DraftList[], id = DEV, label = 'Salón'): DraftConfig {
  const d = emptyDraft();
  d.devices.push({ id, label, lists, extra: Object.create(null) });
  return d;
}

describe('remoteConfig acepta "label" por aparato', () => {
  it('el JSON real del Gist es válido y la clave label se ignora', () => {
    const r = parseRemoteConfig(REAL_JSON, DEV);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.hasSection).toBe(true);
      expect(r.lists).toEqual([]);
    }
  });
  it('label junto a listas no estorba', () => {
    const t = JSON.stringify({ canal: 1, devices: { [DEV]: { label: 'Salón', lists: [{ ref: 'a', name: 'A', type: 'url', url: 'https://e.com/a.m3u' }] } } });
    const r = parseRemoteConfig(t, DEV);
    expect(r.ok && r.lists.length).toBe(1);
  });
});

describe('parseGistId', () => {
  it('acepta el id y las distintas URL', () => {
    expect(parseGistId(ID)).toEqual({ id: ID, user: null });
    expect(parseGistId('  ' + ID.toUpperCase() + ' ')).toEqual({ id: ID, user: null });
    expect(parseGistId('https://gist.github.com/adriamorenogirones-ai/' + ID)).toEqual({ id: ID, user: 'adriamorenogirones-ai' });
    expect(parseGistId('https://gist.github.com/adriamorenogirones-ai/' + ID + '#file-tinta-tv-json')).toEqual({ id: ID, user: 'adriamorenogirones-ai' });
    expect(parseGistId('gist.github.com/' + ID)).toEqual({ id: ID, user: null });
    expect(parseGistId('https://gist.githubusercontent.com/u1/' + ID + '/raw/tinta-tv.json')).toEqual({ id: ID, user: 'u1' });
    expect(parseGistId('https://api.github.com/gists/' + ID)).toEqual({ id: ID, user: null });
  });
  it('rechaza lo que no es un Gist', () => {
    expect(parseGistId('')).toBeNull();
    expect(parseGistId('hola')).toBeNull();
    expect(parseGistId('https://evil.com/u/' + ID)).toBeNull();
    expect(parseGistId('https://gist.github.com.evil.com/u/' + ID)).toBeNull();
    expect(parseGistId('https://github.com/u/repo')).toBeNull();
    expect(parseGistId('abc123')).toBeNull();
  });
});

describe('ruta, token y enlaces', () => {
  it('isPanelRoute', () => {
    expect(isPanelRoute('#panel', '')).toBe(true);
    expect(isPanelRoute('', '?panel')).toBe(true);
    expect(isPanelRoute('', '?a=1&panel')).toBe(true);
    expect(isPanelRoute('', '')).toBe(false);
    expect(isPanelRoute('#panelx', '')).toBe(false);
    expect(isPanelRoute('#cfg=abc', '?panel')).toBe(false);
  });
  it('token verosímil', () => {
    expect(isPlausibleToken('ghp_' + 'a'.repeat(36))).toBe(true);
    expect(isPlausibleToken(' ghp_' + 'a'.repeat(20) + '\n')).toBe(true);
    expect(isPlausibleToken('corto')).toBe(false);
    expect(isPlausibleToken('ghp_ñ' + 'a'.repeat(30))).toBe(false);
  });
  it('url raw y enlace de aparato (v2 remote, solo https)', () => {
    const raw = rawGistUrl('adriamorenogirones-ai', ID);
    expect(raw).toBe('https://gist.githubusercontent.com/adriamorenogirones-ai/' + ID + '/raw/tinta-tv.json');
    const link = deviceSetupLink('https://adriamorenogirones-ai.github.io/tinta-tv/', raw, 'Tele del salón');
    expect(link).toContain('https://adriamorenogirones-ai.github.io/tinta-tv/#cfg=');
    const p = parseAnyLink(link as string);
    expect(p).toEqual({ v: 2, a: 'remote', ru: raw, n: 'Tele del salón' });
    expect(parseAnyLink(deviceSetupLink('https://x.io/', 'http://x.com/a.json') as string)).toBeNull();
  });
  it('el token solo puede ir a api.github.com', () => {
    expect(() => assertGithubApi(GITHUB_API + '/gists/' + ID)).not.toThrow();
    expect(() => assertGithubApi('https://evil.com/gists/' + ID)).toThrow();
    expect(() => assertGithubApi('https://api.github.com.evil.com/gists')).toThrow();
    expect(() => assertGithubApi('https://api.github.com@evil.com/gists')).toThrow();
    expect(() => assertGithubApi('http://api.github.com/gists')).toThrow();
  });
});

describe('credenciales en localStorage', () => {
  it('guarda, lee, olvida y tolera fallos', () => {
    const s = mem();
    const c = { token: 'ghp_' + 'b'.repeat(36), gistId: ID };
    expect(loadCredentials(s)).toBeNull();
    expect(saveCredentials(c, s)).toBe(true);
    expect(loadCredentials(s)).toEqual(c);
    forgetCredentials(s);
    expect(loadCredentials(s)).toBeNull();
    expect(saveCredentials(c, null)).toBe(false);
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); }, removeItem: () => { throw new Error('x'); } };
    expect(loadCredentials(broken)).toBeNull();
    expect(saveCredentials(c, broken)).toBe(false);
    expect(() => forgetCredentials(broken)).not.toThrow();
    s.setItem('canal.panel.creds.v1', '{"token":"x","gistId":"y"}');
    expect(loadCredentials(s)).toBeNull();
  });
});

describe('parseConfigText', () => {
  it('lee el JSON real con su label', () => {
    const r = parseConfigText(REAL_JSON);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.draft.devices).toHaveLength(1);
      expect(r.draft.devices[0].id).toBe(DEV);
      expect(r.draft.devices[0].label).toBe('Tele del salón');
      expect(r.draft.devices[0].lists).toEqual([]);
    }
  });
  it('archivo vacío o inexistente = configuración vacía', () => {
    expect(parseConfigText(null)).toEqual({ ok: true, draft: emptyDraft() });
    expect(parseConfigText('  ')).toEqual({ ok: true, draft: emptyDraft() });
  });
  it('errores claros, sin perder datos en silencio', () => {
    expect(parseConfigText('{no json').ok).toBe(false);
    expect(parseConfigText('[]').ok).toBe(false);
    expect(parseConfigText('{"canal":2,"devices":{}}').ok).toBe(false);
    const bad = parseConfigText(JSON.stringify({ canal: 1, devices: { [DEV]: { lists: [{ ref: 'a', name: 'A', type: 'url', url: 'ftp://x' }] } } }));
    expect(bad.ok).toBe(false);
  });
  it('conserva claves desconocidas al volver a construir', () => {
    const text = JSON.stringify({ canal: 1, nota: 'hola', devices: { [DEV]: { label: 'S', extra: 7, lists: [] }, 'RARO': { lists: [] }, '*': { lists: [] } } });
    const r = parseConfigText(text);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const b = buildConfigText(r.draft);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    const o = JSON.parse(b.text);
    expect(o.nota).toBe('hola');
    expect(o.devices[DEV].extra).toBe(7);
    expect(o.devices.RARO).toEqual({ lists: [] });
    expect(Object.keys(o.devices)).toContain('*');
  });
});

describe('buildConfigText', () => {
  it('genera JSON formateado que los aparatos aceptan', () => {
    const d = draftWith([m3u(), xt()]);
    d.devices.push({ id: '*', label: '', lists: [{ ...m3u('com'), name: 'Común' }], extra: Object.create(null) });
    const b = buildConfigText(d);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(b.text.endsWith('\n')).toBe(true);
    expect(b.text).toContain('\n  "devices"');
    const o = JSON.parse(b.text);
    expect(o.canal).toBe(1);
    expect(o.devices[DEV].label).toBe('Salón');
    expect(o.devices[DEV].lists[1]).toEqual({ ref: 'x1', name: 'Xtream demo', type: 'xtream', host: 'http://demo.example.com:8080', username: 'demo', password: 'demo' });
    const r = parseRemoteConfig(b.text, DEV);
    expect(r.ok && r.lists.map((l) => l.ref)).toEqual(['com', 'm1', 'x1']);
    // ida y vuelta
    const back = parseConfigText(b.text);
    expect(back.ok).toBe(true);
    if (back.ok) {
      const again = buildConfigText(back.draft);
      expect(again.ok && again.text).toBe(b.text);
    }
  });
  it('rechaza lo que un aparato rechazaría', () => {
    const bad = (l: DraftList): boolean => !buildConfigText(draftWith([l])).ok;
    expect(bad({ ...m3u(), url: 'ftp://x.com/a' })).toBe(true);
    expect(bad({ ...m3u(), url: 'https://user:pw@x.com/a.m3u' })).toBe(true);
    expect(bad({ ...m3u(), name: ' ' })).toBe(true);
    expect(bad({ ...m3u(), ref: 'con espacio' })).toBe(true);
    expect(bad({ ...xt(), password: '' })).toBe(true);
    expect(bad({ ...xt(), host: 'srv.com/ruta' })).toBe(true);
    expect(bad({ ...xt(), host: '' })).toBe(true);
    expect(bad(m3u())).toBe(false);
  });
  it('valida aparatos: código, repetidos, etiqueta, máximo de listas y refs repetidas', () => {
    expect(buildConfigText(draftWith([], 'ABC')).ok).toBe(false);
    const dup = draftWith([]);
    dup.devices.push({ id: 'kz2p-scye', label: '', lists: [], extra: Object.create(null) });
    expect(buildConfigText(dup).ok).toBe(false);
    expect(buildConfigText(draftWith([], DEV, 'x'.repeat(41))).ok).toBe(false);
    const many: DraftList[] = [];
    for (let i = 0; i < 11; i++) many.push(m3u('r' + i));
    expect(buildConfigText(draftWith(many)).ok).toBe(false);
    expect(buildConfigText(draftWith([m3u('a'), m3u('a')])).ok).toBe(false);
    const comb = draftWith([m3u('a'), m3u('b'), m3u('c'), m3u('d'), m3u('e'), m3u('f')]);
    comb.devices.push({ id: '*', label: '', lists: [m3u('g'), m3u('h'), m3u('i'), m3u('j'), m3u('k')], extra: Object.create(null) });
    const r = buildConfigText(comb);
    expect(r.ok).toBe(false);
  });
  it('un aparato sin listas es válido (borra las gestionadas)', () => {
    const b = buildConfigText(draftWith([]));
    expect(b.ok && JSON.parse(b.text).devices[DEV].lists).toEqual([]);
  });
  it('grupos ocultos y contraseñas con espacios', () => {
    const l = { ...xt(), password: ' p ', groupsHidden: ['Adultos'] };
    const b = buildConfigText(draftWith([l]));
    expect(b.ok).toBe(true);
    if (b.ok) {
      const o = JSON.parse(b.text).devices[DEV].lists[0];
      expect(o.password).toBe('p');
      expect(o.groupsHidden).toEqual(['Adultos']);
    }
  });
});

describe('utilidades de listas', () => {
  it('isXtreamHost y listProblems', () => {
    expect(isXtreamHost('srv.com:8080')).toBe(true);
    expect(isXtreamHost('https://srv.com')).toBe(true);
    expect(isXtreamHost('http://srv.com:8080/')).toBe(true);
    expect(isXtreamHost('srv.com/x')).toBe(false);
    expect(isXtreamHost('a b')).toBe(false);
    expect(listProblems(m3u())).toEqual([]);
    expect(listProblems(blankList('xtream', 'a')).length).toBeGreaterThan(2);
  });
  it('generateRef es estable, válido y único', () => {
    expect(generateRef('Mi Lista Ñandú!', [])).toBe('mi-lista-nandu');
    expect(generateRef('', [])).toBe('lista');
    expect(generateRef('Casa', ['casa'])).toBe('casa-2');
    expect(generateRef('Casa', ['casa', 'casa-2'])).toBe('casa-3');
    expect(/^[A-Za-z0-9._-]{1,40}$/.test(generateRef('x'.repeat(100), []))).toBe(true);
  });
});

describe('conflictos', () => {
  it('ignora formato, detecta contenido', () => {
    expect(hasConflict(REAL_JSON, JSON.stringify(JSON.parse(REAL_JSON), null, 2) + '\n')).toBe(false);
    expect(hasConflict(REAL_JSON, REAL_JSON.replace('salón', 'sala'))).toBe(true);
    expect(hasConflict(null, '')).toBe(false);
    expect(hasConflict(null, '{"canal":1}')).toBe(true);
    expect(canonicalText('no json ')).toBe('no json');
  });
});

/* ───────── Cliente de la API con transporte simulado ───────── */

function res(status: number, body: unknown, headers: { [k: string]: string } = {}): HttpResponse {
  return { status, headers, body: typeof body === 'string' ? body : JSON.stringify(body) };
}
function fake(handler: (req: HttpRequest) => HttpResponse | Promise<HttpResponse>): Transport & { calls: HttpRequest[] } {
  const calls: HttpRequest[] = [];
  const t = ((req: HttpRequest) => {
    calls.push(req);
    return Promise.resolve(handler(req));
  }) as Transport & { calls: HttpRequest[] };
  t.calls = calls;
  return t;
}
const gistBody = (content: string | null, extra: object = {}): object => ({
  id: ID,
  owner: { login: 'adriamorenogirones-ai' },
  updated_at: '2026-12-02T10:00:00Z',
  files: content === null ? {} : { [GIST_FILE]: { content, truncated: false } },
  ...extra,
});
const TOKEN = 'ghp_' + 'c'.repeat(36);

describe('loadGist', () => {
  it('lee el archivo y envía el token solo a api.github.com', async () => {
    const t = fake(() => res(200, gistBody(REAL_JSON), { 'x-oauth-scopes': 'gist' }));
    const r = await loadGist(t, TOKEN, ID);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.owner).toBe('adriamorenogirones-ai');
      expect(r.value.fileText).toBe(REAL_JSON);
      expect(r.value.scopes).toEqual(['gist']);
    }
    expect(t.calls[0].url).toBe('https://api.github.com/gists/' + ID);
    expect(t.calls[0].method).toBe('GET');
    expect(t.calls[0].headers.Authorization).toBe('Bearer ' + TOKEN);
  });
  it('archivo ausente = null; sin cabecera de permisos se acepta', async () => {
    const r = await loadGist(fake(() => res(200, gistBody(null))), TOKEN, ID);
    expect(r.ok && r.value.fileText).toBeNull();
  });
  it('errores en castellano', async () => {
    const e = async (r: HttpResponse): Promise<{ kind: string; error: string }> => {
      const out = await loadGist(fake(() => r), TOKEN, ID);
      if (out.ok) throw new Error('debía fallar');
      return out;
    };
    expect((await e(res(401, { message: 'Bad credentials' }))).kind).toBe('auth');
    expect((await e(res(404, { message: 'Not Found' }))).kind).toBe('notfound');
    expect((await e(res(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600) }))).kind).toBe('rate');
    expect((await e(res(429, {}))).kind).toBe('rate');
    expect((await e(res(200, gistBody(REAL_JSON), { 'x-oauth-scopes': 'repo, read:user' }))).kind).toBe('scope');
    // Token fine-grained: cabecera vacía → no se rechaza al leer (el permiso se comprueba al guardar).
    const fg = await loadGist(fake(() => res(200, gistBody(REAL_JSON), { 'x-oauth-scopes': '' })), 'github_pat_x', '0123456789abcdef0123456789abcdef');
    expect(fg.ok).toBe(true);
    expect((await e(res(500, 'x'))).kind).toBe('other');
    expect((await e(res(200, 'no json'))).kind).toBe('format');
    expect((await e(res(200, gistBody(REAL_JSON, { owner: null })))).kind).toBe('format');
    expect((await e(res(200, { ...gistBody(null), files: { [GIST_FILE]: { truncated: true, content: 'x' } } }))).kind).toBe('format');
    const net = await loadGist(() => Promise.reject(new Error('fail')), TOKEN, ID);
    expect(net.ok).toBe(false);
    if (!net.ok) {
      expect(net.kind).toBe('network');
      expect(net.error).toContain('conexión');
    }
    const thrown = await loadGist(() => { throw new Error('sync'); }, TOKEN, ID);
    expect(!thrown.ok && thrown.kind).toBe('network');
  });
});

describe('saveGist', () => {
  it('PATCH solo del archivo tinta-tv.json', async () => {
    const t = fake(() => res(200, { updated_at: 'x' }));
    const r = await saveGist(t, TOKEN, ID, '{"canal":1}\n');
    expect(r.ok).toBe(true);
    expect(t.calls[0].method).toBe('PATCH');
    expect(t.calls[0].url).toBe('https://api.github.com/gists/' + ID);
    expect(JSON.parse(t.calls[0].body as string)).toEqual({ files: { [GIST_FILE]: { content: '{"canal":1}\n' } } });
  });
  it('errores al guardar', async () => {
    const kind = async (r: HttpResponse): Promise<string> => {
      const out = await saveGist(fake(() => r), TOKEN, ID, 'x');
      return out.ok ? 'ok' : out.kind;
    };
    expect(await kind(res(401, {}))).toBe('auth');
    expect(await kind(res(403, {}))).toBe('scope');
    expect(await kind(res(404, {}))).toBe('scope');
    expect(await kind(res(422, { message: 'Validation Failed' }))).toBe('other');
    expect(await kind(res(403, {}, { 'x-ratelimit-remaining': '0' }))).toBe('rate');
  });
});

describe('contraseña del archivo en enlaces y credenciales', () => {
  it('el enlace de aparato lleva la contraseña solo si se pide, en el fragmento', () => {
    const raw = rawGistUrl('adriamorenogirones-ai', ID);
    const sin = deviceSetupLink('https://x.io/app/', raw, 'Salón') as string;
    expect(parseAnyLink(sin)).toEqual({ v: 2, a: 'remote', ru: raw, n: 'Salón' });
    const con = deviceSetupLink('https://x.io/app/', raw, 'Salón', 'clave-de-prueba-1') as string;
    expect(con.indexOf('#cfg=')).toBeGreaterThan(0);
    expect(con.split('#')[0]).not.toContain('clave');
    expect(parseAnyLink(con)).toEqual({ v: 2, a: 'remote', ru: raw, n: 'Salón', rp: 'clave-de-prueba-1' });
  });
  it('credenciales: la contraseña solo se guarda si viene en el objeto', () => {
    const s = mem();
    const base = { token: 'ghp_' + 'b'.repeat(36), gistId: ID };
    saveCredentials(base, s);
    expect(loadCredentials(s)).toEqual(base);
    expect(s.getItem('canal.panel.creds.v1')).not.toContain('password');
    saveCredentials({ ...base, password: 'clave-de-prueba-1' }, s);
    expect(loadCredentials(s)).toEqual({ ...base, password: 'clave-de-prueba-1' });
  });
});
