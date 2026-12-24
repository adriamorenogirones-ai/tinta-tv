import { describe, expect, it } from 'vitest';
import { expiryNotice, listDue, LIST_REFRESH_MS } from '../src/listAuto';
import { buildEvents, parseSport, todayEvents } from '../src/sports';
import type { Playlist } from '../src/types';

const F = 'Deportes,Fútbol | 2026 | TP · Texto';
const p = (title: string, start: number, id = 'c1', desc = F) => ({ channelId: id, title, desc, start, stop: start + 7200000 });

describe('deportes de la guía', () => {
  it('lee directos y repeticiones', () => {
    expect(parseSport({ title: 'DIRECTO Jornada 17: Crystal Palace - Arsenal T26/27 · Premier League', desc: F })).toEqual({ sport: 'premier', title: 'Crystal Palace - Arsenal', sub: 'Premier League · Jornada 17', live: true });
    expect(parseSport({ title: 'LALIGA EA SPORTS T26/27 · Jornada 17: RC Celta - Atlético de Madrid', desc: F })).toMatchObject({ sport: 'laliga', live: false, title: 'RC Celta - Atlético de Madrid' });
    expect(parseSport({ title: 'El Chiringuito', desc: 'Deportes,Programa deportes | 2026 · x' })).toBeNull();
    expect(parseSport({ title: 'Cine', desc: 'Cine | 2026 · x' })).toBeNull();
  });
  it('solo lo elegido, sin repeticiones ni duplicados', () => {
    const t = 'DIRECTO Jornada 17: Crystal Palace - Arsenal T26/27 · Premier League';
    const all = [p(t, 1000), p(t, 1000, 'c2'), p('LALIGA EA SPORTS T26/27 · Jornada 17: A - B', 2000), p('DIRECTO Jornada 1: C - D · LALIGA EA SPORTS', 3000)] as never[];
    expect(buildEvents(all, { now: 0, chosen: [], replays: true })).toEqual([]);
    const e = buildEvents(all, { now: 0, chosen: ['premier'], replays: false });
    expect(e.length).toBe(1);
    expect(e[0].guideIds).toEqual(['c1', 'c2']);
    expect(buildEvents(all, { now: 0, chosen: ['laliga'], replays: false }).map((x) => x.title)).toEqual(['C - D']);
    expect(buildEvents(all, { now: 0, chosen: ['laliga'], replays: true }).length).toBe(2);
  });
});

describe('portada de hoy', () => {
  const at = (day: number, hour: number): number => new Date(2026, 11, day, hour).getTime();
  const ev = (id: string, day: number, hour: number) => ({ id, start: at(day, hour), stop: at(day, hour + 2), live: id !== 'repetición' });
  const all = [ev('ayer', 23, 20), ev('anoche', 23, 23), ev('mañana temprano', 24, 9), ev('mediodía', 24, 12), ev('tarde', 24, 18), ev('noche', 24, 22), ev('pasado', 25, 1), ev('repetición', 24, 19)];
  const ids = (now: number): string[] => todayEvents(all, now).map((e) => e.id);
  it('solo lo de hoy: en juego, por jugar y terminado', () => {
    expect(ids(at(24, 19))).toEqual(['tarde', 'noche', 'mediodía', 'mañana temprano']);
  });
  it('de madrugada sigue lo de anoche hasta que acaba y no sale lo de otro día', () => {
    expect(ids(at(24, 0))).toEqual(['anoche', 'mañana temprano', 'mediodía', 'tarde', 'noche']);
    expect(ids(at(24, 8))).toEqual(['mañana temprano', 'mediodía', 'tarde', 'noche']);
  });
});

describe('listas automáticas', () => {
  const base = { id: 'l', name: 'Casa', kind: 'url', sourceUrl: 'http://x/a.m3u', createdAt: 0, updatedAt: 1e9, channelCount: 1, isDemo: false } as Playlist;
  it('una vez al día, y tras un fallo espera', () => {
    expect(listDue(base, 1e9 + LIST_REFRESH_MS - 1, 0)).toBe(false);
    expect(listDue(base, 1e9 + LIST_REFRESH_MS, 0)).toBe(true);
    expect(listDue(base, 1e9 + LIST_REFRESH_MS, 1e9 + LIST_REFRESH_MS - 60000)).toBe(false);
    expect(listDue({ ...base, kind: 'file' } as Playlist, 1e12, 0)).toBe(false);
  });
  it('avisa quince días antes', () => {
    const now = 1e12;
    const w = (d: number) => expiryNotice({ ...base, account: { expiresAt: now + d * 86400000, maxConnections: 1, checkedAt: now } }, now);
    expect(w(20)).toBe('');
    expect(w(5)).toContain('5 días');
    expect(w(-1)).toContain('caducó');
  });
});
