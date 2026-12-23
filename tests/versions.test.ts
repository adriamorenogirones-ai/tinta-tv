import { describe, expect, it } from 'vitest';
import { relinkUrls, sameChannels, suspiciousShrink } from '../src/relink';
import type { Channel } from '../src/types';
import { applyEvent, createSwitchSession, FREEZE_WINDOW_MS, rankVersions, statsId, verdictOf, versionKey, versionLabel, versionsOf } from '../src/versions';

const ch = (name: string, url = 'http://x/' + name, order = 0, group = ''): Channel => ({ id: url, listId: 'l', name, url, group, logo: '', tvgId: '', order }) as unknown as Channel;

describe('mismo canal', () => {
  it('junta calidades y copias, y separa canales distintos', () => {
    const k = versionKey('DAZN LaLiga SD');
    expect(versionKey('DAZN LaLiga HD')).toBe(k);
    expect(versionKey('DAZN LaLiga FHD (BK-1)')).toBe(k);
    expect(versionKey('DAZN LaLiga 2 HD')).not.toBe(k);
    expect(versionKey('DAZN 1 HD')).not.toBe(versionKey('DAZN 2 HD'));
    expect(versionKey('DAZN 1 HD')).not.toBe(k);
    expect(versionKey('##### DEPORTES #####')).toBe('');
  });
  it('no mezcla listas', () => {
    const a = ch('La 1 HD');
    const b = { ...ch('La 1 SD'), listId: 'otra' };
    expect(versionsOf(a, [a, b])).toEqual([a]);
  });
  it('etiqueta', () => {
    expect(versionLabel('La 1 HD')).toBe('HD');
    expect(versionLabel('La 1')).toBe('Normal');
  });
});

describe('clasificación', () => {
  it('lo que funciona va antes que lo no probado, y lo roto al final', () => {
    const [a, b, c] = [ch('A SD'), ch('A HD'), ch('A FHD')];
    const now = 1e12;
    const st = { [statsId(a.url)]: applyEvent(undefined, { type: 'bad' }, now), [statsId(c.url)]: applyEvent(undefined, { type: 'ok', startMs: 900, height: 1080 }, now) };
    expect(rankVersions([a, b, c], st, now).map((x) => x.name)).toEqual(['A FHD', 'A HD', 'A SD']);
    expect(verdictOf(st[statsId(a.url)])).toBe('bad');
    expect(verdictOf(undefined)).toBe('unknown');
  });
});

describe('cuándo cambiar', () => {
  const [a, b, c] = [ch('A SD'), ch('A HD'), ch('A FHD')];
  it('roto: cada versión una sola vez y luego para', () => {
    const s = createSwitchSession(a, () => [a, b, c]);
    expect(s.onDead(0)).toMatchObject({ type: 'jump', to: b });
    expect(s.onDead(1)).toMatchObject({ type: 'jump', to: c });
    expect(s.onDead(2)).toMatchObject({ type: 'give-up', tried: 3 });
  });
  it('dos cortes no bastan; tres en cinco minutos, sí', () => {
    const s = createSwitchSession(a, () => [a, b]);
    expect(s.onFreeze(1000).type).toBe('none');
    expect(s.onFreeze(2000).type).toBe('none');
    expect(s.onFreeze(2000 + FREEZE_WINDOW_MS).type).toBe('none');
    expect(s.onFreeze(3000 + FREEZE_WINDOW_MS).type).toBe('none');
    expect(s.onFreeze(4000 + FREEZE_WINDOW_MS)).toMatchObject({ type: 'jump', to: b, reason: 'freezing' });
  });
  it('si la otra no da imagen, vuelve a la que se veía', () => {
    const s = createSwitchSession(a, () => [a, b]);
    s.onPlaying();
    s.onFreeze(1);
    s.onFreeze(2);
    s.onFreeze(3);
    expect(s.onDead(4)).toMatchObject({ type: 'return', to: a });
  });
  it('sin otras versiones no cambia', () => {
    expect(createSwitchSession(a, () => []).onDead(0)).toMatchObject({ type: 'give-up', tried: 1 });
  });
});

describe('favoritos al actualizar', () => {
  it('sigue al canal si cambia su dirección y deja lo que no reconoce', () => {
    const old = [ch('La 1 HD', 'http://x/u/p/1.m3u8'), ch('Raro', 'http://x/u/p/9.m3u8')];
    const next = [ch('La 1 SD', 'http://y/u/p/7.m3u8'), ch('La 1 HD', 'http://y/u/p/8.m3u8')];
    const m = relinkUrls(old, next, old);
    expect(m.get(old[0].url)).toBe(next[1].url);
    expect(m.has(old[1].url)).toBe(false);
  });
  it('detecta listas iguales y mermas sospechosas', () => {
    expect(sameChannels([ch('A')], [ch('A')])).toBe(true);
    expect(sameChannels([ch('A')], [ch('B')])).toBe(false);
    expect(suspiciousShrink(835, 100)).toBe(true);
    expect(suspiciousShrink(835, 800)).toBe(false);
  });
});
