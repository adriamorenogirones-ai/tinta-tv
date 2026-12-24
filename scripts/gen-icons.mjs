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
const BG = [18, 47, 69]; // #122F45
const OCRE = [255, 166, 77]; // #FFA64D
const BONE = [237, 234, 228]; // #EDEAE4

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

function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
/** Distancia con signo a un rectángulo redondeado centrado en el origen (semiejes hx, hy, radio r). */
function sdRound(px, py, hx, hy, r) {
  const qx = Math.abs(px) - hx + r;
  const qy = Math.abs(py) - hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/**
 * Marca de Tinta TV: una "pantalla" (rectángulo de esquinas casi rectas con trazo grueso hueso) y una gota de tinta
 * ocre sólida en su esquina inferior derecha. Plano: sin degradados ni brillos.
 * Geometría en unidades del lienzo cuadrado (0..1) con s = 1: marco exterior 0.84 x 0.64 centrado, trazo 0.085.
 * (u, v) en unidades relativas al lienzo (0..1), s = escala de la marca.
 */
const MARK = { hx: 0.42, hy: 0.32, r: 0.05, stroke: 0.085, dx: 0.12, dy: 0.06, dr: 0.105 };
function glyph(u, v, s) {
  const x = (u - 0.5) / s;
  const y = (v - 0.5) / s;
  const d = sdRound(x, y, MARK.hx, MARK.hy, MARK.r);
  if (d <= 0 && d >= -MARK.stroke) return BONE;
  if (Math.hypot(x - MARK.dx, y - MARK.dy) <= MARK.dr) return OCRE;
  return null;
}

/** Fondo: 'rounded' (esquinas transparentes), 'full' (a sangre), 'circle', 'none' (solo pictograma). */
function iconFn(size, bgMode, glyphScale) {
  return (px, py) => {
    const u = px / size, v = py / size;
    let base = null;
    if (bgMode !== 'none') {
      let inside = true;
      if (bgMode === 'rounded') inside = sdRound(u - 0.5, v - 0.5, 0.5, 0.5, 0.06) <= 0;
      else if (bgMode === 'circle') inside = Math.hypot(u - 0.5, v - 0.5) <= 0.5;
      if (!inside) return null;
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

// ---- "Tinta TV" en trazos propios (sin fuentes) para el banner de Leanback ----
// Unidades: altura de versal 4 (y hacia abajo, línea base en y = 4), altura de x = 2,7. Cada letra: ancho y trazos (polilíneas).
function arc(cx, cy, rx, ry, a0, a1, n) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}
const LETTERS = {
  T: { w: 2.2, strokes: [[[0, 0], [2.2, 0]], [[1.1, 0], [1.1, 4]]] },
  i: { w: 0, strokes: [[[0, 1.3], [0, 4]], [[0, 0.1], [0, 0.12]]] },
  n: { w: 1.9, strokes: [[[0, 1.3], [0, 4]], arc(0.95, 2.4, 0.95, 1.1, 180, 360, 12).concat([[1.9, 4]])] },
  t: { w: 1.5, strokes: [[[0.6, 0.2], [0.6, 3.3]].concat(arc(1.25, 3.3, 0.65, 0.7, 180, 90, 6)), [[0, 1.3], [1.5, 1.3]]] },
  a: { w: 2.2, strokes: [arc(0.9, 2.65, 1.35, 1.35, 0, 360, 28), [[2.25, 1.3], [2.25, 4]]] },
  V: { w: 2.4, strokes: [[[0, 0], [1.2, 4], [2.4, 0]]] },
};
function distSeg(px, py, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}
/** Posiciona 'Tinta TV' (unidades) y devuelve [{x0, ch}] más el ancho total. */
function layoutWordmark() {
  const items = [];
  let x = 0;
  for (const ch of 'Tinta TV') {
    if (ch === ' ') { x += 1.3; continue; }
    items.push({ x0: x, ch });
    x += LETTERS[ch].w + 0.85;
  }
  return { items, width: x - 0.85 };
}
const WM = layoutWordmark();
function wordmark(px, py, ox, oy, u, half) {
  for (const it of WM.items) {
    for (const st of LETTERS[it.ch].strokes) {
      for (let i = 0; i + 1 < st.length; i++) {
        const a = [ox + (it.x0 + st[i][0]) * u, oy + st[i][1] * u];
        const b = [ox + (it.x0 + st[i + 1][0]) * u, oy + st[i + 1][1] * u];
        if (distSeg(px, py, a, b) <= half) return true;
      }
    }
  }
  return false;
}

// ---- salida web ----
const pub = join(ROOT, 'public', 'icons');
writePng(join(pub, 'icon-192.png'), 192, 192, iconFn(192, 'rounded', 0.9));
writePng(join(pub, 'icon-512.png'), 512, 512, iconFn(512, 'rounded', 0.9));
// maskable: fondo a sangre y marca dentro de la zona segura (círculo del 80 %: 0,528 * 0,72 < 0,4)
writePng(join(pub, 'icon-maskable-512.png'), 512, 512, iconFn(512, 'full', 0.72), true);
writePng(join(pub, 'apple-touch-icon.png'), 180, 180, iconFn(180, 'full', 0.82), true);
const num = (n) => String(Math.round(n * 1000) / 1000);
/** Marca en SVG sobre un lienzo de `size` px, escalada por `s`. */
function svgMark(size, s) {
  const c = size / 2;
  const k = size * s;
  const w = 2 * MARK.hx * k - MARK.stroke * k;
  const hgt = 2 * MARK.hy * k - MARK.stroke * k;
  return (
    `<rect x="${num(c - MARK.hx * k + (MARK.stroke * k) / 2)}" y="${num(c - MARK.hy * k + (MARK.stroke * k) / 2)}" width="${num(w)}" height="${num(hgt)}" rx="${num((MARK.r - MARK.stroke / 2) * k)}" fill="none" stroke="#EDEAE4" stroke-width="${num(MARK.stroke * k)}"/>` +
    `<circle cx="${num(c + MARK.dx * k)}" cy="${num(c + MARK.dy * k)}" r="${num(MARK.dr * k)}" fill="#FFA64D"/>`
  );
}
const head = (vb) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}">`;
writeFileSync(join(pub, 'icon.svg'), `${head(512)}<rect width="512" height="512" rx="24" fill="#122F45"/>${svgMark(512, 0.9)}</svg>\n`);
writeFileSync(join(pub, 'icon-maskable.svg'), `${head(512)}<rect width="512" height="512" fill="#122F45"/>${svgMark(512, 0.72)}</svg>\n`);
// favicon: marca más grande para que se lea a 16 px (el trazo y la gota se mantienen sólidos)
writeFileSync(join(ROOT, 'public', 'favicon.svg'), `${head(64)}<rect width="64" height="64" rx="6" fill="#122F45"/>${svgMark(64, 1.08)}</svg>\n`);

// ---- salida iPhone ----
const appIcon = join(ROOT, 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset');
if (existsSync(appIcon)) writePng(join(appIcon, 'AppIcon-512@2x.png'), 1024, 1024, iconFn(1024, 'full', 0.82), true);

// ---- salida Android ----
const res = join(ROOT, 'android', 'app', 'src', 'main', 'res');
if (existsSync(res)) {
  const legacy = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
  for (const [d, px] of Object.entries(legacy)) {
    const dir = join(res, 'mipmap-' + d);
    writePng(join(dir, 'ic_launcher.png'), px, px, iconFn(px, 'rounded', 0.9));
    writePng(join(dir, 'ic_launcher_round.png'), px, px, iconFn(px, 'circle', 0.78));
    const fg = Math.round((px / 48) * 108);
    // primer plano adaptable: lienzo 108dp, contenido dentro de los 66dp centrales
    writePng(join(dir, 'ic_launcher_foreground.png'), fg, fg, iconFn(fg, 'none', 0.56));
  }
  writeFileSync(
    join(res, 'values', 'ic_launcher_background.xml'),
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#122F45</color>\n</resources>\n',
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
    const gs = side * 0.34;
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
  const u = 17; // píxeles por unidad del texto (versal = 4 u)
  const half = 3.8; // semitrazo
  const textW = WM.width * u;
  const gsz = 190;
  const gap = 38;
  // se centra lo visible: el marco ocupa 0,84 del lienzo de la marca
  const frameL = (bw - (0.84 * gsz + gap + textW)) / 2;
  const gx = frameL - 0.08 * gsz;
  const tx = frameL + 0.84 * gsz + gap;
  const ty = (bh - u * 4) / 2;
  writePng(join(res, 'drawable-xhdpi', 'banner.png'), bw, bh, (px, py) => {
    const gu = (px - gx) / gsz, gv = (py - (bh - gsz) / 2) / gsz;
    if (gu >= 0 && gu <= 1 && gv >= 0 && gv <= 1) {
      const g = glyph(gu, gv, 1.0);
      if (g) return [g[0], g[1], g[2], 1];
    }
    if (wordmark(px, py, tx, ty, u, half)) return [BONE[0], BONE[1], BONE[2], 1];
    return [BG[0], BG[1], BG[2], 1];
  }, true);
}
console.log('Iconos generados.');
