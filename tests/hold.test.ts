import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHold, HOLD_MS } from '../src/hold';

describe('OK corto y mantenido', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const make = () => {
    const log: string[] = [];
    return { log, hold: createHold<string>((t) => log.push('corto ' + t), (t) => log.push('largo ' + t)) };
  };
  it('corto: actúa una vez, al soltar', () => {
    const { log, hold } = make();
    hold.down('a', false);
    expect(log).toEqual([]);
    hold.up();
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(log).toEqual(['corto a']);
  });
  it('mantenido: actúa una vez aunque el mando repita la tecla, y soltar no pone el canal', () => {
    const { log, hold } = make();
    hold.down('a', false);
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(50);
      hold.down('a', true);
    }
    hold.up();
    expect(log).toEqual(['largo a']);
  });
  it('soltar una tecla apretada en otra pantalla o cancelar no hace nada', () => {
    const { log, hold } = make();
    hold.up();
    hold.down('a', false);
    hold.cancel();
    hold.up();
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(log).toEqual([]);
  });
});
