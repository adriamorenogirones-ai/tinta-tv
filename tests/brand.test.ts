import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '..');
const read = (p: string): string => readFileSync(resolve(root, p), 'utf8');

describe('nombre de la app: Tinta TV', () => {
  it('manifest, index.html y Capacitor', () => {
    const m = JSON.parse(read('public/manifest.webmanifest'));
    expect(m.name).toBe('Tinta TV');
    expect(m.short_name).toBe('Tinta TV');
    const html = read('index.html');
    expect(html).toContain('<title>Tinta TV</title>');
    expect(html).toContain('name="apple-mobile-web-app-title" content="Tinta TV"');
    const cap = JSON.parse(read('capacitor.config.json'));
    expect(cap.appName).toBe('Tinta TV');
    expect(cap.appId).toBe('app.tintatv.player');
  });
  it('Android: nombre y paquete', () => {
    const s = read('android/app/src/main/res/values/strings.xml');
    expect(s).toContain('<string name="app_name">Tinta TV</string>');
    expect(s).toContain('<string name="title_activity_main">Tinta TV</string>');
    const g = read('android/app/build.gradle');
    expect(g).toContain('namespace "app.tintatv.player"');
    expect(g).toContain('applicationId "app.tintatv.player"');
    expect(existsSync(resolve(root, 'android/app/src/main/java/app/tintatv/player/MainActivity.java'))).toBe(true);
    expect(existsSync(resolve(root, 'android/app/src/main/java/app/canal'))).toBe(false);
  });
  it('iconos generados y favicon', () => {
    for (const f of ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png', 'icon.svg', 'icon-maskable.svg']) {
      expect(existsSync(resolve(root, 'public/icons', f))).toBe(true);
    }
    expect(read('public/favicon.svg')).toContain('#C8A15A');
  });
});
