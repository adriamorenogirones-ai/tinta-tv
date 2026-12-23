import { describe, expect, it } from 'vitest';
import { AUTO_REFRESH_MS, AUTO_RETRY_MS, autoGuideDue, autoGuideId, autoWindow, createGuideScanner, guideNameKey } from '../src/epgAuto';
import type { AutoDueInput } from '../src/epgAuto';

const same = (a: string, b: string): void => expect(guideNameKey(a), a + ' = ' + b).toBe(guideNameKey(b, true));

describe('guideNameKey', () => {
  it('empareja los nombres de un proveedor con los de la guía', () => {
    same('ES - LA 1 HD', 'La 1');
    same('ES - LA 1 HEVC', 'La 1 HD');
    same('|ES| Antena 3 FHD', 'Antena 3 HD');
    same('ES - M. LALIGA 1 FHD (1080P)', 'M+ LaLiga HD');
    same('ES - M. LALIGA 2 HD', 'M+ LaLiga 2 HD');
    same('M+ BALONCESTO 3 ᴴᴰ', 'M+ Baloncesto 3');
    same('Movistar Acción', 'M+ Acción HD');
    same('ES - #VAMOS HD', 'M+ Vamos HD');
    same('ES - A PUNT', 'À Punt');
    same('ES - 13 TV', 'TRECE');
    same('ES - FDF', 'Factoría de Ficción');
    same('3Cat Exclusiu (1080p) [Geo-blocked]', '3Cat Exclusiu');
  });
  it('no confunde canales parecidos', () => {
    expect(guideNameKey('LA 1')).not.toBe(guideNameKey('LA 2'));
    expect(guideNameKey('M. LALIGA')).not.toBe(guideNameKey('DAZN LALIGA'));
    expect(guideNameKey('M. LIGA DE CAMPEONES 1')).not.toBe(guideNameKey('M. LIGA DE CAMPEONES 11'));
    expect(guideNameKey('PT - DAZN 1')).not.toBe(guideNameKey('DAZN 1', true));
    expect(guideNameKey('Comedia (Rakuten TV)', true)).not.toBe(guideNameKey('Comedia'));
    expect(guideNameKey('MEGA')).toBe('mega');
    expect(guideNameKey('constructor')).toBe('constructor');
  });
  it('los separadores y los nombres vacíos no son canales', () => {
    expect(autoGuideId('##### ESP DEPORTES #####')).toBe('');
    expect(autoGuideId('')).toBe('');
    expect(autoGuideId('HD')).toBe('');
    expect(autoGuideId('ES - #VAMOS')).not.toBe('');
  });
});

const NOW = new Date(2026, 5, 10, 18, 0, 0).getTime();
const two = (n: number): string => (n < 10 ? '0' : '') + n;
function x(ms: number): string {
  const d = new Date(ms);
  return d.getUTCFullYear() + two(d.getUTCMonth() + 1) + two(d.getUTCDate()) + two(d.getUTCHours()) + two(d.getUTCMinutes()) + '00 +0000';
}
const H = 3600000;
const prog = (ch: string, from: number, title: string): string => `<programme start="${x(from)}" stop="${x(from + H)}" channel="${ch}">\n<title lang="es">${title}</title><desc>Una\n descripción</desc></programme>`;
const XML =
  '<?xml version="1.0"?>\n<tv>\n<channel id="La 1 HD"><display-name>La 1</display-name><display-name>La 1 SD</display-name></channel>' +
  '<channel id="Crimen&amp;Historia"><display-name>Crimen&amp;Historia</display-name></channel><channel id="Otro"><display-name>Otro</display-name></channel>' +
  prog('La 1 HD', NOW, 'Tom &amp; Jerry &#8211; ñ') + prog('Otro', NOW, 'No interesa') + prog('Crimen&amp;Historia', NOW, '<![CDATA[Caso & <1>]]>') +
  prog('La 1 HD', NOW + 9 * 24 * H, 'Muy tarde') + prog('La 1 HD', NOW - 9 * 24 * H, 'Muy viejo') + '</tv>';

function scan(xml: string, size: number): ReturnType<typeof createGuideScanner> {
  const s = createGuideScanner(new Set(['ES - LA 1 HEVC', 'Crimen & Historia', 'Sin guía'].map(autoGuideId)), autoWindow(NOW));
  for (let i = 0; i < xml.length; i += size) s.push(xml.slice(i, i + size));
  return s;
}

describe('createGuideScanner', () => {
  it('da lo mismo sea cual sea el tamaño del trozo', () => {
    for (const size of [1, 2, 7, 64, 1000, 1e6]) {
      const s = scan(XML, size);
      expect(s.programmes.map((p) => p.title), 'trozo ' + size).toEqual(['Tom & Jerry – ñ', 'Caso & <1>']);
      expect(s.programmes[0]).toMatchObject({ channelId: autoGuideId('La 1'), desc: 'Una descripción', start: NOW, stop: NOW + H });
      expect(s.isGuide()).toBe(true);
      expect(s.isComplete()).toBe(true);
    }
  });
  it('detecta una descarga cortada y algo que no es una guía', () => {
    expect(scan(XML.slice(0, -20), 50).isComplete()).toBe(false);
    expect(scan('<html><body>error</body></html>', 5).isGuide()).toBe(false);
  });
  it('no acumula memoria con un elemento que nunca se cierra', () => {
    const s = scan('<tv><programme start="1">' + 'a'.repeat(500000) + prog('La 1 HD', NOW, 'x') + '</tv>', 50000);
    expect(s.programmes.length).toBe(0);
    expect(s.isComplete()).toBe(true);
  });
});

describe('autoGuideDue', () => {
  const base: AutoDueInput = { enabled: true, hasChannels: true, meta: { auto: true, updatedAt: NOW }, newChannels: false, lastFailAt: 0, playing: false, now: NOW + H };
  it('descarga si no hay guía y renueva la automática cada 12 horas', () => {
    expect(autoGuideDue({ ...base, meta: null })).toBe(true);
    expect(autoGuideDue(base)).toBe(false);
    expect(autoGuideDue({ ...base, now: NOW + AUTO_REFRESH_MS })).toBe(true);
    expect(autoGuideDue({ ...base, newChannels: true })).toBe(true);
    expect(autoGuideDue({ ...base, now: NOW - H })).toBe(true);
  });
  it('viendo la tele espera, pero no deja que se agote', () => {
    expect(autoGuideDue({ ...base, playing: true, now: NOW + AUTO_REFRESH_MS })).toBe(false);
    expect(autoGuideDue({ ...base, playing: true, now: NOW + 3 * AUTO_REFRESH_MS })).toBe(true);
  });
  it('respeta el interruptor, los fallos recientes y las guías puestas a mano', () => {
    expect(autoGuideDue({ ...base, meta: null, enabled: false })).toBe(false);
    expect(autoGuideDue({ ...base, meta: null, hasChannels: false })).toBe(false);
    expect(autoGuideDue({ ...base, meta: null, lastFailAt: NOW + H - 1000 })).toBe(false);
    expect(autoGuideDue({ ...base, meta: null, lastFailAt: NOW, now: NOW + AUTO_RETRY_MS })).toBe(true);
    const manual = { auto: false, updatedAt: NOW };
    expect(autoGuideDue({ ...base, meta: manual, newChannels: true, now: NOW + 24 * H })).toBe(false);
    expect(autoGuideDue({ ...base, meta: manual, now: NOW + 48 * H })).toBe(true);
  });
});
