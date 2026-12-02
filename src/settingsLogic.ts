/** Lógica pura de Ajustes (sin DOM): pasos de los contadores y ratio de contraste WCAG. */

/** Suma `delta` pasos a `value` y lo deja dentro de [min, max], alineado a la rejilla de `step` desde `min`. */
export function stepValue(value: number, delta: number, min: number, max: number, step: number): number {
  const v = typeof value === 'number' && isFinite(value) ? value : min;
  let n: number;
  if (delta > 0) n = (Math.floor((v - min) / step) + 1) * step + min;
  else if (delta < 0) n = (Math.ceil((v - min) / step) - 1) * step + min;
  else n = v;
  if (n < min) n = min;
  if (n > max) n = max;
  return n;
}

/** '#rgb' o '#rrggbb' a [r, g, b] (0-255), o null si no es un color hexadecimal. */
export function hexToRgb(hex: string): [number, number, number] | null {
  let t = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(t)) t = t.charAt(0) + t.charAt(0) + t.charAt(1) + t.charAt(1) + t.charAt(2) + t.charAt(2);
  if (!/^[0-9a-f]{6}$/i.test(t)) return null;
  return [parseInt(t.slice(0, 2), 16), parseInt(t.slice(2, 4), 16), parseInt(t.slice(4, 6), 16)];
}

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Luminancia relativa WCAG 2.x. */
export function luminance(rgb: [number, number, number]): number {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

/** Ratio de contraste WCAG entre dos colores hexadecimales (1-21); NaN si alguno no es válido. */
export function contrastRatio(a: string, b: string): number {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  if (!x || !y) return NaN;
  const la = luminance(x);
  const lb = luminance(y);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
