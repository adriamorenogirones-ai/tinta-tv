import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { buildConfigs, run, validateWebUrl } from '../scripts/cap-config.mjs';

const TEMPLATE = JSON.parse(readFileSync(join(__dirname, '..', 'scripts', 'capacitor.config.template.json'), 'utf8')) as Record<string, any>;

function ok(url: string): { ok: true; origin: string; startPath: string; url: string } {
  const r = validateWebUrl(url);
  if (!r.ok) throw new Error('debía ser válida: ' + url + ' → ' + r.error);
  return r;
}

function bad(url: unknown): string {
  const r = validateWebUrl(url);
  if (r.ok) throw new Error('debía ser rechazada: ' + String(url));
  return r.error;
}

describe('validateWebUrl', () => {
  it('acepta https con dominio, con y sin ruta, y normaliza', () => {
    expect(ok('https://tinta.example.com')).toMatchObject({ origin: 'https://tinta.example.com', startPath: '/', url: 'https://tinta.example.com/' });
    expect(ok('https://tinta.example.com/')).toMatchObject({ startPath: '/' });
    expect(ok('https://User.GitHub.io/tinta')).toMatchObject({ origin: 'https://user.github.io', startPath: '/tinta/' });
    expect(ok('  https://a.b.com/x/y/  ')).toMatchObject({ startPath: '/x/y/' });
    expect(ok('https://a.b.com:8443/tinta/')).toMatchObject({ origin: 'https://a.b.com:8443', startPath: '/tinta/' });
    expect(ok('https://a.b.com:443/')).toMatchObject({ origin: 'https://a.b.com' });
    expect(ok('HTTPS://A.B.COM/')).toMatchObject({ origin: 'https://a.b.com' });
  });

  it('rechaza http (no cifrado) y otros esquemas', () => {
    expect(bad('http://tinta.example.com')).toMatch(/https/);
    expect(bad('ftp://tinta.example.com')).toMatch(/https/);
    expect(bad('//tinta.example.com')).toMatch(/https/);
    expect(bad('tinta.example.com')).toMatch(/https/);
    expect(bad('javascript:alert(1)')).toMatch(/https/);
    expect(bad('file:///etc/passwd')).toMatch(/https/);
  });

  it('rechaza credenciales, fragmento y parámetros', () => {
    expect(bad('https://user:pass@tinta.example.com/')).toMatch(/usuario/);
    expect(bad('https://user@tinta.example.com/')).toMatch(/usuario/);
    expect(bad('https://@tinta.example.com/')).toMatch(/usuario/);
    expect(bad('https://tinta.example.com/#cfg=abc')).toMatch(/fragmento/);
    expect(bad('https://tinta.example.com/?a=1')).toMatch(/parámetros/);
    expect(bad('https://tinta.example.com/?token=secreto#x')).toMatch(/fragmento/);
  });

  it('rechaza IP, localhost y nombres sin dominio', () => {
    expect(bad('https://192.168.1.5/')).toMatch(/IP/);
    expect(bad('https://127.0.0.1:8443/')).toMatch(/IP/);
    expect(bad('https://[::1]/')).toMatch(/IP/);
    expect(bad('https://2130706433/')).toMatch(/IP/);
    expect(bad('https://localhost/')).toMatch(/localhost/);
    expect(bad('https://app.localhost/')).toMatch(/localhost/);
    expect(bad('https://intranet/')).toMatch(/nombre/);
  });

  it('rechaza vacíos, tipos raros, espacios, rutas de archivo y rutas con caracteres no admitidos', () => {
    expect(bad('')).toMatch(/vacía/);
    expect(bad('   ')).toMatch(/vacía/);
    expect(bad(undefined)).toMatch(/texto/);
    expect(bad(42)).toMatch(/texto/);
    expect(bad('https://a b.com/')).toMatch(/espacios/);
    expect(bad('https://a.com/\u0007')).toMatch(/espacios/);
    expect(bad('https://tinta.example.com/index.html')).toMatch(/carpeta/);
    expect(bad('https://tinta.example.com/tinta/app.js')).toMatch(/carpeta/);
    expect(bad('https://tinta.example.com/a|b/')).toMatch(/caracteres|válida/);
    expect(ok('https://tinta.example.com/ñ/').startPath).toBe('/%C3%B1/');
    expect(bad('https://' + 'a'.repeat(300) + '.com/')).toMatch(/larga/);
  });

  it('un nombre con caracteres raros no pasa (o se normaliza a punycode válido)', () => {
    const r = validateWebUrl('https://tintá.example.com/');
    if (r.ok) expect(r.origin).toMatch(/^https:\/\/[a-z0-9.-]+$/);
    else expect(r.error.length).toBeGreaterThan(0);
  });

  it('normaliza ".." de la ruta sin salir del host', () => {
    expect(ok('https://a.b.com/x/../y/')).toMatchObject({ startPath: '/y/' });
  });
});

describe('buildConfigs', () => {
  it('sin URL: la plantilla tal cual (todo dentro del APK) y sin server.url ni TintaShell', () => {
    const { config, local } = buildConfigs(TEMPLATE, null);
    expect(config).toEqual(TEMPLATE);
    expect(config.server.url).toBeUndefined();
    expect(config.plugins.TintaShell).toBeUndefined();
    expect(local).toEqual(config);
  });

  it('con URL: server.url = origen (sin ruta), startPath en TintaShell, sin allowNavigation, local intacto', () => {
    const { config, local } = buildConfigs(TEMPLATE, ok('https://user.github.io/tinta'));
    expect(config.server.url).toBe('https://user.github.io');
    expect(config.plugins.TintaShell).toEqual({ startPath: '/tinta/' });
    expect(config.server.allowNavigation).toBeUndefined();
    expect(config.server.androidScheme).toBe('http');
    expect(config.android.allowMixedContent).toBe(true);
    expect(config.plugins.CapacitorHttp).toEqual({ enabled: false });
    expect(local).toEqual(TEMPLATE);
  });

  it('no modifica la plantilla de entrada', () => {
    const before = JSON.stringify(TEMPLATE);
    buildConfigs(TEMPLATE, ok('https://a.b.com/'));
    expect(JSON.stringify(TEMPLATE)).toBe(before);
  });
});

describe('run (escritura de ficheros)', () => {
  const dirs: string[] = [];
  function project(withAndroid: boolean): string {
    const d = mkdtempSync(join(tmpdir(), 'tinta-capcfg-'));
    dirs.push(d);
    if (withAndroid) mkdirSync(join(d, 'android', 'app', 'src', 'main'), { recursive: true });
    return d;
  }
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
  });
  const read = (p: string): Record<string, any> => JSON.parse(readFileSync(p, 'utf8'));

  it('sin variable: escribe la configuración "todo dentro" y la copia local', () => {
    const d = project(true);
    const logs: string[] = [];
    expect(run({ env: {}, root: d, log: (m) => logs.push(m) })).toBe(0);
    expect(read(join(d, 'capacitor.config.json')).server.url).toBeUndefined();
    expect(read(join(d, 'android/app/src/main/assets/local/capacitor.config.json'))).toEqual(TEMPLATE);
    expect(logs.join(' ')).toMatch(/todo dentro/);
  });

  it('variable vacía o solo espacios = sin variable', () => {
    const d = project(false);
    expect(run({ env: { TINTA_WEB_URL: '   ' }, root: d })).toBe(0);
    expect(read(join(d, 'capacitor.config.json')).server.url).toBeUndefined();
    expect(existsSync(join(d, 'android'))).toBe(false);
  });

  it('con URL válida: server.url y TintaShell en la raíz; la copia local sigue sin web remota', () => {
    const d = project(true);
    const logs: string[] = [];
    expect(run({ env: { TINTA_WEB_URL: 'https://tinta.example.com/app' }, root: d, log: (m) => logs.push(m) })).toBe(0);
    const cfg = read(join(d, 'capacitor.config.json'));
    expect(cfg.server.url).toBe('https://tinta.example.com');
    expect(cfg.plugins.TintaShell.startPath).toBe('/app/');
    const local = read(join(d, 'android/app/src/main/assets/local/capacitor.config.json'));
    expect(local.server.url).toBeUndefined();
    expect(local.plugins.TintaShell).toBeUndefined();
    expect(logs.join(' ')).toMatch(/https:\/\/tinta\.example\.com\/app\//);
  });

  it('con URL inválida: código 1, mensaje claro y NO toca los ficheros', () => {
    const d = project(true);
    run({ env: {}, root: d });
    const before = readFileSync(join(d, 'capacitor.config.json'), 'utf8');
    const errs: string[] = [];
    expect(run({ env: { TINTA_WEB_URL: 'http://tinta.example.com' }, root: d, error: (m) => errs.push(m) })).toBe(1);
    expect(errs.join(' ')).toMatch(/TINTA_WEB_URL no es válida/);
    expect(readFileSync(join(d, 'capacitor.config.json'), 'utf8')).toBe(before);
  });

  it('volver a ejecutar sin variable quita la web remota', () => {
    const d = project(true);
    run({ env: { TINTA_WEB_URL: 'https://tinta.example.com/' }, root: d });
    run({ env: {}, root: d });
    expect(read(join(d, 'capacitor.config.json')).server.url).toBeUndefined();
    expect(read(join(d, 'capacitor.config.json')).plugins.TintaShell).toBeUndefined();
  });

  it('CLI real: sale con 1 ante una URL inválida y con 0 ante una válida', () => {
    const d = project(true);
    const script = join(__dirname, '..', 'scripts', 'cap-config.mjs');
    const badRun = spawnSync(process.execPath, [script, '--root', d], { env: { ...process.env, TINTA_WEB_URL: 'https://u:p@x.com/' }, encoding: 'utf8' });
    expect(badRun.status).toBe(1);
    expect(badRun.stderr).toMatch(/usuario/);
    const out = execFileSync(process.execPath, [script, '--root', d], { env: { ...process.env, TINTA_WEB_URL: 'https://x.com/t/' }, encoding: 'utf8' });
    expect(out).toMatch(/web publicada https:\/\/x\.com\/t\//);
    expect(read(join(d, 'capacitor.config.json')).server.url).toBe('https://x.com');
  });
});
