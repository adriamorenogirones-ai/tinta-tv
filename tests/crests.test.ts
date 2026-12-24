import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { crestUrl, leagueUrl } from '../src/crests';
import { nativeLogoSrc } from '../src/ui/logo';

// Tal como los escribe la guía (jornadas 17 y 19 de la temporada 2026/27).
const GUIDE =
  'AD Ceuta FC|Albacete BP|Athletic Club|Atlético de Madrid|FC Barcelona|Real Betis|Burgos CF|CA Osasuna|CD Castellón|CD Eldense|CD Leganés|CD Tenerife|CE Sabadell|Celta Fortuna|Cádiz CF|Córdoba CF|RC Deportivo|Deportivo Alavés|Elche CF|RCD Espanyol de Barcelona|FC Andorra|Getafe CF|Girona FC|Granada CF|Levante UD|Málaga CF|R. Racing Club|RC Celta|RCD Mallorca|Rayo Vallecano|Real Madrid|Real Oviedo|Real Sociedad|Real Sociedad B|Real Sporting|Real Valladolid CF|SD Eibar|Sevilla FC|UD Almería|UD Las Palmas|Valencia CF|Villarreal CF'.split('|');

// Nombres de la RFEF para la Primera Federación 2026/27.
const RFEF =
  'AD Mérida|Arenas Club|Athletic Club \'B\'|Barakaldo CF|CD Coria|CD Extremadura|CD Lugo|CD Mirandés|CP Cacereño|CyD Leonesa|Pontevedra CF|Racing Club Ferrol|RC Deportivo Fabril|Real Avilés Industrial|Real Unión Club|SD Ponferradina|UD Logroñés|UD Ourense|Unionistas de Salamanca CF|Zamora CF|AD Alcorcón|Águilas FC|Algeciras CF|Antequera CCF|Atlético Madrileño|CD Teruel|CE Europa|CF Rayo Majadahonda|FC Cartagena|Gimnàstic de Tarragona|Hércules de Alicante CF|Juventud de Torremolinos CF|Real Jaén CF|Real Madrid Castilla|Real Murcia CF|Real Zaragoza|SD Huesca|UD Ibiza|UE Sant Andreu|Villarreal CF \'B\''.split('|');

describe('escudos', () => {
  it('los 40 equipos de Primera Federación tienen el suyo, y los filiales el de su club', () => {
    expect(RFEF.length).toBe(40);
    expect(RFEF.filter((t) => !crestUrl(t, 'copa'))).toEqual([]);
    expect(crestUrl('Racing de Ferrol', 'copa')).toContain('racing-ferrol');
    expect(crestUrl('R. Racing Club', 'segunda')).not.toContain('ferrol');
    expect(crestUrl('Rayo Vallecano', 'laliga')).not.toContain('majadahonda');
    expect(crestUrl('Villarreal B', 'copa')).toContain('villarreal');
  });
  it('los 42 equipos de Primera y Segunda tienen el suyo', () => {
    expect(GUIDE.length).toBe(42);
    expect(GUIDE.filter((t) => !crestUrl(t, 'laliga'))).toEqual([]);
  });
  it('no confunde equipos parecidos', () => {
    expect(crestUrl('Deportivo Alavés', 'laliga')).toContain('alaves');
    expect(crestUrl('RCD Espanyol de Barcelona', 'laliga')).toContain('espanyol');
    expect(crestUrl('Real Sociedad', 'laliga')).toContain('real-sociedad');
    expect(crestUrl('Racing Club', 'ligas')).toBe('');
    expect(crestUrl('Andorra', 'selecciones')).toBe('');
    expect(crestUrl('Manchester City', 'champions')).toBe('');
  });
  it('cada archivo se usa y hay logo de las dos ligas', () => {
    const used = GUIDE.concat(RFEF).map((t) => crestUrl(t, 'laliga'));
    const files = readdirSync('src/img/escudos').filter((f) => f.indexOf('liga-') !== 0);
    expect(files.filter((f) => !used.some((u) => u.indexOf('/' + f) >= 0))).toEqual([]);
    expect(leagueUrl('laliga')).toContain('liga-laliga');
    expect(leagueUrl('segunda')).toContain('liga-segunda');
    expect(leagueUrl('champions')).toBe('');
    expect(leagueUrl('f1', 'Fórmula 1 · GP de España')).toContain('liga-f1');
    expect(leagueUrl('f1', 'Fórmula 2')).toBe('');
  });
});

describe('logos http en la app de Android', () => {
  it('pasan por la descarga propia; los https se cargan tal cual', () => {
    expect(nativeLogoSrc('http://h.example/a b.png?x=1&y=2', 'https://web.example')).toBe('https://web.example/__tinta_logo?u=http%3A%2F%2Fh.example%2Fa%20b.png%3Fx%3D1%26y%3D2');
    expect(nativeLogoSrc('https://h.example/a.png', 'https://web.example')).toBe('https://h.example/a.png');
  });
});
