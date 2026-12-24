/** Escudos de Primera, Segunda y Primera Federación (temporada 2026/27) y logos de las dos ligas y de la Fórmula 1, por el nombre con el que salen en la guía. */
import { fold } from './tvLogic';

const FILES = import.meta.glob<string>('./img/escudos/*.png', { eager: true, query: '?url', import: 'default' });

/** archivo: nombres posibles, ya sin acentos ni siglas (ver `clubKey`). */
const CLUBS: { [file: string]: string } = {
  alaves: 'alaves|deportivo alaves',
  athletic: 'athletic|athletic bilbao|athletic b|bilbao athletic|athletic bilbao b',
  atletico: 'atletico|atletico madrid|atl madrid|at madrid|atletico madrileno|atletico madrid b',
  barcelona: 'barcelona|barca',
  celta: 'celta|celta vigo|celta fortuna|celta b',
  deportivo: 'deportivo|deportivo coruna|deportivo la coruna|depor|deportivo fabril|fabril',
  elche: 'elche',
  espanyol: 'espanyol|espanyol barcelona',
  getafe: 'getafe',
  levante: 'levante',
  malaga: 'malaga',
  osasuna: 'osasuna|atletico osasuna',
  racing: 'racing|racing santander|real racing|r racing',
  rayo: 'rayo|rayo vallecano|rayo vallecano madrid',
  betis: 'betis|real betis|real betis balompie',
  'real-madrid': 'real madrid|r madrid|real madrid castilla|rm castilla|castilla',
  'real-sociedad': 'real sociedad|r sociedad|real sociedad b|real sociedad ii',
  sevilla: 'sevilla',
  valencia: 'valencia',
  villarreal: 'villarreal|villarreal b',
  albacete: 'albacete|albacete balompie',
  almeria: 'almeria',
  burgos: 'burgos',
  sabadell: 'sabadell',
  castellon: 'castellon',
  ceuta: 'ceuta',
  cadiz: 'cadiz',
  cordoba: 'cordoba',
  eibar: 'eibar',
  eldense: 'eldense',
  andorra: 'andorra',
  girona: 'girona',
  granada: 'granada',
  'las-palmas': 'las palmas',
  leganes: 'leganes',
  mallorca: 'mallorca|real mallorca',
  oviedo: 'oviedo|real oviedo',
  valladolid: 'valladolid|real valladolid',
  sporting: 'sporting|sporting gijon|real sporting|real sporting gijon',
  tenerife: 'tenerife',
  // Primera Federación: para cuando suban, y para la Copa del Rey
  aguilas: 'aguilas',
  alcorcon: 'alcorcon',
  algeciras: 'algeciras',
  antequera: 'antequera|antequera ccf',
  arenas: 'arenas|arenas getxo',
  aviles: 'aviles|real aviles|aviles industrial|real aviles industrial',
  barakaldo: 'barakaldo',
  cacereno: 'cacereno|cp cacereno',
  cartagena: 'cartagena',
  coria: 'coria',
  'cultural-leonesa': 'cultural leonesa|cultural|cultural y deportiva leonesa|cyd leonesa',
  europa: 'europa',
  extremadura: 'extremadura',
  hercules: 'hercules|hercules alicante',
  huesca: 'huesca',
  ibiza: 'ibiza',
  jaen: 'jaen|real jaen',
  logrones: 'logrones',
  lugo: 'lugo',
  majadahonda: 'rayo majadahonda|majadahonda',
  merida: 'merida',
  mirandes: 'mirandes',
  murcia: 'murcia|real murcia',
  nastic: 'nastic|nastic tarragona|gimnastic|gimnastic tarragona',
  ourense: 'ourense',
  ponferradina: 'ponferradina',
  pontevedra: 'pontevedra',
  'racing-ferrol': 'racing ferrol',
  'real-union': 'real union|real union irun',
  'sant-andreu': 'sant andreu|ue sant andreu',
  teruel: 'teruel',
  torremolinos: 'torremolinos|juventud torremolinos',
  unionistas: 'unionistas|unionistas salamanca',
  zamora: 'zamora',
  zaragoza: 'zaragoza|real zaragoza',
};

const BY_KEY: { [key: string]: string } = Object.create(null);
Object.keys(CLUBS).forEach((f) => CLUBS[f].split('|').forEach((k) => (BY_KEY[k] = f)));

/** Competiciones en las que «Racing», «Granada» o «Andorra» son los clubes españoles y no otros del mismo nombre. */
const SPORTS = ['laliga', 'segunda', 'copa', 'champions', 'europa'];

function clubKey(name: string): string {
  return fold(name)
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(?:fc|cf|cd|ce|ud|sd|ad|rc|rcd|ca|bp|sad|club|de)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function file(name: string): string {
  return FILES['./img/escudos/' + name + '.png'] || '';
}

/** Dirección del escudo, o '' si el equipo no es de Primera, Segunda ni Primera Federación. */
export function crestUrl(team: string, sport: string): string {
  if (SPORTS.indexOf(sport) < 0) return '';
  const f = BY_KEY[clubKey(team)];
  return f ? file(f) : '';
}

/** Logo de la competición: LaLiga EA Sports, LaLiga Hypermotion y Fórmula 1 (no el de F2 y F3, que van en el mismo apartado). */
export function leagueUrl(sport: string, comp = ''): string {
  if (sport === 'f1' && /\bf(?:ormula|órmula)? ?[23]\b/i.test(comp)) return '';
  return sport === 'laliga' || sport === 'segunda' || sport === 'f1' ? file('liga-' + sport) : '';
}
