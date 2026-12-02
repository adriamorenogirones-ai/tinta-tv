import { describe, expect, it } from 'vitest';
import {
  LAN_MAX_NAME,
  cleanIp,
  cleanText,
  describeLanRequest,
  formatPin,
  formatRemaining,
  friendlyError,
  handleLanRequest,
  hostOfUrl,
  listRows,
  parseLanEvent,
  pinNotice,
} from '../src/lanLogic';
import type { LanEvent, LanIO, LanRequest } from '../src/lanLogic';
import { createImportError } from '../src/types';
import type { Playlist, XtreamCreds } from '../src/types';

const RID = 'a1b2c3d4e5f60718';

function pl(id: string, name: string, kind: Playlist['kind'] = 'url', extra: Partial<Playlist> = {}): Playlist {
  return { id, name, kind, createdAt: 1, updatedAt: 1, channelCount: 12, isDemo: false, ...extra };
}

function ev(action: string, payload: unknown, ip = '192.168.1.23', id = RID): unknown {
  return { id, action, ip, payload };
}

function ok(raw: unknown): LanEvent {
  const r = parseLanEvent(raw);
  if (!r.ok) throw new Error('esperaba ok: ' + r.error);
  return r.event;
}

function bad(raw: unknown): string {
  const r = parseLanEvent(raw);
  if (r.ok) throw new Error('esperaba error');
  return r.error;
}

describe('cleanText / cleanIp', () => {
  it('quita controles y marcas bidireccionales y colapsa espacios', () => {
    expect(cleanText('  Mi\u0000 lista\n\t‮  rara  ', 60)).toBe('Mi lista rara');
    expect(cleanText('a⁦b‏c', 60)).toBe('a b c');
  });
  it('recorta y tolera tipos raros', () => {
    expect(cleanText('x'.repeat(100), 10)).toBe('xxxxxxxxxx');
    expect(cleanText(42, 10)).toBe('');
    expect(cleanText(null, 10)).toBe('');
  });
  it('la IP solo admite caracteres de dirección', () => {
    expect(cleanIp('192.168.1.23')).toBe('192.168.1.23');
    expect(cleanIp('fe80::1')).toBe('fe80::1');
    expect(cleanIp('<script>')).toBe('desconocido');
    expect(cleanIp(undefined)).toBe('desconocido');
  });
});

describe('parseLanEvent', () => {
  it('list', () => {
    expect(ok(ev('list', {})).req).toEqual({ action: 'list' });
  });

  it('add url: recorta, limpia el nombre y exige http(s) sin espacios', () => {
    const e = ok(ev('add', { type: 'url', url: ' https://example.com/a.m3u ', name: '  Mi‮ lista ' }));
    expect(e.ip).toBe('192.168.1.23');
    expect(e.req).toEqual({ action: 'add', name: 'Mi lista', source: { t: 'url', url: 'https://example.com/a.m3u' } });
    expect(bad(ev('add', { type: 'url', url: 'javascript:alert(1)' }))).toContain('http');
    expect(bad(ev('add', { type: 'url', url: 'file:///etc/passwd' }))).toContain('http');
    expect(bad(ev('add', { type: 'url', url: 'http://a b.com/x' }))).toContain('http');
    expect(bad(ev('add', { type: 'url', url: 'http://x.com/' + 'a'.repeat(2100) }))).toContain('http');
    expect(bad(ev('add', { type: 'url' }))).toContain('http');
  });

  it('add xtream: valida servidor, usuario y contraseña', () => {
    const e = ok(ev('add', { type: 'xtream', name: 'IPTV', host: 'srv.com:8080', username: 'u', password: 'p' }));
    expect(e.req).toEqual({ action: 'add', name: 'IPTV', source: { t: 'xtream', creds: { host: 'srv.com:8080', username: 'u', password: 'p' } } });
    expect(bad(ev('add', { type: 'xtream', host: 'srv.com/../x', username: 'u', password: 'p' }))).toContain('servidor');
    expect(bad(ev('add', { type: 'xtream', host: 'a@b.com', username: 'u', password: 'p' }))).toContain('servidor');
    expect(bad(ev('add', { type: 'xtream', host: 'srv.com', username: '', password: 'p' }))).toContain('servidor');
    expect(bad(ev('add', { type: 'xtream', host: 'srv.com', username: 'u', password: 'p\u0000q' }))).toContain('servidor');
    expect(bad(ev('add', { type: 'xtream', host: 'srv.com', username: 'u', password: 5 }))).toContain('servidor');
  });

  it('tipo desconocido y acción desconocida', () => {
    expect(bad(ev('add', { type: 'file' }))).toContain('Tipo');
    expect(bad(ev('hackea', {}))).toContain('Acción');
  });

  it('rename, credentials, delete: validan el id y los datos', () => {
    expect(ok(ev('rename', { id: 'labc123', name: ' Nueva ' })).req).toEqual({ action: 'rename', id: 'labc123', name: 'Nueva' });
    expect(bad(ev('rename', { id: 'labc123', name: '   ' }))).toContain('nombre');
    expect(bad(ev('rename', { id: '../x', name: 'a' }))).toContain('nombre');
    expect(ok(ev('credentials', { id: 'l1', host: 'srv.com', username: 'u', password: 'p' })).req).toEqual({
      action: 'credentials',
      id: 'l1',
      creds: { host: 'srv.com', username: 'u', password: 'p' },
    });
    expect(bad(ev('credentials', { id: 'l1', host: '', username: 'u', password: 'p' }))).toContain('servidor');
    expect(bad(ev('credentials', { id: 'x y', host: 'srv.com', username: 'u', password: 'p' }))).toContain('Lista');
    expect(ok(ev('delete', { id: 'l1' })).req).toEqual({ action: 'delete', id: 'l1' });
    expect(bad(ev('delete', {}))).toContain('Lista');
    expect(bad(ev('delete', { id: '__proto__\n' }))).toContain('Lista');
  });

  it('el id de petición debe ser hexadecimal; sin él no hay a quién contestar', () => {
    const r = parseLanEvent({ id: '<x>', action: 'list', ip: '1.2.3.4', payload: {} });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.id).toBe('');
    expect(parseLanEvent(null).ok).toBe(false);
    expect(parseLanEvent('x').ok).toBe(false);
    const r2 = parseLanEvent({ id: RID, action: 'delete', ip: '1.2.3.4', payload: { id: '' } });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.id).toBe(RID);
  });

  it('un nombre hostil queda como texto inofensivo y acotado', () => {
    const e = ok(ev('add', { type: 'url', url: 'http://a.com/x', name: '<img src=x onerror=alert(1)>' + 'z'.repeat(200) }));
    if (e.req.action !== 'add') throw new Error('x');
    expect(e.req.name.length).toBeLessThanOrEqual(LAN_MAX_NAME);
    expect(e.req.name.indexOf('\n')).toBe(-1);
  });
});

describe('hostOfUrl / listRows / describeLanRequest', () => {
  it('host sin usuario ni ruta', () => {
    expect(hostOfUrl('http://u:p@srv.com:8080/a.m3u?x=1')).toBe('srv.com:8080');
    expect(hostOfUrl('no es url')).toBe('');
  });

  it('las filas no llevan URL ni credenciales', () => {
    const rows = listRows([pl('l1', 'A', 'xtream', { xtream: { host: 'h', username: 'u', password: 'secreto' }, sourceUrl: 'http://h/get.php?password=secreto' })]);
    expect(rows).toEqual([{ id: 'l1', name: 'A', kind: 'xtream', channels: 12 }]);
    expect(JSON.stringify(rows)).not.toContain('secreto');
  });

  it('el diálogo nombra al móvil, la acción y nunca la contraseña', () => {
    const lists = [pl('l1', 'Mi lista', 'xtream')];
    const add = describeLanRequest({ action: 'add', name: 'X', source: { t: 'url', url: 'http://srv.com/a.m3u' } }, '192.168.1.23', lists);
    expect(add).toBe('El móvil 192.168.1.23 quiere añadir la lista «X» desde srv.com. ¿Aceptar?');
    const xt = describeLanRequest({ action: 'add', name: '', source: { t: 'xtream', creds: { host: 'srv.com', username: 'ana', password: 'ultrasecreta' } } }, '192.168.1.23', lists) as string;
    expect(xt).toContain('srv.com');
    expect(xt).toContain('ana');
    expect(xt).not.toContain('ultrasecreta');
    const cr = describeLanRequest({ action: 'credentials', id: 'l1', creds: { host: 'n.com', username: 'b', password: 'otrasecreta' } }, '10.0.0.5', lists) as string;
    expect(cr).toContain('«Mi lista»');
    expect(cr).not.toContain('otrasecreta');
    expect(describeLanRequest({ action: 'rename', id: 'l1', name: 'Nueva' }, '10.0.0.5', lists)).toBe('El móvil 10.0.0.5 quiere renombrar «Mi lista» como «Nueva». ¿Aceptar?');
    expect(describeLanRequest({ action: 'delete', id: 'l1' }, '10.0.0.5', lists)).toContain('borrar la lista «Mi lista»');
    expect(describeLanRequest({ action: 'list' }, '10.0.0.5', lists)).toBeNull();
  });
});

interface Calls {
  addUrl: Array<[string, string]>;
  addXtream: Array<[XtreamCreds, string]>;
  rename: Array<[string, string]>;
  updateXtream: Array<[string, XtreamCreds]>;
  remove: string[];
}

function makeIO(initial: Playlist[], fail?: unknown): { io: LanIO; calls: Calls; lists: Playlist[] } {
  const lists = initial.slice();
  const calls: Calls = { addUrl: [], addXtream: [], rename: [], updateXtream: [], remove: [] };
  const maybeFail = <T>(v: T): Promise<T> => (fail ? Promise.reject(fail) : Promise.resolve(v));
  const io: LanIO = {
    getLists: () => lists.slice(),
    addUrl: (url, name) => {
      calls.addUrl.push([url, name]);
      return maybeFail(pl('lnew', name || 'Nueva', 'url')).then((p) => (lists.push(p), p));
    },
    addXtream: (c, name) => {
      calls.addXtream.push([c, name]);
      return maybeFail(pl('lnew', name || 'Xt', 'xtream')).then((p) => (lists.push(p), p));
    },
    rename: (id, name) => {
      calls.rename.push([id, name]);
      return maybeFail(undefined).then(() => {
        for (let i = 0; i < lists.length; i++) if (lists[i].id === id) lists[i] = { ...lists[i], name };
      });
    },
    updateXtream: (l, c) => {
      calls.updateXtream.push([l.id, c]);
      return maybeFail(undefined);
    },
    remove: (id) => {
      calls.remove.push(id);
      return maybeFail(undefined).then(() => {
        for (let i = lists.length - 1; i >= 0; i--) if (lists[i].id === id) lists.splice(i, 1);
      });
    },
  };
  return { io, calls, lists };
}

function event(req: LanRequest, ip = '192.168.1.23'): LanEvent {
  return { id: RID, ip, req };
}

const yes = (): Promise<boolean> => Promise.resolve(true);
const no = (): Promise<boolean> => Promise.resolve(false);

describe('handleLanRequest', () => {
  it('list: responde sin preguntar', async () => {
    const { io } = makeIO([pl('l1', 'A', 'url'), pl('l2', 'B', 'xtream', { xtream: { host: 'h', username: 'u', password: 'pw' } })]);
    let asked = 0;
    const r = await handleLanRequest(event({ action: 'list' }), io, () => (asked++, yes()));
    expect(asked).toBe(0);
    expect(r.status).toBe(200);
    const body = JSON.parse(r.body);
    expect(body.ok).toBe(true);
    expect(body.lists).toHaveLength(2);
    expect(r.body).not.toContain('pw');
  });

  it('rechazar en la tele: 403 y no se toca nada', async () => {
    const { io, calls } = makeIO([pl('l1', 'A')]);
    const r = await handleLanRequest(event({ action: 'delete', id: 'l1' }), io, no);
    expect(r.status).toBe(403);
    expect(JSON.parse(r.body).ok).toBe(false);
    expect(calls.remove).toEqual([]);
  });

  it('pregunta con título, texto e IP, y aplica al aceptar', async () => {
    const { io, calls } = makeIO([]);
    let seen: [string, string, string] | null = null;
    const r = await handleLanRequest(event({ action: 'add', name: 'X', source: { t: 'url', url: 'https://a.com/x.m3u' } }, '192.168.1.99'), io, (t, m, ip) => {
      seen = [t, m, ip];
      return yes();
    });
    expect(seen).toEqual(['Añadir lista desde el móvil', 'El móvil 192.168.1.99 quiere añadir la lista «X» desde a.com. ¿Aceptar?', '192.168.1.99']);
    expect(calls.addUrl).toEqual([['https://a.com/x.m3u', 'X']]);
    const body = JSON.parse(r.body);
    expect(r.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.message).toContain('añadida');
    expect(body.lists.map((l: { id: string }) => l.id)).toEqual(['lnew']);
  });

  it('add xtream, rename, credentials y delete llaman a su función', async () => {
    const { io, calls } = makeIO([pl('l1', 'A', 'xtream'), pl('l2', 'B', 'url')]);
    const creds = { host: 'srv.com', username: 'u', password: 'p' };
    await handleLanRequest(event({ action: 'add', name: '', source: { t: 'xtream', creds } }), io, yes);
    await handleLanRequest(event({ action: 'rename', id: 'l2', name: 'Nueva' }), io, yes);
    const rc = await handleLanRequest(event({ action: 'credentials', id: 'l1', creds }), io, yes);
    const rd = await handleLanRequest(event({ action: 'delete', id: 'l2' }), io, yes);
    expect(calls.addXtream).toEqual([[creds, '']]);
    expect(calls.rename).toEqual([['l2', 'Nueva']]);
    expect(calls.updateXtream).toEqual([['l1', creds]]);
    expect(calls.remove).toEqual(['l2']);
    expect(JSON.parse(rc.body).message).toBe('Credenciales actualizadas.');
    expect(JSON.parse(rd.body).lists.map((l: { id: string }) => l.id)).not.toContain('l2');
  });

  it('lista inexistente: 404 sin preguntar; credenciales de lista no Xtream: 400', async () => {
    const { io } = makeIO([pl('l2', 'B', 'url')]);
    let asked = 0;
    const ask = (): Promise<boolean> => (asked++, yes());
    expect((await handleLanRequest(event({ action: 'delete', id: 'nada' }), io, ask)).status).toBe(404);
    expect((await handleLanRequest(event({ action: 'rename', id: 'nada', name: 'x' }), io, ask)).status).toBe(404);
    const c = await handleLanRequest(event({ action: 'credentials', id: 'l2', creds: { host: 'a.com', username: 'u', password: 'p' } }), io, ask);
    expect(c.status).toBe(400);
    expect(asked).toBe(0);
  });

  it('un fallo al aplicar da 422 con mensaje saneado (sin URL con credenciales)', async () => {
    const err = createImportError('http', 'El servidor respondió 403 en http://u:clave@srv.com/get.php?username=u&password=clave');
    const { io } = makeIO([], err);
    const r = await handleLanRequest(event({ action: 'add', name: 'X', source: { t: 'url', url: 'http://srv.com/a' } }), io, yes);
    expect(r.status).toBe(422);
    expect(r.body).not.toContain('clave');
  });

  it('nunca rechaza la promesa, ni si ask falla o io lanza', async () => {
    const { io } = makeIO([pl('l1', 'A')]);
    const r1 = await handleLanRequest(event({ action: 'delete', id: 'l1' }), io, () => Promise.reject(new Error('boom')));
    expect(r1.status).toBe(500);
    const broken: LanIO = { ...io, getLists: () => { throw new Error('x'); } };
    const r2 = await handleLanRequest(event({ action: 'delete', id: 'l1' }), broken, yes);
    expect(r2.status).toBe(500);
  });
});

describe('friendlyError / formato', () => {
  it('not-m3u no cita contenido ajeno', () => {
    expect(friendlyError(createImportError('not-m3u', 'línea 3: <script>alert(1)</script>'))).toBe('El contenido de esa dirección no parece una lista M3U.');
  });
  it('mensaje vacío o raro', () => {
    expect(friendlyError(undefined)).toBe('No se ha podido completar la operación.');
    expect(friendlyError(new Error('a\nb‮' + 'z'.repeat(400))).length).toBeLessThanOrEqual(200);
  });
  it('PIN y cuenta atrás', () => {
    expect(formatPin('123456')).toBe('123 456');
    expect(formatPin('12')).toBe('12');
    expect(formatRemaining(600000)).toBe('10:00');
    expect(formatRemaining(61000)).toBe('1:01');
    expect(formatRemaining(-5)).toBe('0:00');
  });
});

describe('L1 · aviso de PIN renovado', () => {
  it('lockSeconds 0 = rotación por el tope global: sin bloqueo y mensaje propio', () => {
    const n = pinNotice(0);
    expect(n.lockSeconds).toBe(0);
    expect(n.message).toContain('PIN nuevo');
    expect(n.message).not.toContain('esperar');
  });
  it('un número de segundos razonable se respeta y el resto cae a 60', () => {
    expect(pinNotice(30)).toEqual({ lockSeconds: 30, message: expect.stringContaining('30 segundos') });
    expect(pinNotice(undefined).lockSeconds).toBe(60);
    expect(pinNotice(-5).lockSeconds).toBe(60);
    expect(pinNotice(9999).lockSeconds).toBe(60);
    expect(pinNotice('7').lockSeconds).toBe(60);
  });
});
