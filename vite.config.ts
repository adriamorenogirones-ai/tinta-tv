import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import { transformWithOxc } from 'vite';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/**
 * WebViews Chromium < 61 no soportan <script type="module">.
 * En build se emite un único bundle IIFE y se reescribe el HTML para cargarlo
 * como script clásico `defer` (sin type=module ni crossorigin).
 */
function classicScript(): Plugin {
  return {
    name: 'canal-classic-script',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml: {
     order: 'post',
     handler(html: string) {
      html = html.replace(/(<link\b[^>]*?)\s+crossorigin(="[^"]*")?/g, '$1');
      const tags: string[] = [];
      const stripped = html.replace(/[ \t]*<script\b[^>]*\bsrc="[^"]*"[^>]*><\/script>\n?/g, (m) => {
        tags.push(m.trim());
        return '';
      });
      const fixed = tags.map((t) =>
        t
          .replace(/\s+type="module"/, '')
          .replace(/\s+crossorigin(="[^"]*")?/, '')
          .replace(/<script\b/, '<script defer'),
      );
      return stripped.replace('</head>', '    ' + fixed.join('\n    ') + '\n  </head>');
     },
    },
  };
}


/**
 * Antepone src/polyfills.ts, ya transpilado, al principio del bundle IIFE (sin script inline: CSP `script-src 'self'`).
 * El bundler reordena módulos que cree sin efectos (Capacitor, hls.js se evalúan antes que un import de efecto), y en
 * un WebView sin Object.entries cualquier uso durante la evaluación fallaría antes de instalar los polyfills. Aquí el
 * orden queda garantizado por construcción y se comprueba: si el código no empieza por el polyfill, el build falla.
 */
const POLYFILL_MARK = 'Array.prototype.includes called on null or undefined';
function polyfillsFirst(): Plugin {
  return {
    name: 'canal-polyfills-first',
    apply: 'build',
    enforce: 'post',
    async renderChunk(code, chunk) {
      if (!chunk.isEntry) return null;
      const src = readFileSync(resolve(process.cwd(), 'src/polyfills.ts'), 'utf8');
      const out = await transformWithOxc(src, 'polyfills.ts', { lang: 'ts', target: 'es2015' });
      const body = out.code.replace(/^export\s+/gm, '').replace(/^export \{[^}]*\};?$/gm, '');
      const prefix = '(function(){' + body + '})();\n';
      if (body.indexOf(POLYFILL_MARK) < 0) throw new Error('canal-polyfills-first: el polyfill transpilado no contiene la marca esperada.');
      return { code: prefix + code, map: null };
    },
    writeBundle(opts, bundle) {
      for (const name of Object.keys(bundle)) {
        const item = bundle[name];
        if (item.type !== 'chunk' || !item.isEntry) continue;
        const text = readFileSync(join(opts.dir || 'dist', name), 'utf8');
        const mark = text.indexOf(POLYFILL_MARK);
        const first = text.search(/Object\.(entries|values)\(|\.padStart\(|\.padEnd\(/);
        if (mark < 0 || mark > 3000 || (first >= 0 && first < mark)) {
          throw new Error('canal-polyfills-first: los polyfills no van antes que el resto del bundle.');
        }
      }
    },
  };
}

/** En desarrollo Vite inyecta <style> en caliente: solo ahí se añade 'unsafe-inline' a style-src (el build no lo lleva). */
function devCsp(): Plugin {
  return {
    name: 'canal-dev-csp',
    apply: 'serve',
    transformIndexHtml(html: string) {
      return html.replace("style-src 'self';", "style-src 'self' 'unsafe-inline';");
    },
  };
}

/**
 * Escribe dist/sw.js a partir de public/sw.js con la lista real de ficheros del shell (nombres con hash incluidos)
 * y una versión derivada del contenido: cualquier cambio del build cambia sw.js y dispara la actualización del SW.
 */
function canalServiceWorker(): Plugin {
  let outDir = 'dist';
  let root = process.cwd();
  return {
    name: 'canal-sw',
    apply: 'build',
    enforce: 'post',
    configResolved(cfg) {
      root = cfg.root;
      outDir = resolve(cfg.root, cfg.build.outDir);
    },
    closeBundle() {
      const src = join(root, 'public', 'sw.js');
      if (!existsSync(src) || !existsSync(outDir)) return;
      const files: string[] = [];
      const walk = (dir: string): void => {
        for (const name of readdirSync(dir)) {
          const p = join(dir, name);
          if (statSync(p).isDirectory()) walk(p);
          else files.push(relative(outDir, p).split(sep).join('/'));
        }
      };
      walk(outDir);
      const shell = files
        .filter(
          (f) =>
            f === 'index.html' ||
            f === 'manifest.webmanifest' ||
            f === 'favicon.svg' ||
            f.indexOf('assets/') === 0 ||
            f.indexOf('icons/') === 0,
        )
        .sort();
      const hash = createHash('sha256');
      for (const f of shell) hash.update(f).update(readFileSync(join(outDir, f)));
      const version = hash.digest('hex').slice(0, 10);
      const list = ['./'].concat(shell);
      const code = readFileSync(src, 'utf8')
        .replace('/*__PRECACHE__*/[]', JSON.stringify(list))
        .replace("/*__VERSION__*/'sin-build'", JSON.stringify(version));
      writeFileSync(join(outDir, 'sw.js'), code);
      // version.json: lo consulta el APK con web remota (MainActivity/ShellProbe) antes de abrirla, para decidir entre la web
      // publicada y la copia instalada. Debe llevar "app":"tinta-tv" (así una página de error con 200 no cuenta como web viva).
      writeFileSync(join(outDir, 'version.json'), JSON.stringify({ app: 'tinta-tv', version }) + '\n');
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [devCsp(), classicScript(), polyfillsFirst(), canalServiceWorker()],
  build: {
    target: 'chrome49',
    cssTarget: 'chrome49',
    modulePreload: false,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        format: 'iife',
      },
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    passWithNoTests: true,
  },
});
