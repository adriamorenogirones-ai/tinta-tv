import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrastRatio, stepValue } from '../src/settingsLogic';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

/** Variables --x: #hex; del primer bloque `selector { ... }` del CSS. */
function vars(selector: string): { [name: string]: string } {
  const start = css.indexOf('\n' + selector + ' {');
  expect(start).toBeGreaterThanOrEqual(0);
  const end = css.indexOf('}', start);
  const out: { [name: string]: string } = {};
  const re = /--([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,6})\s*;/g;
  const block = css.slice(start, end);
  let m: RegExpExecArray | null;
  while ((m = re.exec(block))) out[m[1]] = m[2];
  return out;
}

describe('contrastRatio', () => {
  it('blanco sobre negro = 21 y es simétrica', () => {
    expect(contrastRatio('#fff', '#000')).toBeCloseTo(21, 5);
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
  });
  it('mismo color = 1 y color inválido = NaN', () => {
    expect(contrastRatio('#336699', '#336699')).toBeCloseTo(1, 5);
    expect(contrastRatio('rojo', '#000')).toBeNaN();
  });
});

describe('tema de alto contraste (.theme-contrast)', () => {
  const base = vars(':root');
  const hc = Object.assign({}, base, vars('.theme-contrast'));
  const bgs = ['bg', 'surface', 'surface-2'];

  it('texto, acento (también favoritos), éxito, error y punto en directo llegan a AA (4,5:1) sobre cada fondo', () => {
    for (const bg of bgs) {
      for (const fg of ['text', 'text-2', 'accent', 'ok', 'err', 'live']) {
        expect(contrastRatio(hc[fg], hc[bg]), fg + ' sobre ' + bg).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  it('bordes de control y anillo de foco llegan a 3:1', () => {
    for (const bg of bgs) {
      expect(contrastRatio(hc['line-strong'], hc[bg]), 'line-strong sobre ' + bg).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(hc['focus'], hc[bg]), 'focus sobre ' + bg).toBeGreaterThanOrEqual(3);
    }
  });
  it('texto sobre botón de acento y de error llega a AA', () => {
    expect(contrastRatio(hc['accent-ink'], hc['accent'])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(hc['err-ink'], hc['err'])).toBeGreaterThanOrEqual(4.5);
  });
  it('un solo degradado (el fondo), y liso en alto contraste; sin cian/violeta', () => {
    expect((css.replace(/\/\*[\s\S]*?\*\//g, '').match(/gradient\(/g) || []).length).toBe(1);
    expect(css.slice(css.indexOf('.theme-contrast {'))).toMatch(/--page: #000000;/);
    expect(/22d3ee|8b5cf6|67e8f9/i.test(css)).toBe(false);
  });
});

describe('stepValue', () => {
  it('suma y resta dentro de los límites', () => {
    expect(stepValue(3, 1, 1, 5, 1)).toBe(4);
    expect(stepValue(5, 1, 1, 5, 1)).toBe(5);
    expect(stepValue(1, -1, 1, 5, 1)).toBe(1);
  });
  it('se alinea a la rejilla del paso', () => {
    expect(stepValue(10, 1, 5, 30, 5)).toBe(15);
    expect(stepValue(7, 1, 5, 30, 5)).toBe(10);
    expect(stepValue(7, -1, 5, 30, 5)).toBe(5);
    expect(stepValue(30, 1, 5, 30, 5)).toBe(30);
  });
});
