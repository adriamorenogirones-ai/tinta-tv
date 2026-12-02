import { describe, expect, it } from 'vitest';
import {
  MAX_BACKUP_CHANNELS,
  backupFilename,
  backupHasCredentials,
  buildBackup,
  buildSearchIndex,
  exportM3U,
  getSearchIndex,
  groupsWithCounts,
  m3uFilename,
  queryTerms,
  redactBackup,
  search,
  sortChannels,
  validateBackup,
} from '../src/library';
import { normalizeText, parseM3U, toChannels } from '../src/parser';
import { DEFAULT_SETTINGS, MAX_LISTS } from '../src/types';
import type { BackupFile, Channel, Playlist } from '../src/types';

function mk(listId: string, i: number, name: string, group: string): Channel {
  return {
    id: listId + ':' + i,
    listId,
    name,
    url: 'http://example.com/' + listId + '/' + i + '.m3u8',
    tvgId: '',
    logo: '',
    group,
    order: i,
    key: normalizeText(group ? name + ' ' + group : name),
  };
}

function synthetic(n: number, listId = 'L'): Channel[] {
  const groups = ['Noticias', 'Deportes', 'Música', 'Cine y series', 'Niños', ''];
  const out: Channel[] = [];
  for (let i = 0; i < n; i++) out.push(mk(listId, i, 'Canal ' + ((i * 7919) % n) + (i % 50 === 0 ? ' Camión' : ''), groups[i % groups.length]));
  return out;
}

function playlist(id: string, extra?: Partial<Playlist>): Playlist {
  return { id, name: 'Lista ' + id, kind: 'url', sourceUrl: 'http://x.test/a.m3u', createdAt: 1000, updatedAt: 2000, channelCount: 0, isDemo: false, ...extra };
}

function backupOf(): BackupFile {
  const chs = [mk('A', 0, 'La 1', 'TDT'), mk('A', 1, 'La 2', 'TDT'), mk('B', 0, 'Uno', '')];
  return buildBackup(
    {
      playlists: [playlist('A', { channelCount: 2 }), playlist('B', { channelCount: 1, kind: 'xtream', sourceUrl: undefined, xtream: { host: 'h.test', username: 'u', password: 'p' } })],
      channels: chs,
      favorites: [{ listId: 'A', url: chs[0].url, name: 'La 1', addedAt: 5 }],
      recents: [{ listId: 'B', url: chs[2].url, name: 'Uno', watchedAt: 9 }],
      settings: { ...DEFAULT_SETTINGS, activeListId: 'B', sort: 'group', lastChannel: { listId: 'B', url: chs[2].url, name: 'Uno' } },
    },
    123456,
  );
}

describe('búsqueda', () => {
  const chs = [mk('L', 0, 'Camión TV', 'Noticias'), mk('L', 1, 'Antena 3', 'Generalistas'), mk('L', 2, 'ESPN Deportes', 'Deportes'), mk('L', 3, 'Música Ñandú', '')];
  const idx = buildSearchIndex(chs);
  const names = (r: Channel[]): string[] => r.map((c) => c.name);

  it('ignora acentos y mayúsculas en ambos sentidos', () => {
    expect(names(search(idx, 'CAMION'))).toEqual(['Camión TV']);
    expect(names(search(idx, 'camión'))).toEqual(['Camión TV']);
    expect(names(search(idx, 'musica nandu'))).toEqual(['Música Ñandú']);
    expect(names(search(idx, 'ÑANDÚ'))).toEqual(['Música Ñandú']);
  });
  it('busca también en el grupo y exige todos los términos (AND)', () => {
    expect(names(search(idx, 'noticias'))).toEqual(['Camión TV']);
    expect(names(search(idx, 'deportes espn'))).toEqual(['ESPN Deportes']);
    expect(search(idx, 'espn noticias')).toEqual([]);
    expect(names(search(idx, '  tv   noticias  '))).toEqual(['Camión TV']);
  });
  it('consulta vacía o sin coincidencias devuelve []', () => {
    expect(search(idx, '')).toEqual([]);
    expect(search(idx, '   ')).toEqual([]);
    expect(search(idx, 'zzzz')).toEqual([]);
    expect(queryTerms('  Ab  Cd ')).toEqual(['ab', 'cd']);
  });
  it('calcula la clave si falta y cachea el índice por array', () => {
    const sin = [{ ...chs[0], key: '' }];
    expect(buildSearchIndex(sin).keys[0]).toBe('camion tv noticias');
    expect(getSearchIndex(chs)).toBe(getSearchIndex(chs));
  });
  it('5.000 canales: <200 ms por consulta (en la práctica ~ms) y 50.000 sin bloquear', () => {
    for (const n of [5000, 50000]) {
      const big = synthetic(n);
      const t0 = performance.now();
      const bi = buildSearchIndex(big);
      const tBuild = performance.now() - t0;
      const t1 = performance.now();
      let hits = 0;
      for (let i = 0; i < 20; i++) hits += search(bi, i % 2 ? 'camion noticias' : 'canal 12').length;
      const per = (performance.now() - t1) / 20;
      expect(hits).toBeGreaterThan(0);
      expect(per).toBeLessThan(200);
      expect(tBuild).toBeLessThan(200);
    }
  });
});

describe('orden', () => {
  const chs = [mk('L', 0, 'Zeta', 'B'), mk('L', 1, 'álamo', ''), mk('L', 2, 'Canal 10', 'A'), mk('L', 3, 'Canal 2', 'B'), mk('L', 4, 'Beta', 'A'), mk('L', 5, 'Ñu', '')];
  const n = (r: Channel[]): string[] => r.map((c) => c.name);

  it('por nombre con colación española y numérica', () => {
    expect(n(sortChannels(chs, 'name'))).toEqual(['álamo', 'Beta', 'Canal 2', 'Canal 10', 'Ñu', 'Zeta']);
  });
  it('por grupo y luego nombre, "Sin grupo" al final', () => {
    expect(n(sortChannels(chs, 'group'))).toEqual(['Beta', 'Canal 10', 'Canal 2', 'Zeta', 'álamo', 'Ñu']);
  });
  it('último visto primero y el resto por nombre', () => {
    const r = sortChannels(chs, 'recent', [chs[0].url, chs[3].url]);
    expect(n(r)).toEqual(['Zeta', 'Canal 2', 'álamo', 'Beta', 'Canal 10', 'Ñu']);
    expect(n(sortChannels(chs, 'recent', []))).toEqual(n(sortChannels(chs, 'name')));
  });
  it('no modifica la entrada y cachea por array y modo', () => {
    const copy = chs.slice();
    const a = sortChannels(chs, 'name');
    expect(chs).toEqual(copy);
    expect(sortChannels(chs, 'name')).toBe(a);
    expect(sortChannels(chs, 'group')).not.toBe(a);
    const r1 = sortChannels(chs, 'recent', [chs[1].url]);
    expect(sortChannels(chs, 'recent', [chs[1].url])).toBe(r1);
    expect(sortChannels(chs, 'recent', [chs[2].url])).not.toBe(r1);
  });
  it('es estable con nombres repetidos (desempata por posición original)', () => {
    const d = [mk('L', 0, 'X', ''), mk('L', 1, 'x', ''), mk('L', 2, 'X', '')];
    expect(sortChannels(d, 'name').map((c) => c.order)).toEqual([0, 1, 2]);
  });
  it('5.000 canales ordenan en pocos ms', () => {
    const big = synthetic(5000);
    const t = performance.now();
    sortChannels(big, 'name');
    sortChannels(big, 'group');
    expect(performance.now() - t).toBeLessThan(500);
    const t2 = performance.now();
    sortChannels(big, 'name');
    expect(performance.now() - t2).toBeLessThan(5);
  });
});

describe('grupos', () => {
  it('cuenta y deja "Sin grupo" al final', () => {
    const chs = [mk('L', 0, 'a', 'Zeta'), mk('L', 1, 'b', ''), mk('L', 2, 'c', 'Álbum'), mk('L', 3, 'd', 'Zeta')];
    expect(groupsWithCounts(chs)).toEqual([
      { name: 'Álbum', count: 1 },
      { name: 'Zeta', count: 2 },
      { name: '', count: 1 },
    ]);
  });
});

describe('copia de seguridad', () => {
  it('buildBackup -> JSON -> validateBackup es idéntico', () => {
    const b = backupOf();
    const r = validateBackup(JSON.parse(JSON.stringify(b)));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.backup).toEqual(b);
      expect(r.summary).toEqual({ lists: 2, channels: 3, favorites: 1, recents: 1 });
      expect(r.dropped).toBe(0);
    }
  });
  it('5.000 canales: ida y vuelta idéntica y validación rápida', () => {
    const chs = synthetic(5000, 'A');
    const b = buildBackup({ playlists: [playlist('A', { channelCount: 5000 })], channels: chs, favorites: [], recents: [], settings: { ...DEFAULT_SETTINGS, activeListId: 'A' } }, 1);
    const text = JSON.stringify(b);
    const t = performance.now();
    const r = validateBackup(JSON.parse(text));
    expect(performance.now() - t).toBeLessThan(1000);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.backup).toEqual(JSON.parse(text));
  });
  it('rechaza basura, otra app y versiones futuras o inválidas', () => {
    for (const x of [null, undefined, 5, 'x', [], {}, { app: 'otra' }, { app: 'canal' }]) expect(validateBackup(x).ok).toBe(false);
    const b = JSON.parse(JSON.stringify(backupOf()));
    expect(validateBackup({ ...b, version: 999 }).ok).toBe(false);
    expect(validateBackup({ ...b, version: 0 }).ok).toBe(false);
    expect(validateBackup({ ...b, version: 1.5 }).ok).toBe(false);
    expect(validateBackup({ ...b, version: '1' }).ok).toBe(false);
    expect(validateBackup({ ...b, playlists: 'no' }).ok).toBe(false);
  });
  it('rechaza más de MAX_LISTS listas y topes de tamaño', () => {
    const b = JSON.parse(JSON.stringify(backupOf()));
    const many = [];
    for (let i = 0; i <= MAX_LISTS; i++) many.push({ ...b.playlists[0], id: 'p' + i });
    expect(validateBackup({ ...b, playlists: many, channels: [] }).ok).toBe(false);
    expect(MAX_BACKUP_CHANNELS).toBeGreaterThan(50000);
    const huge = { ...b, channels: [{ ...b.channels[0], name: 'x'.repeat(100000) }] };
    expect(validateBackup(huge).ok).toBe(false);
  });
  it('rechaza tipos erróneos, URLs no http(s), ids duplicados y canales huérfanos', () => {
    const b = JSON.parse(JSON.stringify(backupOf()));
    const ch = b.channels[0];
    expect(validateBackup({ ...b, channels: [{ ...ch, url: 'javascript:alert(1)' }] }).ok).toBe(false);
    expect(validateBackup({ ...b, channels: [{ ...ch, url: 'file:///etc/passwd' }] }).ok).toBe(false);
    expect(validateBackup({ ...b, channels: [{ ...ch, name: 5 }] }).ok).toBe(false);
    expect(validateBackup({ ...b, channels: [{ ...ch, order: -1 }] }).ok).toBe(false);
    expect(validateBackup({ ...b, channels: [{ ...ch, order: NaN }] }).ok).toBe(false);
    expect(validateBackup({ ...b, channels: [{ ...ch, listId: 'nope' }] }).ok).toBe(false);
    expect(validateBackup({ ...b, channels: [ch, { ...ch }] }).ok).toBe(false);
    expect(validateBackup({ ...b, channels: [null] }).ok).toBe(false);
    expect(validateBackup({ ...b, playlists: [{ ...b.playlists[0], kind: 'hack' }] }).ok).toBe(false);
    expect(validateBackup({ ...b, playlists: [b.playlists[0], { ...b.playlists[0] }] }).ok).toBe(false);
    expect(validateBackup({ ...b, playlists: [{ ...b.playlists[0], createdAt: 'ayer' }] }).ok).toBe(false);
    expect(validateBackup({ ...b, favorites: [{ listId: 'A' }] }).ok).toBe(false);
  });
  it('un backup hostil no contamina prototipos ni cuela campos extra', () => {
    const text =
      '{"app":"canal","version":1,"playlists":[{"id":"__proto__","name":"x","kind":"file","createdAt":1,"updatedAt":1,"channelCount":9,"isDemo":false,"evil":1,"__proto__":{"polluted":true}}],' +
      '"channels":[{"id":"c","listId":"__proto__","name":"n","url":"http://a.b/c","order":0,"extra":"y","logo":"javascript:1"}],"favorites":[],"recents":[],' +
      '"settings":{"mode":"hack","sort":"zzz","__proto__":{"polluted":true}}}';
    const r = validateBackup(JSON.parse(text));
    expect(r.ok).toBe(true);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    if (r.ok) {
      expect(Object.keys(r.backup.playlists[0]).indexOf('evil')).toBe(-1);
      expect(Object.keys(r.backup.channels[0]).indexOf('extra')).toBe(-1);
      expect(r.backup.channels[0].logo).toBe('');
      expect(r.backup.playlists[0].channelCount).toBe(1);
      expect(r.backup.settings.mode).toBe('auto');
      expect(r.backup.settings.sort).toBe('name');
    }
  });
  it('descarta favoritos y recientes de listas inexistentes, recorta recientes a 20 y repara la lista activa', () => {
    const b = JSON.parse(JSON.stringify(backupOf()));
    b.favorites.push({ listId: 'zzz', url: 'http://a.b/c', name: 'x', addedAt: 1 });
    for (let i = 0; i < 30; i++) b.recents.push({ listId: 'A', url: 'http://a.b/' + i, name: 'r' + i, watchedAt: i });
    b.settings.activeListId = 'no-existe';
    b.settings.lastChannel = { listId: 'no-existe', url: 'http://a.b/c', name: 'x' };
    const r = validateBackup(b);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.dropped).toBe(1);
      expect(r.backup.recents.length).toBe(20);
      expect(r.backup.recents[0].watchedAt).toBe(29 > 9 ? 29 : 9);
      expect(r.backup.settings.activeListId).toBe('A');
      expect(r.backup.settings.lastChannel).toBeNull();
    }
  });
  it('detecta credenciales y construye nombres de fichero con fecha', () => {
    const b = backupOf();
    expect(backupHasCredentials(b.playlists)).toBe(true);
    expect(backupHasCredentials([playlist('Z')])).toBe(false);
    expect(backupHasCredentials([playlist('Z', { sourceUrl: 'http://h/get.php?username=u&password=p' })])).toBe(true);
    const d = new Date(2026, 0, 5, 10, 0, 0);
    expect(backupFilename(d)).toBe('canal-copia-2026-01-05.json');
    expect(m3uFilename('Mi lista: Fútbol/TV ñ', d)).toBe('canal-mi-lista-futbol-tv-n-2026-01-05.m3u');
    expect(m3uFilename('???', d)).toBe('canal-lista-2026-01-05.m3u');
  });
});

describe('exportar m3u', () => {
  it('genera un M3U limpio que el parser vuelve a leer igual', () => {
    const src = '#EXTM3U\n#EXTINF:-1 tvg-id="a.es" tvg-logo="http://l.test/a.png" group-title="Noticias",La 1\nhttp://x.test/1.m3u8\n#EXTINF:-1,Sin grupo\nhttp://x.test/2.m3u8\n';
    const chs = toChannels('L', parseM3U(src).channels);
    const out = exportM3U(chs);
    expect(out.indexOf('#EXTM3U')).toBe(0);
    const again = parseM3U(out).channels;
    expect(again.map((c) => [c.name, c.url, c.group, c.tvgId, c.logo])).toEqual(chs.map((c) => [c.name, c.url, c.group, c.tvgId, c.logo]));
  });
});

describe('U6: gestión a distancia en la copia', () => {
  it('conserva remoteRef y remoteSource al importar, saneados', () => {
    const b = backupOf();
    b.playlists[0] = { ...b.playlists[0], remoteRef: 'casa-1', remoteSource: 'config' };
    b.playlists[1] = { ...b.playlists[1], remoteRef: 'x', remoteSource: 'otra' as unknown as 'link' };
    const r = validateBackup(JSON.parse(JSON.stringify(b)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.backup.playlists[0]).toMatchObject({ remoteRef: 'casa-1', remoteSource: 'config' });
    expect(r.backup.playlists[1]).toMatchObject({ remoteRef: 'x', remoteSource: 'link' });
  });

  it('descarta una remoteRef hostil', () => {
    const b = backupOf();
    b.playlists[0] = { ...b.playlists[0], remoteRef: '../mal ref', remoteSource: 'config' };
    const r = validateBackup(JSON.parse(JSON.stringify(b)));
    expect(r.ok && r.backup.playlists[0].remoteRef).toBeFalsy();
    expect(r.ok && r.backup.playlists[0].remoteSource).toBeFalsy();
  });

  it('la copia sin contraseñas vacía remoteUrl y no toca el original', () => {
    const b = backupOf();
    b.settings = { ...b.settings, remoteUrl: 'https://gist.githubusercontent.com/u/secreto/raw/canal.json' };
    const red = redactBackup(b);
    expect(red.backup.settings.remoteUrl).toBe('');
    expect(b.settings.remoteUrl).toContain('secreto');
  });
});
