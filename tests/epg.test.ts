import { afterEach, describe, expect, it } from 'vitest';
import {
  epgWindow,
  fillMissingStops,
  findNowNext,
  formatHm,
  formatRange,
  indicatorText,
  minuteOf,
  normalizeTvgId,
  nowNextText,
  overlapsWindow,
  parseXmltvDate,
  progressFraction,
} from '../src/epgLogic';
import type { EpgProgramme } from '../src/types';

const HOUR = 3600000;

function prog(id: string, title: string, start: number, stop: number): EpgProgramme {
  return { channelId: id, title, desc: '', start, stop };
}

describe('parseXmltvDate', () => {
  it('fecha completa con zona', () => {
    expect(parseXmltvDate('20260315200000 +0000')).toBe(Date.UTC(2026, 2, 15, 20, 0, 0));
    expect(parseXmltvDate('20260315200000 +0100')).toBe(Date.UTC(2026, 2, 15, 19, 0, 0));
    expect(parseXmltvDate('20260315200000-0530')).toBe(Date.UTC(2026, 2, 16, 1, 30, 0));
    expect(parseXmltvDate('20260315200000 Z')).toBe(Date.UTC(2026, 2, 15, 20, 0, 0));
  });
  it('sin zona se interpreta como UTC (especificación XMLTV)', () => {
    expect(parseXmltvDate('20260315200000')).toBe(Date.UTC(2026, 2, 15, 20, 0, 0));
  });
  it('formas parciales', () => {
    expect(parseXmltvDate('20260315')).toBe(Date.UTC(2026, 2, 15, 0, 0, 0));
    expect(parseXmltvDate('2026031520')).toBe(Date.UTC(2026, 2, 15, 20, 0, 0));
    expect(parseXmltvDate('202603152030')).toBe(Date.UTC(2026, 2, 15, 20, 30, 0));
    expect(parseXmltvDate('202603152030 +0200')).toBe(Date.UTC(2026, 2, 15, 18, 30, 0));
  });
  it('rechaza lo inválido', () => {
    expect(parseXmltvDate('')).toBeNull();
    expect(parseXmltvDate(null)).toBeNull();
    expect(parseXmltvDate('mañana')).toBeNull();
    expect(parseXmltvDate('20261301000000')).toBeNull();
    expect(parseXmltvDate('20260231000000')).toBeNull();
    expect(parseXmltvDate('20260315250000')).toBeNull();
    expect(parseXmltvDate('2026')).toBeNull();
    expect(parseXmltvDate('20260315200000 +9900')).toBeNull();
  });
});

describe('normalizeTvgId', () => {
  it('quita espacios y baja a minúsculas', () => {
    expect(normalizeTvgId('  La1.es ')).toBe('la1.es');
    expect(normalizeTvgId('BBC One .UK')).toBe('bbcone.uk');
    expect(normalizeTvgId('')).toBe('');
    expect(normalizeTvgId(undefined)).toBe('');
  });
});

describe('epgWindow', () => {
  const orig = process.env.TZ;
  afterEach(() => {
    if (orig === undefined) delete process.env.TZ;
    else process.env.TZ = orig;
  });

  it('va de las 00:00 de ayer a las 00:00 de pasado mañana (hora local)', () => {
    process.env.TZ = 'Europe/Madrid';
    const now = new Date(2026, 5, 10, 15, 30).getTime();
    const w = epgWindow(now);
    expect(w.start).toBe(new Date(2026, 5, 9, 0, 0).getTime());
    expect(w.end).toBe(new Date(2026, 5, 12, 0, 0).getTime());
    expect(w.end - w.start).toBe(72 * HOUR);
  });

  it('cambio de hora de primavera (23 h) y de otoño (25 h)', () => {
    process.env.TZ = 'Europe/Madrid';
    const spring = epgWindow(new Date(2026, 2, 29, 12, 0).getTime());
    expect(spring.end - spring.start).toBe(71 * HOUR);
    expect(formatHm(spring.start)).toBe('00:00');
    expect(formatHm(spring.end)).toBe('00:00');
    const autumn = epgWindow(new Date(2026, 9, 25, 12, 0).getTime());
    expect(autumn.end - autumn.start).toBe(73 * HOUR);
    expect(formatHm(autumn.end)).toBe('00:00');
  });

  it('solapamiento: lo que cruza el borde se conserva', () => {
    process.env.TZ = 'Europe/Madrid';
    const w = epgWindow(new Date(2026, 5, 10, 12, 0).getTime());
    expect(overlapsWindow(w.start - 2 * HOUR, w.start + HOUR, w)).toBe(true);
    expect(overlapsWindow(w.start - 2 * HOUR, w.start, w)).toBe(false);
    expect(overlapsWindow(w.end - HOUR, w.end + HOUR, w)).toBe(true);
    expect(overlapsWindow(w.end, w.end + HOUR, w)).toBe(false);
    expect(overlapsWindow(w.start + HOUR, w.start + 2 * HOUR, w)).toBe(true);
  });
});

describe('fillMissingStops', () => {
  it('usa el inicio del siguiente y descarta el último sin fin', () => {
    const out = fillMissingStops([
      { start: 300, stop: null },
      { start: 100, stop: null },
      { start: 200, stop: 250 },
    ]);
    expect(out.map((p) => [p.start, p.stop])).toEqual([
      [100, 200],
      [200, 250],
    ]);
  });
  it('corrige stop <= start', () => {
    const out = fillMissingStops([
      { start: 100, stop: 50 },
      { start: 160, stop: 200 },
    ]);
    expect(out.map((p) => [p.start, p.stop])).toEqual([
      [100, 160],
      [160, 200],
    ]);
  });
});

describe('findNowNext', () => {
  const t = (h: number): number => h * HOUR;
  const list = [prog('a', 'C', t(22), t(23)), prog('a', 'A', t(20), t(21)), prog('a', 'B', t(21), t(22))];
  it('encuentra ahora y después con la lista desordenada', () => {
    const nn = findNowNext(list, t(20) + 5);
    expect(nn.now && nn.now.title).toBe('A');
    expect(nn.next && nn.next.title).toBe('B');
  });
  it('límite exacto: al llegar el stop ya es el siguiente', () => {
    const nn = findNowNext(list, t(21));
    expect(nn.now && nn.now.title).toBe('B');
    expect(nn.next && nn.next.title).toBe('C');
  });
  it('hueco entre programas: sin ahora, con después', () => {
    const l = [prog('a', 'A', t(10), t(11)), prog('a', 'B', t(12), t(13))];
    const nn = findNowNext(l, t(11) + HOUR / 2);
    expect(nn.now).toBeNull();
    expect(nn.next && nn.next.title).toBe('B');
  });
  it('último programa: sin después; fuera de la guía: nada', () => {
    const nn = findNowNext(list, t(22) + 1);
    expect(nn.now && nn.now.title).toBe('C');
    expect(nn.next).toBeNull();
    const none = findNowNext(list, t(40));
    expect(none.now).toBeNull();
    expect(none.next).toBeNull();
    expect(findNowNext([], 1)).toEqual({ now: null, next: null });
  });
});

describe('formatos y textos', () => {
  it('formatRange usa guion largo y HH:MM locales', () => {
    const a = new Date(2026, 5, 10, 21, 0).getTime();
    const b = new Date(2026, 5, 10, 22, 5).getTime();
    expect(formatHm(a)).toBe('21:00');
    expect(formatRange(a, b)).toBe('21:00–22:05');
  });
  it('nowNextText', () => {
    const a = new Date(2026, 5, 10, 21, 0).getTime();
    const b = new Date(2026, 5, 10, 22, 0).getTime();
    const c = new Date(2026, 5, 10, 23, 0).getTime();
    expect(nowNextText({ now: prog('x', 'Telediario', a, b), next: prog('x', 'Cine', b, c) })).toBe(
      'Ahora: Telediario 21:00–22:00 · Después: Cine 22:00–23:00',
    );
    expect(nowNextText({ now: null, next: prog('x', 'Cine', b, c) })).toBe('Después: Cine 22:00–23:00');
    expect(nowNextText({ now: null, next: null })).toBe('');
  });
  it('progreso', () => {
    const p = prog('x', 'T', 1000, 3000);
    expect(progressFraction(p, 2000)).toBe(0.5);
    expect(progressFraction(p, 0)).toBe(0);
    expect(progressFraction(p, 9000)).toBe(1);
  });
  it('indicador con singular correcto', () => {
    expect(indicatorText(0, false)).toBe('EPG: sin guía cargada');
    expect(indicatorText(0, true)).toBe('EPG: 0 canales con guía');
    expect(indicatorText(1, true)).toBe('EPG: 1 canal con guía');
    expect(indicatorText(2, true)).toBe('EPG: 2 canales con guía');
    expect(indicatorText(1234, true)).toBe('EPG: 1.234 canales con guía');
  });
  it('minuteOf', () => {
    expect(minuteOf(59999)).toBe(0);
    expect(minuteOf(60000)).toBe(1);
  });
});
