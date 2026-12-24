import { describe, expect, it } from 'vitest';
import { isNight, sunTimes } from '../src/autoTheme';

const MADRID: [number, number] = [40.4, -3.7];
const near = (got: number, iso: string): void => expect(Math.abs(got - Date.parse(iso)) / 60000, new Date(got).toISOString()).toBeLessThan(4);

describe('sol en Madrid', () => {
  it('acierta la salida y la puesta en invierno y en verano', () => {
    const w = sunTimes(Date.parse('2026-12-24T12:00:00Z'), MADRID[0], MADRID[1]);
    near(w.rise, '2026-12-24T07:35:00Z');
    near(w.set, '2026-12-24T16:53:00Z');
    const s = sunTimes(Date.parse('2026-06-21T12:00:00Z'), MADRID[0], MADRID[1]);
    near(s.rise, '2026-06-21T04:44:00Z');
    near(s.set, '2026-06-21T19:48:00Z');
  });
  it('de noche a ambos lados de la medianoche y de día en medio', () => {
    const at = (t: string): boolean => isNight(Date.parse('2026-12-24T' + t + 'Z'), MADRID);
    expect([at('00:30:00'), at('06:00:00'), at('09:00:00'), at('16:30:00'), at('17:10:00'), at('23:30:00')]).toEqual([true, true, false, false, true, true]);
  });
});
