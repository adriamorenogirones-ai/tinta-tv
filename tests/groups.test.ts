import { describe, expect, it } from 'vitest';
import {
  deleteMessage,
  filterExcluded,
  getGroupPrefs,
  hideAllExcept,
  partitionChannels,
  sanitizeGroupList,
  subtractGroups,
  summarizeGroups,
  unionGroups,
  withGroupPrefs,
} from '../src/groups';
import { groupsFromCounts, groupsWithCounts, validateBackup } from '../src/library';
import { normalizeText } from '../src/parser';
import { BACKUP_VERSION, DEFAULT_SETTINGS } from '../src/types';
import type { Channel, Playlist } from '../src/types';

function ch(i: number, group: string): Channel {
  return { id: 'L:' + i, listId: 'L', name: 'Canal ' + i, url: 'http://e.com/' + i + '.m3u8', tvgId: '', logo: '', group, order: i, key: normalizeText('Canal ' + i + ' ' + group) };
}
function many(n: number, groups: number): Channel[] {
  const out: Channel[] = [];
  for (let i = 0; i < n; i++) out.push(ch(i, 'G' + (i % groups)));
  return out;
}
function pl(extra?: Partial<Playlist>): Playlist {
  return { id: 'L', name: 'Lista', kind: 'url', sourceUrl: 'http://e.com/a.m3u', createdAt: 1, updatedAt: 2, channelCount: 0, isDemo: false, ...extra };
}

describe('sanitizeGroupList', () => {
  it('quita repetidos, no cadenas y nombres desmesurados; conserva "" (sin grupo)', () => {
    expect(sanitizeGroupList(['A', 'A', '', 3, null, 'B', 'x'.repeat(301)])).toEqual(['A', '', 'B']);
    expect(sanitizeGroupList(undefined)).toEqual([]);
    expect(sanitizeGroupList('A')).toEqual([]);
  });
  it('no se deja engañar por claves como __proto__', () => {
    expect(sanitizeGroupList(['__proto__', 'constructor', '__proto__'])).toEqual(['__proto__', 'constructor']);
  });
  it('limita la cantidad', () => {
    const big: string[] = [];
    for (let i = 0; i < 6000; i++) big.push('g' + i);
    expect(sanitizeGroupList(big).length).toBe(5000);
  });
});

describe('migración: registros anteriores sin los campos nuevos', () => {
  it('una lista de la versión 1 se lee como sin grupos ocultos ni borrados', () => {
    expect(getGroupPrefs(pl())).toEqual({ hidden: [], excluded: [] });
    expect(getGroupPrefs(null)).toEqual({ hidden: [], excluded: [] });
  });
  it('vaciar las preferencias devuelve el registro a su forma original (sin claves)', () => {
    const p = withGroupPrefs(pl(), { hidden: ['A'], excluded: ['B'] });
    expect(p.hiddenGroups).toEqual(['A']);
    expect(p.excludedGroups).toEqual(['B']);
    const back = withGroupPrefs(p, { hidden: [], excluded: [] });
    expect('hiddenGroups' in back).toBe(false);
    expect('excludedGroups' in back).toBe(false);
    expect(back).toEqual(pl());
  });
  it('no modifica el original y conserva el resto de campos', () => {
    const o = pl({ name: 'X' });
    const p = withGroupPrefs(o, { hidden: ['A'], excluded: [] });
    expect(o.hiddenGroups).toBeUndefined();
    expect(p.name).toBe('X');
    expect(p.sourceUrl).toBe('http://e.com/a.m3u');
  });
  it('la copia de seguridad v1 sin campos se importa igual y la nueva conserva ocultos y borrados', () => {
    const base = (playlist: unknown): unknown => ({
      app: 'canal',
      version: BACKUP_VERSION,
      exportedAt: 1,
      playlists: [playlist],
      channels: [ch(0, 'A'), ch(1, 'B')],
      favorites: [],
      recents: [],
      settings: DEFAULT_SETTINGS,
    });
    const old = validateBackup(base(pl()));
    expect(old.ok).toBe(true);
    if (old.ok) {
      expect(old.backup.playlists[0].hiddenGroups).toBeUndefined();
      expect(old.backup.playlists[0].channelCount).toBe(2);
    }
    const nw = validateBackup(base(pl({ hiddenGroups: ['A', 'A', ''], excludedGroups: ['Z'] })));
    expect(nw.ok).toBe(true);
    if (nw.ok) {
      expect(nw.backup.playlists[0].hiddenGroups).toEqual(['A', '']);
      expect(nw.backup.playlists[0].excludedGroups).toEqual(['Z']);
    }
    const hostile = validateBackup(base({ ...pl(), hiddenGroups: { a: 1 }, excludedGroups: [1, {}] }));
    expect(hostile.ok).toBe(true);
    if (hostile.ok) {
      expect(hostile.backup.playlists[0].hiddenGroups).toBeUndefined();
      expect(hostile.backup.playlists[0].excludedGroups).toBeUndefined();
    }
  });
});

describe('conjuntos de grupos', () => {
  it('unión, resta y "ocultar todos menos"', () => {
    expect(unionGroups(['A', 'B'], ['B', 'C'])).toEqual(['A', 'B', 'C']);
    expect(subtractGroups(['A', 'B', 'C'], ['B'])).toEqual(['A', 'C']);
    expect(hideAllExcept(['A', 'B', 'C', ''], ['B'])).toEqual(['A', 'C', '']);
    expect(hideAllExcept(['A'], ['A'])).toEqual([]);
  });
});

describe('filterExcluded (actualizar lista: los grupos borrados no vuelven)', () => {
  it('sin excluidos devuelve el mismo array', () => {
    const a = many(10, 2);
    expect(filterExcluded(a, [])).toBe(a);
    expect(filterExcluded(a, ['no-existe'])).toBe(a);
  });
  it('quita los canales de los grupos excluidos, también "Sin grupo"', () => {
    const a = [ch(0, 'A'), ch(1, ''), ch(2, 'B'), ch(3, 'A')];
    expect(filterExcluded(a, ['A']).map((c) => c.order)).toEqual([1, 2]);
    expect(filterExcluded(a, ['']).map((c) => c.order)).toEqual([0, 2, 3]);
    expect(a.length).toBe(4);
  });
});

describe('partitionChannels', () => {
  it('sin ocultos no copia nada', () => {
    const a = many(100, 5);
    const p = partitionChannels(a, []);
    expect(p.visible).toBe(a);
    expect(p.kept.length).toBe(0);
    expect(p.hiddenCounts.size).toBe(0);
  });
  it('reparte en una pasada y cuenta los ocultos por grupo', () => {
    const a = many(100, 5);
    const p = partitionChannels(a, ['G0', 'G3']);
    expect(p.visible.length).toBe(60);
    expect(p.hiddenCounts.get('G0')).toBe(20);
    expect(p.hiddenCounts.get('G3')).toBe(20);
    expect(p.visible.every((c) => c.group !== 'G0' && c.group !== 'G3')).toBe(true);
    expect(p.kept.length).toBe(0);
  });
  it('solo retiene los ocultos que se piden (favoritos)', () => {
    const a = many(20, 2);
    const fav = a[4].url;
    const p = partitionChannels(a, ['G0'], (c) => c.url === fav);
    expect(p.kept.map((c) => c.url)).toEqual([fav]);
  });
  it('conserva el orden original de los visibles', () => {
    const p = partitionChannels(many(50, 5), ['G1']);
    for (let i = 1; i < p.visible.length; i++) expect(p.visible[i].order).toBeGreaterThan(p.visible[i - 1].order);
  });
  it('50.000 canales en 200 grupos se reparten rápido', () => {
    const a = many(50000, 200);
    const hid: string[] = [];
    for (let g = 0; g < 180; g++) hid.push('G' + g);
    const t = Date.now();
    const p = partitionChannels(a, hid);
    expect(Date.now() - t).toBeLessThan(500);
    expect(p.visible.length).toBe(5000);
  });
});

describe('contadores y textos', () => {
  it('groupsFromCounts equivale a groupsWithCounts', () => {
    const a = many(60, 4).concat([ch(99, '')]);
    const m = new Map<string, number>();
    for (let i = 0; i < a.length; i++) m.set(a[i].group, (m.get(a[i].group) || 0) + 1);
    expect(groupsFromCounts(m)).toEqual(groupsWithCounts(a));
  });
  it('summarizeGroups suma canales de los grupos elegidos', () => {
    const rows = [
      { name: 'A', count: 10, hidden: false },
      { name: 'B', count: 5, hidden: true },
      { name: 'C', count: 1, hidden: false },
    ];
    expect(summarizeGroups(rows, ['A', 'B'])).toEqual({ groups: 2, channels: 15 });
    expect(summarizeGroups(rows, ['Z'])).toEqual({ groups: 0, channels: 0 });
  });
  it('el mensaje de borrado dice cuántos canales y grupos', () => {
    expect(deleteMessage({ groups: 1, channels: 1 })).toContain('1 grupo con 1 canal ');
    expect(deleteMessage({ groups: 180, channels: 45000 })).toContain('180 grupos con 45.000 canales');
    expect(deleteMessage({ groups: 2, channels: 3 })).toContain('6 segundos');
  });
});
