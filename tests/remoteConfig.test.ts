import { describe, expect, it } from 'vitest';
import {
  MAX_REMOTE_BYTES,
  applyOps,
  buildRemoteTemplate,
  checkRemoteUrl,
  describeOps,
  findListFor,
  formatSummary,
  hashText,
  matchTarget,
  parseRemoteConfig,
  planDirected,
  planSync,
  sanitizeStatus,
  summarizeOps,
} from '../src/remoteConfig';
import type { ApplyIO, Op } from '../src/remoteConfig';
import type { DirectedPayload } from '../src/qrPayload';
import type { Playlist, XtreamCreds } from '../src/types';

const ME = 'K7QD-M2XP';

function cfg(devices: unknown, canal: unknown = 1): string {
  return JSON.stringify({ canal, devices });
}
const urlList = (ref: string, name: string, url = 'https://example.com/' + ref + '.m3u') => ({ ref, name, type: 'url', url });
const xtList = (ref: string, name: string, pass = 'p1') => ({ ref, name, type: 'xtream', host: 'srv.com:8080', username: 'user', password: pass });

function pl(id: string, name: string, extra: Partial<Playlist> = {}): Playlist {
  return { id, name, kind: 'url', sourceUrl: 'https://local.example.com/' + id + '.m3u', createdAt: 1, updatedAt: 1, channelCount: 3, isDemo: false, ...extra };
}

/** IO simulado con "base de datos" en memoria. */
function fakeIO(initial: Playlist[], opts: { failUrl?: string; max?: number } = {}): ApplyIO & { db: Playlist[]; calls: string[] } {
  const io = {
    db: initial.map((p) => ({ ...p })),
    calls: [] as string[],
    getLists: () => io.db.map((p) => ({ ...p })),
    importUrl(url: string, name: string): Promise<Playlist> {
      io.calls.push('importUrl ' + url);
      if (opts.failUrl && url === opts.failUrl) return Promise.reject(new Error('El servidor ha respondido con el error 404.'));
      if (io.db.length >= (opts.max || 10)) return Promise.reject(new Error('Has alcanzado el máximo de listas.'));
      const p: Playlist = { id: 'n' + (io.db.length + 1) + url.length, name: name + ' (2)', kind: 'url', sourceUrl: url, createdAt: 2, updatedAt: 2, channelCount: 5, isDemo: false };
      io.db.push(p);
      return Promise.resolve({ ...p });
    },
    importXtream(c: XtreamCreds, name: string): Promise<Playlist> {
      io.calls.push('importXtream ' + c.host);
      const p: Playlist = { id: 'x' + (io.db.length + 1), name, kind: 'xtream', xtream: c, createdAt: 2, updatedAt: 2, channelCount: 5, isDemo: false };
      io.db.push(p);
      return Promise.resolve({ ...p });
    },
    refresh(p: Playlist): Promise<Playlist> {
      io.calls.push('refresh ' + p.id);
      const cur = io.db.find((x) => x.id === p.id);
      return cur ? Promise.resolve({ ...cur, channelCount: 9 }) : Promise.reject(new Error('La lista ya no existe.'));
    },
    save(p: Playlist): Promise<void> {
      io.calls.push('save ' + p.id);
      const i = io.db.findIndex((x) => x.id === p.id);
      if (i >= 0) io.db[i] = { ...p };
      else io.db.push({ ...p });
      return Promise.resolve();
    },
    remove(id: string): Promise<void> {
      io.calls.push('remove ' + id);
      io.db = io.db.filter((x) => x.id !== id);
      return Promise.resolve();
    },
    reload(): Promise<void> {
      io.calls.push('reload');
      return Promise.resolve();
    },
  };
  return io;
}

/** Simula una sincronización completa: parsea, planifica y aplica sobre el IO. */
async function sync(io: ReturnType<typeof fakeIO>, text: string): Promise<{ ops: Op[]; failed: string[] }> {
  const parsed = parseRemoteConfig(text, ME);
  if (!parsed.ok) throw new Error(parsed.error);
  const plan = planSync(io.getLists(), parsed.lists);
  const r = await applyOps(plan.ops, io);
  return { ops: plan.ops, failed: r.failed };
}

describe('parseRemoteConfig: validación', () => {
  it('acepta el formato documentado y aplica "*" + sección del aparato (gana el aparato)', () => {
    const r = parseRemoteConfig(
      cfg({ '*': { lists: [urlList('a', 'Común'), urlList('b', 'Otra')] }, [ME]: { lists: [urlList('b', 'Mía'), xtList('c', 'X', 'secreto')] }, 'ZZZZ-2222': { lists: [urlList('z', 'Otro aparato')] } }),
      ME,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.hasSection).toBe(true);
    expect(r.lists.map((l) => l.ref + ':' + l.name)).toEqual(['a:Común', 'b:Mía', 'c:X']);
  });

  it('sin sección propia ni "*": hasSection=false (no se cambia nada)', () => {
    const r = parseRemoteConfig(cfg({ 'ZZZZ-2222': { lists: [] } }), ME);
    expect(r).toEqual({ ok: true, hasSection: false, lists: [] });
  });

  it('la plantilla generada es válida para este aparato', () => {
    const r = parseRemoteConfig(buildRemoteTemplate(ME), ME);
    expect(r.ok && r.lists.length).toBe(2);
  });

  it('rechaza lo que no es JSON, la versión errónea y estructuras raras', () => {
    expect(parseRemoteConfig('', ME).ok).toBe(false);
    expect(parseRemoteConfig('<html>', ME).ok).toBe(false);
    expect(parseRemoteConfig('{"canal":1,', ME).ok).toBe(false);
    expect(parseRemoteConfig('[]', ME).ok).toBe(false);
    expect(parseRemoteConfig(cfg({}, 2), ME).ok).toBe(false);
    expect(parseRemoteConfig(cfg({}, '1'), ME).ok).toBe(false);
    expect(parseRemoteConfig('{"devices":{}}', ME).ok).toBe(false);
    expect(parseRemoteConfig('{"canal":1}', ME).ok).toBe(false);
    expect(parseRemoteConfig('{"canal":1,"devices":[]}', ME).ok).toBe(false);
    expect(parseRemoteConfig(cfg({ [ME]: 'x' }), ME).ok).toBe(false);
    expect(parseRemoteConfig(cfg({ [ME]: { lists: {} } }), ME).ok).toBe(false);
    expect(parseRemoteConfig(cfg({}), 'malo').ok).toBe(false);
  });

  it('tamaño máximo', () => {
    const big = cfg({ [ME]: { lists: [urlList('a', 'x')] }, otros: 'x'.repeat(MAX_REMOTE_BYTES) });
    const r = parseRemoteConfig(big, ME);
    expect(r.ok).toBe(false);
  });

  it('tope de 10 listas por sección y en total', () => {
    const eleven = [];
    for (let i = 0; i < 11; i++) eleven.push(urlList('r' + i, 'L' + i));
    expect(parseRemoteConfig(cfg({ [ME]: { lists: eleven } }), ME).ok).toBe(false);
    const ten = eleven.slice(0, 10);
    expect(parseRemoteConfig(cfg({ [ME]: { lists: ten } }), ME).ok).toBe(true);
    const r = parseRemoteConfig(cfg({ '*': { lists: ten.slice(0, 6) }, [ME]: { lists: ten.slice(5).map((l) => ({ ...l, ref: 'q' + l.ref })) } }), ME);
    expect(r.ok).toBe(false); // 6 + 5 = 11 distintas
  });

  it('valida cada lista: ref, name, type, url/credenciales, esquemas, controles', () => {
    const bad = (l: unknown): boolean => !parseRemoteConfig(cfg({ [ME]: { lists: [l] } }), ME).ok;
    expect(bad(urlList('a b', 'x'))).toBe(true);
    expect(bad(urlList('', 'x'))).toBe(true);
    expect(bad(urlList('../x', 'x'))).toBe(true);
    expect(bad(urlList('a', ''))).toBe(true);
    expect(bad(urlList('a', 'x'.repeat(61)))).toBe(true);
    expect(bad(urlList('a', 'mal\u0007nombre'))).toBe(true);
    expect(bad(urlList('a', 'x', 'javascript:alert(1)'))).toBe(true);
    expect(bad(urlList('a', 'x', 'file:///etc/passwd'))).toBe(true);
    expect(bad(urlList('a', 'x', 'ftp://x.com/a'))).toBe(true);
    expect(bad(urlList('a', 'x', 'https://x.com/' + 'a'.repeat(1300)))).toBe(true);
    expect(bad({ ref: 'a', name: 'x', type: 'otro', url: 'https://x.com/a' })).toBe(true);
    expect(bad({ ref: 'a', name: 'x', type: 'xtream', host: 'srv.com', username: 'u' })).toBe(true);
    expect(bad({ ref: 'a', name: 'x', type: 'xtream', host: 'srv.com/../x', username: 'u', password: 'p' })).toBe(true);
    expect(bad({ ref: 'a', name: 'x', type: 'xtream', host: 'srv.com', username: 'u', password: 5 })).toBe(true);
    expect(bad({ ref: 'a', name: 'x', type: 'url', url: 'https://x.com/a', groupsHidden: 'Adultos' })).toBe(true);
    expect(bad({ ref: 'a', name: 'x', type: 'url', url: 'https://x.com/a', groupsHidden: [1] })).toBe(true);
    expect(bad(null)).toBe(true);
    expect(bad([])).toBe(true);
    expect(bad(urlList('a', 'x'))).toBe(false);
    expect(parseRemoteConfig(cfg({ [ME]: { lists: [urlList('a', 'x'), urlList('a', 'y')] } }), ME).ok).toBe(false); // ref repetida
  });

  it('prototipos: __proto__ / constructor no contaminan ni se leen como secciones', () => {
    const text = '{"canal":1,"__proto__":{"polluted":true},"devices":{"__proto__":{"lists":[]},"constructor":{"lists":[]},"K7QD-M2XP":{"lists":[{"ref":"a","name":"x","type":"url","url":"https://x.com/a","__proto__":{"polluted":true}}]}}}';
    const r = parseRemoteConfig(text, ME);
    expect(r.ok).toBe(true);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    if (r.ok) expect(r.lists.length).toBe(1);
    // Un id que se llame como una propiedad heredada no encuentra sección.
    const r2 = parseRemoteConfig('{"canal":1,"devices":{}}', ME);
    expect(r2.ok && r2.hasSection).toBe(false);
  });

  it('groupsHidden se sanea (sin repetidos)', () => {
    const r = parseRemoteConfig(cfg({ [ME]: { lists: [{ ...urlList('a', 'x'), groupsHidden: ['A', 'A', 'B', ''] }] } }), ME);
    expect(r.ok && r.lists[0].groupsHidden).toEqual(['A', 'B', '']);
  });

  it('BOM inicial permitido', () => {
    expect(parseRemoteConfig('﻿' + cfg({ [ME]: { lists: [] } }), ME).ok).toBe(true);
  });
});

describe('URL del JSON remoto', () => {
  it('https normal, normalización de nube y rechazos', () => {
    expect(checkRemoteUrl('https://gist.githubusercontent.com/u/abc/raw/canal.json')).toEqual({ ok: true, url: 'https://gist.githubusercontent.com/u/abc/raw/canal.json' });
    expect(checkRemoteUrl('https://github.com/u/r/blob/main/canal.json')).toEqual({ ok: true, url: 'https://raw.githubusercontent.com/u/r/main/canal.json' });
    const d = checkRemoteUrl('https://www.dropbox.com/s/abc/canal.json?dl=0');
    expect(d.ok && d.url).toContain('dl=1');
    expect(checkRemoteUrl('').ok).toBe(false);
    expect(checkRemoteUrl('javascript:alert(1)').ok).toBe(false);
    expect(checkRemoteUrl('http://example.com/canal.json').ok).toBe(false); // http público: no
    expect(checkRemoteUrl('http://localhost:4455/canal.json').ok).toBe(true);
    expect(checkRemoteUrl('http://192.168.1.5/canal.json').ok).toBe(true);
    expect(checkRemoteUrl('mi.dominio.com/canal.json').ok).toBe(true);
  });
});

describe('planSync y aplicación idempotente', () => {
  it('crea, actualiza y borra; segunda pasada = plan vacío', async () => {
    const io = fakeIO([pl('local1', 'Mi lista local')]);
    // 1) alta de dos listas
    let r = await sync(io, cfg({ [ME]: { lists: [urlList('a', 'Alfa'), xtList('b', 'Beta')] } }));
    expect(summarizeOps(r.ops)).toEqual({ added: 2, updated: 0, removed: 0 });
    expect(io.db.map((p) => p.name).sort()).toEqual(['Alfa', 'Beta', 'Mi lista local']);
    expect(io.db.find((p) => p.name === 'Alfa')).toMatchObject({ remoteRef: 'a', remoteSource: 'config' });
    // el nombre guardado es exactamente el pedido (no "Alfa (2)")
    // 2) idempotente
    r = await sync(io, cfg({ [ME]: { lists: [urlList('a', 'Alfa'), xtList('b', 'Beta')] } }));
    expect(r.ops).toEqual([]);
    // 3) cambio de credenciales y de nombre
    r = await sync(io, cfg({ [ME]: { lists: [urlList('a', 'Alfa 2'), xtList('b', 'Beta', 'otra')] } }));
    expect(summarizeOps(r.ops)).toEqual({ added: 0, updated: 2, removed: 0 });
    expect(io.db.find((p) => p.remoteRef === 'a')?.name).toBe('Alfa 2');
    expect(io.db.find((p) => p.remoteRef === 'b')?.xtream?.password).toBe('otra');
    expect(io.calls.filter((c) => c.indexOf('refresh') === 0).length).toBe(1); // solo b cambió de origen
    r = await sync(io, cfg({ [ME]: { lists: [urlList('a', 'Alfa 2'), xtList('b', 'Beta', 'otra')] } }));
    expect(r.ops).toEqual([]);
    // 4) borrado de una
    r = await sync(io, cfg({ [ME]: { lists: [urlList('a', 'Alfa 2')] } }));
    expect(summarizeOps(r.ops)).toEqual({ added: 0, updated: 0, removed: 1 });
    expect(io.db.map((p) => p.name).sort()).toEqual(['Alfa 2', 'Mi lista local']);
    r = await sync(io, cfg({ [ME]: { lists: [urlList('a', 'Alfa 2')] } }));
    expect(r.ops).toEqual([]);
  });

  it('NUNCA toca listas locales ni las de enlace dirigido, aunque la sección quede vacía', async () => {
    const io = fakeIO([pl('l1', 'Local'), pl('l2', 'Por enlace', { remoteRef: 'enl', remoteSource: 'link' }), pl('l3', 'Gestionada', { remoteRef: 'g', remoteSource: 'config' })]);
    const r = await sync(io, cfg({ [ME]: { lists: [] } }));
    expect(r.ops.map((o) => o.type)).toEqual(['remove']);
    expect(io.db.map((p) => p.id).sort()).toEqual(['l1', 'l2']);
    expect(io.db.find((p) => p.id === 'l1')).toEqual(pl('l1', 'Local'));
  });

  it('una lista local con la misma URL no se adopta ni se modifica: se crea la gestionada aparte', async () => {
    const io = fakeIO([pl('l1', 'Local', { sourceUrl: 'https://example.com/a.m3u' })]);
    await sync(io, cfg({ [ME]: { lists: [urlList('a', 'Alfa')] } }));
    expect(io.db.length).toBe(2);
    expect(io.db.find((p) => p.id === 'l1')).toEqual(pl('l1', 'Local', { sourceUrl: 'https://example.com/a.m3u' }));
  });

  it('F2: un JSON con la ref de una lista creada por enlace NO la adopta, no la modifica y no la borra después', async () => {
    const linked = pl('l2', 'Por enlace', { remoteRef: 'x', remoteSource: 'link', sourceUrl: 'https://enlace.example.com/x.m3u' });
    const local = pl('l1', 'Local');
    const io = fakeIO([local, linked]);
    const withRef = cfg({ [ME]: { lists: [urlList('x', 'Del JSON', 'https://json.example.com/x.m3u')] } });
    const r1 = await sync(io, withRef);
    expect(r1.ops).toEqual([]);
    expect(io.db.find((p) => p.id === 'l2')).toEqual(linked);
    expect(io.calls.filter((c) => /^(save|refresh|importUrl)/.test(c))).toEqual([]);
    const plan = planSync([local, linked], [{ ref: 'x', name: 'Del JSON', source: { t: 'url', url: 'https://json.example.com/x.m3u' } }]);
    expect(plan.ops).toEqual([]);
    expect(plan.skipped.length).toBe(1);
    expect(plan.skipped[0]).toContain('«x»');
    // Quitar la entrada del JSON tampoco borra la lista de enlace.
    const r2 = await sync(io, cfg({ [ME]: { lists: [] } }));
    expect(r2.ops).toEqual([]);
    expect(io.db.map((p) => p.id).sort()).toEqual(['l1', 'l2']);
  });

  it('F2: una lista con ref pero sin origen (copia antigua) tampoco se adopta', () => {
    const old = pl('l3', 'Antigua', { remoteRef: 'y' });
    const plan = planSync([old], [{ ref: 'y', name: 'Y', source: { t: 'url', url: 'https://json.example.com/y.m3u' } }]);
    expect(plan.ops).toEqual([]);
    expect(plan.skipped.length).toBe(1);
  });

  it('F2: una lista gestionada por el JSON con la misma ref sigue actualizándose', () => {
    const mine = pl('m1', 'Mía', { remoteRef: 'z', remoteSource: 'config', sourceUrl: 'https://json.example.com/old.m3u' });
    const plan = planSync([mine], [{ ref: 'z', name: 'Mía', source: { t: 'url', url: 'https://json.example.com/new.m3u' } }]);
    expect(plan.ops.map((o) => o.type)).toEqual(['update']);
    expect(plan.skipped).toEqual([]);
  });

  it('F6: "canal":"1" (texto) dice claramente que debe ser el número 1', () => {
    const r = parseRemoteConfig('{"canal":"1","devices":{}}', ME);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('"canal" debe ser el número 1');
      expect(r.error).toContain('sin comillas');
    }
    const r2 = parseRemoteConfig('{"canal":2,"devices":{}}', ME);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error).toContain('"canal": 2');
  });

  it('tope: nunca más de MAX_LISTS en total; los borrados liberan sitio primero', () => {
    const locals: Playlist[] = [];
    for (let i = 0; i < 8; i++) locals.push(pl('l' + i, 'L' + i));
    const plan = planSync(locals, [
      { ref: 'a', name: 'A', source: { t: 'url', url: 'https://x.com/a' } },
      { ref: 'b', name: 'B', source: { t: 'url', url: 'https://x.com/b' } },
      { ref: 'c', name: 'C', source: { t: 'url', url: 'https://x.com/c' } },
    ]);
    expect(plan.ops.length).toBe(2);
    expect(plan.skipped.length).toBe(1);
    const withManaged = locals.concat([pl('m1', 'M1', { remoteRef: 'old', remoteSource: 'config' }), pl('m2', 'M2', { remoteRef: 'old2', remoteSource: 'config' })]);
    const plan2 = planSync(withManaged, [
      { ref: 'a', name: 'A', source: { t: 'url', url: 'https://x.com/a' } },
      { ref: 'b', name: 'B', source: { t: 'url', url: 'https://x.com/b' } },
    ]);
    expect(summarizeOps(plan2.ops)).toEqual({ added: 2, updated: 0, removed: 2 });
    expect(plan2.skipped).toEqual([]);
  });

  it('un fallo de red en una alta no cambia lo demás y se reintenta en la siguiente', async () => {
    const io = fakeIO([], { failUrl: 'https://example.com/a.m3u' });
    const text = cfg({ [ME]: { lists: [urlList('a', 'Alfa'), urlList('b', 'Beta')] } });
    const r1 = await sync(io, text);
    expect(r1.failed.length).toBe(1);
    expect(r1.failed[0]).toContain('Alfa');
    expect(io.db.map((p) => p.remoteRef)).toEqual(['b']);
    io.db = io.db; // sigue el mismo archivo
    const r2 = await sync(io, text);
    expect(r2.ops.map((o) => (o.type === 'add' ? o.name : '?'))).toEqual(['Alfa']);
  });

  it('un cambio de origen cuya descarga falla no toca la lista', async () => {
    const io = fakeIO([pl('l3', 'Gestionada', { remoteRef: 'g', remoteSource: 'config' })]);
    io.refresh = () => Promise.reject(new Error('El servidor tiene un problema (error 500).'));
    const before = JSON.stringify(io.db);
    const r = await sync(io, cfg({ [ME]: { lists: [urlList('g', 'Gestionada', 'https://example.com/nueva.m3u')] } }));
    expect(r.failed.length).toBe(1);
    expect(JSON.stringify(io.db)).toBe(before);
  });

  it('groupsHidden: solo se toca si el archivo lo indica; es idempotente', async () => {
    const io = fakeIO([pl('l1', 'Gest', { remoteRef: 'a', remoteSource: 'config', sourceUrl: 'https://example.com/a.m3u', hiddenGroups: ['Local oculto'] })]);
    let r = await sync(io, cfg({ [ME]: { lists: [urlList('a', 'Gest')] } }));
    expect(r.ops).toEqual([]); // sin groupsHidden en el archivo: respeta lo local
    r = await sync(io, cfg({ [ME]: { lists: [{ ...urlList('a', 'Gest'), groupsHidden: ['Adultos', 'Local oculto'] }] } }));
    expect(r.ops.length).toBe(1);
    expect(io.db[0].hiddenGroups).toEqual(['Adultos', 'Local oculto']);
    r = await sync(io, cfg({ [ME]: { lists: [{ ...urlList('a', 'Gest'), groupsHidden: ['Local oculto', 'Adultos'] }] } }));
    expect(r.ops).toEqual([]);
  });

  it('tipo url con forma get.php se reconoce como Xtream (no genera cambios eternos)', async () => {
    const io = fakeIO([]);
    const u = 'http://srv.com:8080/get.php?username=user&password=pass&type=m3u_plus&output=ts';
    const text = cfg({ [ME]: { lists: [urlList('x', 'GetPhp', u)] } });
    const parsed = parseRemoteConfig(text, ME);
    if (!parsed.ok) throw new Error('inválido');
    const plan = planSync([pl('p', 'GetPhp', { kind: 'xtream', sourceUrl: undefined, xtream: { host: 'srv.com:8080', username: 'user', password: 'pass' }, remoteRef: 'x', remoteSource: 'config' })], parsed.lists);
    expect(plan.ops).toEqual([]);
    expect(io.db.length).toBe(0);
  });

  it('describeOps y resumen no incluyen contraseñas ni URLs completas', () => {
    const plan = planSync([], [
      { ref: 'a', name: 'A', source: { t: 'xtream', host: 'srv.com:8080', username: 'user', password: 'secretisimo' } },
      { ref: 'b', name: 'B', source: { t: 'url', url: 'https://x.com/lista.m3u?token=abc123' } },
    ]);
    const text = describeOps(plan.ops).join('\n');
    expect(text).not.toContain('secretisimo');
    expect(text).not.toContain('abc123');
    expect(text).toContain('srv.com');
    expect(formatSummary({ added: 1, updated: 0, removed: 1 })).toBe('Añadidas 1 · Actualizadas 0 · Borradas 1');
  });
});

describe('enlaces dirigidos: destino y plan', () => {
  const add: DirectedPayload = { v: 2, a: 'add', d: ME, t: 'xtream', h: 'srv.com:8080', u: 'user', p: 'pass', n: 'Casa' };

  it('destino que no coincide: nada que aplicar', () => {
    expect(matchTarget(ME, ME)).toBe('match');
    expect(matchTarget('k7qd m2xp', ME)).toBe('match');
    expect(matchTarget('*', ME)).toBe('any');
    expect(matchTarget('AAAA-BBBB', ME)).toBe('other');
    const p = planDirected({ ...add, d: 'ABCD-EFGH' }, [], ME);
    expect(p).toEqual({ kind: 'mismatch', target: 'ABCD-EFGH', device: ME });
  });

  it('add: crea la operación, avisa si es "*", rechaza duplicados y el tope', () => {
    const p = planDirected(add, [], ME);
    expect(p.kind).toBe('ok');
    if (p.kind !== 'ok') return;
    expect(p.wildcard).toBe(false);
    expect(p.op).toMatchObject({ type: 'add', origin: 'link', name: 'Casa' });
    expect(p.lines.join(' ')).not.toContain('pass');
    expect(planDirected({ ...add, d: '*' }, [], ME)).toMatchObject({ kind: 'ok', wildcard: true });
    const dup = planDirected(add, [pl('l', 'Ya', { kind: 'xtream', sourceUrl: undefined, xtream: { host: 'SRV.com:8080', username: 'user', password: 'pass' } })], ME);
    expect(dup.kind).toBe('noop');
    const many: Playlist[] = [];
    for (let i = 0; i < 10; i++) many.push(pl('l' + i, 'L' + i));
    expect(planDirected(add, many, ME).kind).toBe('invalid');
  });

  it('add con ref existente actúa como update (idempotente)', () => {
    const lists = [pl('l1', 'Casa', { kind: 'xtream', sourceUrl: undefined, xtream: { host: 'srv.com:8080', username: 'user', password: 'vieja' }, remoteRef: 'casa', remoteSource: 'link' })];
    const p = planDirected({ ...add, r: 'casa' }, lists, ME);
    expect(p).toMatchObject({ kind: 'ok', op: { type: 'update', id: 'l1' } });
    const same = planDirected({ ...add, r: 'casa', p: 'vieja' }, lists, ME);
    expect(same.kind).toBe('noop');
  });

  it('update/remove localizan por ref, por URL o por servidor+usuario', () => {
    const lists = [
      pl('a', 'Por ref', { remoteRef: 'r1', remoteSource: 'link' }),
      pl('b', 'Por url', { sourceUrl: 'https://example.com/b.m3u' }),
      pl('c', 'Xtream', { kind: 'xtream', sourceUrl: undefined, xtream: { host: 'srv.com:8080', username: 'user', password: 'p' } }),
    ];
    const base = { v: 2 as const, d: ME };
    expect(findListFor({ ...base, a: 'remove', r: 'r1' }, lists)?.id).toBe('a');
    expect(findListFor({ ...base, a: 'remove', ml: 'https://example.com/b.m3u' }, lists)?.id).toBe('b');
    expect(findListFor({ ...base, a: 'remove', mh: 'SRV.com:8080', mu: 'user' }, lists)?.id).toBe('c');
    expect(findListFor({ ...base, a: 'remove', mh: 'srv.com:8080', mu: 'otro' }, lists)).toBeNull();
    expect(planDirected({ ...base, a: 'remove', r: 'nada' }, lists, ME).kind).toBe('invalid');
    const rm = planDirected({ ...base, a: 'remove', r: 'r1' }, lists, ME);
    expect(rm).toMatchObject({ kind: 'ok', op: { type: 'remove', id: 'a' } });
  });

  it('update: solo lo que cambia; sin cambios = noop; no muestra la contraseña', () => {
    const lists = [pl('c', 'Xtream', { kind: 'xtream', sourceUrl: undefined, xtream: { host: 'srv.com:8080', username: 'user', password: 'p' } })];
    const upd: DirectedPayload = { v: 2, a: 'update', d: ME, mh: 'srv.com:8080', mu: 'user', t: 'xtream', h: 'srv.com:8080', u: 'user', p: 'nuevaclave', n: 'Renombrada' };
    const p = planDirected(upd, lists, ME);
    expect(p.kind).toBe('ok');
    if (p.kind !== 'ok' || p.op.type !== 'update') return;
    expect(p.op.changes).toEqual(['nombre', 'credenciales']);
    expect(p.lines.join(' ')).not.toContain('nuevaclave');
    expect(planDirected({ ...upd, n: 'Xtream', p: 'p' }, lists, ME).kind).toBe('noop');
  });

  it('aplicar un enlace es idempotente y no toca el resto', async () => {
    const io = fakeIO([pl('l1', 'Local')]);
    const p = planDirected({ v: 2, a: 'add', d: ME, t: 'url', u: 'https://example.com/n.m3u', n: 'Nueva', r: 'nv' }, io.getLists(), ME);
    if (p.kind !== 'ok') throw new Error('plan');
    await applyOps([p.op], io);
    expect(io.db.find((x) => x.remoteRef === 'nv')).toMatchObject({ name: 'Nueva', remoteSource: 'link' });
    const again = planDirected({ v: 2, a: 'add', d: ME, t: 'url', u: 'https://example.com/n.m3u', n: 'Nueva', r: 'nv' }, io.getLists(), ME);
    expect(again.kind).toBe('noop');
    expect(io.db.find((x) => x.id === 'l1')).toEqual(pl('l1', 'Local'));
    // y el JSON remoto no la borra aunque no aparezca
    const r = await sync(io, cfg({ [ME]: { lists: [] } }));
    expect(r.ops).toEqual([]);
    expect(io.db.length).toBe(2);
  });
});

describe('estado y utilidades', () => {
  it('hashText distingue contenidos', () => {
    expect(hashText('a')).not.toBe(hashText('b'));
    expect(hashText('abc')).toBe(hashText('abc'));
  });

  it('sanitizeStatus resiste basura', () => {
    expect(sanitizeStatus(null).log).toEqual([]);
    expect(sanitizeStatus('x').lastKind).toBe('none');
    const log = [];
    for (let i = 0; i < 30; i++) log.push({ t: i, kind: 'ok', text: 'x' + i });
    const s = sanitizeStatus({ lastKind: 'hack', log, lastSummary: { added: 'x', updated: 2 }, lastCheck: -4 });
    expect(s.lastKind).toBe('none');
    expect(s.log.length).toBe(10);
    expect(s.lastSummary).toEqual({ added: 0, updated: 2, removed: 0 });
    expect(s.lastCheck).toBe(0);
  });
});

describe('nombres repetidos (mismo uniqueName que el resto de importaciones)', () => {
  it('el archivo con nombres repetidos da nombres únicos y es idempotente', async () => {
    const io = fakeIO([pl('l1', 'Casa')]);
    const text = cfg({ [ME]: { lists: [urlList('a', 'Casa'), urlList('b', 'Casa'), urlList('c', 'Otra')] } });
    await sync(io, text);
    expect(io.db.map((p) => p.name).sort()).toEqual(['Casa', 'Casa (2)', 'Casa (3)', 'Otra']);
    const r = await sync(io, text);
    expect(r.ops).toEqual([]);
  });

  it('un enlace add con nombre ocupado recibe sufijo', () => {
    const p = planDirected({ v: 2, a: 'add', d: ME, t: 'url', u: 'https://example.com/n.m3u', n: 'Local' }, [pl('l1', 'Local')], ME);
    expect(p.kind === 'ok' && p.op.type === 'add' && p.op.name).toBe('Local (2)');
  });
});
