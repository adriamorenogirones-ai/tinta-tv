/**
 * Genera los iconos de Tinta TV (PNG reales + SVG) sin dependencias: rasteriza formas con supermuestreo y escribe PNG con zlib.
 * Uso: node scripts/gen-icons.mjs
 * Salida: public/icons/*, y los recursos del proyecto Android (mipmap, splash, banner de Leanback) si android/ existe.
 */
import { deflateSync } from 'node:zlib';
import { existsSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BG = [23, 52, 75]; // #17344B
const OCRE = [255, 166, 77]; // #FFA64D
const PAPER = [247, 244, 238]; // #F7F4EE

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** rgba: Uint8Array w*h*4 → PNG. opaque = true escribe RGB sin canal alfa. */
function encodePng(w, h, rgba, opaque) {
  const bpp = opaque ? 3 : 4;
  const raw = Buffer.alloc((w * bpp + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * bpp + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      const d = y * (w * bpp + 1) + 1 + x * bpp;
      raw[d] = rgba[s];
      raw[d + 1] = rgba[s + 1];
      raw[d + 2] = rgba[s + 2];
      if (!opaque) raw[d + 3] = rgba[s + 3];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = opaque ? 2 : 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Rasteriza fn(x, y) → [r,g,b,a(0..1)] con (x,y) en píxeles; supermuestreo 3x3. */
function render(w, h, fn) {
  const out = new Uint8Array(w * h * 4);
  const N = 3;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const p = fn(x + (sx + 0.5) / N, y + (sy + 0.5) / N);
          if (!p) continue;
          const pa = p[3];
          r += p[0] * pa; g += p[1] * pa; b += p[2] * pa; a += pa;
        }
      }
      const o = (y * w + x) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
      }
      out[o + 3] = Math.round((a / (N * N)) * 255);
    }
  }
  return out;
}

/** Distancia con signo a un rectángulo redondeado centrado en el origen (semiejes hx, hy, radio r). */
function sdRound(px, py, hx, hy, r) {
  const qx = Math.abs(px) - hx + r;
  const qy = Math.abs(py) - hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Trazado SVG (M, L, Q, C y Z absolutos) → segmentos rectos y su caja. */
function shape(d) {
  const segs = [];
  let p = [0, 0], first = [0, 0];
  const line = (q) => { segs.push([p[0], p[1], q[0], q[1]]); p = q; };
  for (const m of d.matchAll(/([MLQCZ])([^MLQCZ]*)/g)) {
    const n = (m[2].match(/-?[\d.]+/g) || []).map(Number);
    if (m[1] === 'M') p = first = [n[0], n[1]];
    else if (m[1] === 'Z') line(first);
    else {
      // Bézier de cualquier grado por De Casteljau.
      const c = [p];
      for (let i = 0; i < n.length; i += 2) c.push([n[i], n[i + 1]]);
      const N = m[1] === 'L' ? 1 : 24;
      for (let i = 1; i <= N; i++) {
        let q = c;
        while (q.length > 1) q = q.slice(1).map((b, k) => [q[k][0] + ((b[0] - q[k][0]) * i) / N, q[k][1] + ((b[1] - q[k][1]) * i) / N]);
        line(q[0]);
      }
    }
  }
  const xs = segs.map((e) => e[0]), ys = segs.map((e) => e[1]);
  return { segs, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}
/** ¿Está (x, y) dentro? Regla par-impar, como fill-rule="evenodd". */
function inside(s, x, y) {
  if (x < s.x0 || x > s.x1 || y < s.y0 || y > s.y1) return false;
  let odd = false;
  for (const [ax, ay, bx, by] of s.segs) if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) odd = !odd;
  return odd;
}

/**
 * Marca de Tinta TV: una gota de tinta naranja con el símbolo de reproducir recortado, en un lienzo de 512.
 * El mismo trazado está en src/ui/brand.ts.
 */
const MARK_PATH = 'M261.7 78.3C261.7 78.3 390 206.7 390 304C390 378 330 438 256 438C182 438 122 378 122 304C122 206.7 250.3 78.3 250.3 78.3Q256 72.6 261.7 78.3ZM214 252L214 356Q214 377.2 232.2 366.3L318.2 314.3Q335.2 304 318.2 293.7L232.2 241.7Q214 230.8 214 252Z';
const MARK = shape(MARK_PATH);
/** (u, v) en unidades relativas al lienzo (0..1), s = escala de la marca. */
function glyph(u, v, s) {
  return inside(MARK, 256 + ((u - 0.5) / s) * 512, 256 + ((v - 0.5) / s) * 512) ? OCRE : null;
}

/** Fondo: 'rounded' (esquinas transparentes), 'full' (a sangre), 'circle', 'none' (solo pictograma). */
function iconFn(size, bgMode, glyphScale) {
  return (px, py) => {
    const u = px / size, v = py / size;
    let base = null;
    if (bgMode !== 'none') {
      let within = true;
      if (bgMode === 'rounded') within = sdRound(u - 0.5, v - 0.5, 0.5, 0.5, 0.225) <= 0;
      else if (bgMode === 'circle') within = Math.hypot(u - 0.5, v - 0.5) <= 0.5;
      if (!within) return null;
      base = BG;
    }
    const g = glyph(u, v, glyphScale);
    const c = g || base;
    return c ? [c[0], c[1], c[2], 1] : null;
  };
}

function writePng(path, w, h, fn, opaque) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, encodePng(w, h, render(w, h, fn), !!opaque));
}

/** «Tinta TV» en Figtree seminegrita (la letra de la app), cuerpo 100 y línea base en y = 0, ya en trazados. */
const WORD = shape('M22.8 0L22.8 -59.4L1.3 -59.4L1.3 -70L55.9 -70L55.9 -59.4L34.4 -59.4L34.4 0ZM64.1 0L64.1 -50L75.2 -50L75.2 0ZM69.7 -59.5Q67 -59.5 65 -61.5Q63.1 -63.4 63.1 -66.1Q63.1 -68.8 65 -70.7Q67 -72.6 69.7 -72.6Q72.4 -72.6 74.4 -70.7Q76.3 -68.8 76.3 -66.1Q76.3 -63.4 74.4 -61.5Q72.4 -59.5 69.7 -59.5ZM88.4 0L88.4 -50L98.9 -50L99.4 -42.9Q101.8 -46.9 105.7 -49.1Q109.5 -51.2 114.5 -51.2Q120.5 -51.2 124.8 -48.8Q129 -46.4 131.2 -41.4Q133.5 -36.3 133.5 -28.2L133.5 0L122.3 0L122.3 -25.6Q122.3 -31.6 121 -34.9Q119.6 -38.1 117.2 -39.4Q114.7 -40.7 111.4 -40.7Q105.8 -40.8 102.7 -37Q99.6 -33.2 99.6 -26.1L99.6 0ZM164.7 1.2Q156.8 1.2 152.7 -2.8Q148.5 -6.7 148.5 -14.1L148.5 -40.4L140.2 -40.4L140.2 -50L148.5 -50L148.5 -65.6L159.6 -65.6L159.6 -50L173.1 -50L173.1 -40.4L159.6 -40.4L159.6 -16.2Q159.6 -12.7 161.3 -10.9Q162.9 -9.1 166.1 -9.1Q167.1 -9.1 168.3 -9.5Q169.5 -9.9 171 -11L175.1 -2.5Q172.5 -0.7 169.9 0.2Q167.3 1.2 164.7 1.2ZM199.6 1.2Q190.6 1.2 185.7 -2.8Q180.7 -6.8 180.7 -14.1Q180.7 -21.9 186 -26Q191.2 -30.1 200.6 -30.1L213.3 -30.1Q212.7 -35.6 210.2 -38.5Q207.7 -41.4 202.8 -41.4Q199.2 -41.4 196.5 -39.9Q193.8 -38.4 191.9 -35.2L182.1 -38.8Q183.7 -42.1 186.4 -45Q189 -47.8 193.1 -49.5Q197.1 -51.2 202.8 -51.2Q210.1 -51.2 215 -48.4Q219.9 -45.5 222.2 -40.2Q224.6 -34.9 224.6 -27.4L224.3 0L214 0L213.7 -6.1Q211.7 -2.6 208.2 -0.7Q204.6 1.2 199.6 1.2ZM201 -8.2Q204.7 -8.2 207.6 -9.9Q210.4 -11.5 212 -14.3Q213.5 -17.1 213.5 -20.5L213.5 -21.5L204.2 -21.5Q197.5 -21.5 194.8 -19.7Q192.1 -17.8 192.1 -14.4Q192.1 -11.5 194.5 -9.9Q196.8 -8.2 201 -8.2ZM276.6 0L276.6 -59.4L255.1 -59.4L255.1 -70L309.7 -70L309.7 -59.4L288.2 -59.4L288.2 0ZM340.2 0L311.9 -70L324.2 -70L346.5 -13.6L368.8 -70L381.2 -70L352.9 0Z');

// ---- salida web ----
const pub = join(ROOT, 'public', 'icons');
writePng(join(pub, 'icon-192.png'), 192, 192, iconFn(192, 'rounded', 1));
writePng(join(pub, 'icon-512.png'), 512, 512, iconFn(512, 'rounded', 1));
// maskable: fondo a sangre y marca dentro de la zona segura (círculo del 80 %)
writePng(join(pub, 'icon-maskable-512.png'), 512, 512, iconFn(512, 'full', 1), true);
writePng(join(pub, 'apple-touch-icon.png'), 180, 180, iconFn(180, 'full', 1), true);
const svg = (rx) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512"${rx ? ` rx="${rx}"` : ''} fill="#17344B"/><path fill="#FFA64D" fill-rule="evenodd" d="${MARK_PATH}"/></svg>\n`;
writeFileSync(join(pub, 'icon.svg'), svg(115));
writeFileSync(join(pub, 'icon-maskable.svg'), svg(0));
writeFileSync(join(ROOT, 'public', 'favicon.svg'), svg(115));

// ---- salida iPhone ----
const appIcon = join(ROOT, 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset');
if (existsSync(appIcon)) writePng(join(appIcon, 'AppIcon-512@2x.png'), 1024, 1024, iconFn(1024, 'full', 1), true);

// ---- salida Android ----
const res = join(ROOT, 'android', 'app', 'src', 'main', 'res');
if (existsSync(res)) {
  const legacy = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
  for (const [d, px] of Object.entries(legacy)) {
    const dir = join(res, 'mipmap-' + d);
    writePng(join(dir, 'ic_launcher.png'), px, px, iconFn(px, 'rounded', 1));
    writePng(join(dir, 'ic_launcher_round.png'), px, px, iconFn(px, 'circle', 0.92));
    const fg = Math.round((px / 48) * 108);
    // primer plano adaptable: lienzo 108dp, contenido dentro de los 66dp centrales
    writePng(join(dir, 'ic_launcher_foreground.png'), fg, fg, iconFn(fg, 'none', 0.68));
  }
  writeFileSync(
    join(res, 'values', 'ic_launcher_background.xml'),
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#17344B</color>\n</resources>\n',
  );
  for (const f of [join(res, 'drawable-v24', 'ic_launcher_foreground.xml'), join(res, 'drawable', 'ic_launcher_background.xml')]) {
    if (existsSync(f)) rmSync(f);
  }
  // splash (mismas medidas que las existentes)
  for (const dir of readdirSync(res)) {
    if (!/^drawable(-(land|port))?(-[a-z]*dpi)?$/.test(dir)) continue;
    const p = join(res, dir, 'splash.png');
    if (!existsSync(p)) continue;
    const dims = { drawable: [480, 320] };
    const m = /^drawable-(land|port)-(\w+)$/.exec(dir);
    let w = 480, h = 320;
    if (m) {
      const scale = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 }[m[2]] || 1;
      w = m[1] === 'land' ? 480 * scale : 320 * scale;
      h = m[1] === 'land' ? 320 * scale : 480 * scale;
    } else if (dims[dir]) [w, h] = dims[dir];
    const side = Math.min(w, h);
    const gs = side * 0.46;
    writePng(p, w, h, (px, py) => {
      const u = (px - (w - gs) / 2) / gs, v = (py - (h - gs) / 2) / gs;
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
        const g = glyph(u, v, 1.0);
        if (g) return [g[0], g[1], g[2], 1];
      }
      return [BG[0], BG[1], BG[2], 1];
    }, true);
  }
  // banner de Leanback (Fire TV): 320x180 dp → xhdpi 640x360 → se usa un único drawable-xhdpi
  const bw = 640, bh = 360;
  const gsz = 300; // lienzo de la marca; la gota ocupa 268/512 de ancho
  const k = 0.92; // escala del texto
  const gap = 26;
  const markW = (gsz * (MARK.x1 - MARK.x0)) / 512;
  const left = (bw - markW - gap - (WORD.x1 - WORD.x0) * k) / 2;
  const gx = left - (gsz * MARK.x0) / 512;
  const tx = left + markW + gap - WORD.x0 * k;
  const base = bh / 2 + 35 * k; // versales de 70, centradas
  writePng(join(res, 'drawable-xhdpi', 'banner.png'), bw, bh, (px, py) => {
    const c = glyph((px - gx) / gsz, (py - (bh - gsz) / 2) / gsz, 1) || (inside(WORD, (px - tx) / k, (py - base) / k) ? PAPER : BG);
    return [c[0], c[1], c[2], 1];
  }, true);
}
console.log('Iconos generados.');
