#!/usr/bin/env node
/**
 * U13 · Genera capacitor.config.json a partir de scripts/capacitor.config.template.json y de la variable de entorno
 * TINTA_WEB_URL. Sin dependencias (solo módulos de Node).
 *
 *   TINTA_WEB_URL=https://midominio.com/tinta/ npm run apk      (también npm run cap:sync)
 *
 * - Sin TINTA_WEB_URL: el APK lleva todo dentro (como siempre): capacitor.config.json = la plantilla.
 * - Con TINTA_WEB_URL: server.url = ORIGEN de esa URL (https://host[:puerto], sin ruta; ver abajo) y la ruta va en
 *   plugins.TintaShell.startPath. El APK carga la web publicada y, si no responde, vuelve a la copia instalada.
 *
 * Por qué server.url lleva solo el origen: Capacitor 6 lo usa tal cual como regla de origen del puente JS
 * (Bridge.setAllowedOriginRules → WebViewCompat.addWebMessageListener) y esa API solo admite "esquema://host[:puerto]".
 * Con una ruta, Capacitor captura la excepción y recurre a addJavascriptInterface, que expone el puente a cualquier
 * origen y marco. MainActivity.java une origen + startPath al navegar.
 *
 * También escribe android/app/src/main/assets/local/capacitor.config.json: la configuración "solo copia instalada" que
 * MainActivity usa como respaldo (CapConfig.loadFromAssets(this, "local")). `cap sync` no borra esa carpeta.
 *
 * server.allowNavigation NO se toca a propósito: con server.url, Bridge.launchIntent deja navegar al mismo host y
 * esquema de server.url sin más, y cada entrada de allowNavigation ampliaría los orígenes con acceso al puente nativo.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ENV_NAME = 'TINTA_WEB_URL';
const MAX_URL_LENGTH = 300;
const LOCAL_CONFIG_REL = 'android/app/src/main/assets/local/capacitor.config.json';

function fail(error) {
  return { ok: false, error };
}

function isIpLiteral(host) {
  if (host.indexOf(':') >= 0 || host.charAt(0) === '[') return true;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || /^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host);
}

/**
 * Valida la URL de la web publicada. Devuelve {ok:true, origin, startPath, url} o {ok:false, error}.
 * Exige https, sin usuario/contraseña, sin consulta (?) ni fragmento (#), host con nombre (ni IP ni localhost),
 * y una ruta de carpeta (no un archivo). `startPath` siempre empieza y acaba en "/".
 */
export function validateWebUrl(raw) {
  if (typeof raw !== 'string') return fail('La URL debe ser un texto.');
  const text = raw.trim();
  if (text === '') return fail('La URL está vacía.');
  if (text.length > MAX_URL_LENGTH) return fail('La URL es demasiado larga (máximo ' + MAX_URL_LENGTH + ' caracteres).');
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f-\u009f]/.test(text)) return fail('La URL no puede contener espacios ni caracteres de control.');
  if (/^http:\/\//i.test(text)) return fail('Solo se admite https:// (la web tiene acceso a funciones nativas de la app, así que debe ir cifrada).');
  if (!/^https:\/\//i.test(text)) return fail('La URL debe empezar por https://');
  if (text.indexOf('#') >= 0) return fail('La URL no puede llevar fragmento (#...).');
  if (text.indexOf('?') >= 0) return fail('La URL no puede llevar parámetros (?...). Usa solo la carpeta donde está index.html.');
  let u;
  try {
    u = new URL(text);
  } catch (_e) {
    return fail('La URL no es válida.');
  }
  if (u.protocol !== 'https:') return fail('La URL debe empezar por https://');
  if (u.username !== '' || u.password !== '' || /^https:\/\/[^/]*@/i.test(text)) return fail('La URL no puede llevar usuario ni contraseña.');
  const host = u.hostname.toLowerCase();
  if (host === '') return fail('Falta el nombre del servidor.');
  if (isIpLiteral(host)) return fail('Usa un nombre de dominio, no una dirección IP (el certificado https no coincidiría).');
  if (host === 'localhost' || /\.localhost$/.test(host)) return fail('localhost no es una web publicada.');
  if (!/^[a-z0-9.-]+$/.test(host) || host.indexOf('.') < 0 || /^\.|\.$|\.\./.test(host)) {
    return fail('El nombre del servidor no es válido (debe ser tipo midominio.com).');
  }
  let path = u.pathname || '/';
  if (!/^\/[A-Za-z0-9._~%!$&'()*+,;=:@/-]*$/.test(path)) return fail('La ruta de la URL contiene caracteres no admitidos.');
  const last = path.slice(path.lastIndexOf('/') + 1);
  if (last !== '' && last.indexOf('.') >= 0) return fail('Pon la carpeta donde está index.html (por ejemplo https://midominio.com/tinta/), no el archivo.');
  if (path.charAt(path.length - 1) !== '/') path += '/';
  const origin = u.origin;
  return { ok: true, origin, startPath: path, url: origin + path };
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Plantilla + (opcional) URL validada → { config, local }.
 * `config` es el capacitor.config.json de la raíz; `local` es la misma configuración sin web remota (respaldo).
 */
export function buildConfigs(template, validated) {
  const local = clone(template);
  if (local.server) {
    delete local.server.url;
    if (Object.keys(local.server).length === 0) delete local.server;
  }
  if (local.plugins) {
    delete local.plugins.TintaShell;
  }
  const config = clone(local);
  if (validated && validated.ok) {
    config.server = Object.assign({}, config.server, { url: validated.origin });
    config.plugins = Object.assign({}, config.plugins, { TintaShell: { startPath: validated.startPath } });
  }
  return { config, local };
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

/**
 * Ejecuta el script. `io` permite probarlo: { env, root, log, error }. Devuelve el código de salida.
 */
export function run(io) {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const root = io.root ? resolve(io.root) : resolve(scriptDir, '..');
  const log = io.log || (() => undefined);
  const error = io.error || (() => undefined);
  const raw = io.env ? io.env[ENV_NAME] : undefined;
  let validated = null;
  if (typeof raw === 'string' && raw.trim() !== '') {
    validated = validateWebUrl(raw);
    if (!validated.ok) {
      error(ENV_NAME + ' no es válida: ' + validated.error);
      error('Ejemplo: ' + ENV_NAME + '=https://midominio.com/tinta/ npm run apk');
      return 1;
    }
  }
  let template;
  try {
    template = JSON.parse(readFileSync(join(scriptDir, 'capacitor.config.template.json'), 'utf8'));
  } catch (e) {
    error('No se pudo leer scripts/capacitor.config.template.json: ' + (e && e.message ? e.message : e));
    return 1;
  }
  const out = buildConfigs(template, validated);
  writeJson(join(root, 'capacitor.config.json'), out.config);
  if (existsSync(join(root, 'android', 'app', 'src', 'main'))) {
    writeJson(join(root, LOCAL_CONFIG_REL), out.local);
  }
  if (validated) {
    log('Modo: web publicada ' + validated.url + ' (si no responde, el APK usa la copia instalada).');
  } else {
    log('Modo: todo dentro del APK (sin ' + ENV_NAME + ').');
  }
  return 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const ri = args.indexOf('--root');
  const code = run({
    env: process.env,
    root: ri >= 0 ? args[ri + 1] : undefined,
    log: (m) => console.log('[cap-config] ' + m),
    error: (m) => console.error('[cap-config] ' + m),
  });
  process.exit(code);
}
