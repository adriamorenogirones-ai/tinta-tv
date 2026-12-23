import { describe, expect, it } from 'vitest';
import { expiryNotice, listDue, LIST_REFRESH_MS } from '../src/listAuto';
import { buildEvents, parseSport } from '../src/sports';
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
