/** Un partido o una prueba: el más próximo en grande, los demás del inicio en una línea y, en Deportes, en tarjeta. */
import { crestUrl, leagueUrl } from '../crests';
import { formatHm } from '../epgLogic';
import type { HomeEvent } from '../guideData';
import { dayLabel, sportLabel } from '../sports';
import { h } from './dom';
import { openProgramme } from './programme';
import type { AppContext } from './shared';

const NS = 'http://www.w3.org/2000/svg';
const DAYS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
/** Colores de los escudos: todos dejan leer las iniciales en blanco. */
const CREST = ['#B3202E', '#1D4FB8', '#0F7A4B', '#6A2FA3', '#A34A00', '#0B6E86', '#8A1C5B', '#3B4A5E'];

/** «Real Madrid - Girona» → los dos equipos; null si no es un enfrentamiento. */
export function teamsOf(title: string): [string, string] | null {
  const p = title.split(/\s+(?:-|–|vs\.?|@)\s+/i);
  return p.length === 2 && p[0].length > 1 && p[1].length > 1 ? [p[0], p[1]] : null;
}

/** «Real Madrid» → «RM»; «Girona» → «GIR». */
export function crestText(name: string): string {
  const w = name.split(/[\s.]+/).filter((x) => x !== '' && !/^(?:de|del|la|el|fc|cf|cd|ud|sd|rc|rcd|ca|cb|club)$/i.test(x));
  if (w.length === 0) return name.slice(0, 3).toUpperCase();
  return (w.length === 1 ? w[0].slice(0, 3) : w[0].charAt(0) + w[1].charAt(0)).toUpperCase();
}

/** Escudo del club; si no lo tenemos, uno dibujado con sus iniciales. */
function crest(name: string, sport: string): Element {
  const url = crestUrl(name, sport);
  return url ? h('img', { class: 'ev-crest ev-crest-img', attrs: { src: url, alt: '', draggable: 'false' } }) : drawnCrest(name);
}

function drawnCrest(name: string): SVGSVGElement {
  let n = 0;
  for (let i = 0; i < name.length; i++) n = (n * 31 + name.charCodeAt(i)) >>> 0;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 48 56');
  svg.setAttribute('class', 'ev-crest');
  svg.setAttribute('aria-hidden', 'true');
  const shield = document.createElementNS(NS, 'path');
  shield.setAttribute('d', 'M24 2 45 8v22c0 12-9 19-21 24C12 49 3 42 3 30V8z');
  shield.setAttribute('fill', CREST[n % CREST.length]);
  shield.setAttribute('stroke', '#fff');
  shield.setAttribute('stroke-width', '2.5');
  const t = document.createElementNS(NS, 'text');
  t.setAttribute('x', '24');
  t.setAttribute('y', '32');
  t.textContent = crestText(name);
  svg.appendChild(shield);
  svg.appendChild(t);
  return svg;
}

/** «Hoy», «Mañana» o «En 3 días»: la fecha completa ya va abajo. */
function when(start: number, now: number): string {
  const l = dayLabel(start, now);
  if (l === 'Hoy' || l === 'Mañana') return l;
  const a = new Date(now);
  const b = new Date(start);
  return 'En ' + Math.round((new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime() - new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime()) / 86400000) + ' días';
}

export type CardKind = 'hero' | 'line' | 'card';

export function eventCard(app: AppContext, e: HomeEvent, key: string, onOpen?: () => void, kind: CardKind = 'card'): HTMLButtonElement {
  const now = Date.now();
  const on = e.start <= now;
  const over = e.stop <= now;
  const live = on && e.live && !over;
  const pill = over ? 'Terminado' : live ? 'En directo' : on ? 'Repetición' : when(e.start, now);
  const d = new Date(e.start);
  const hm = formatHm(e.start);
  const day = DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()];
  const ch = e.channel.name.replace(/^ES\s*[-|:]\s*/, '');
  const comp = e.sub.split(' · ')[0].replace(/^laliga/i, 'LaLiga') || sportLabel(e.sport);
  const teams = teamsOf(e.title);
  const span = (cls: string, text: string): HTMLElement => h('span', { class: cls, text });
  const pillEl = span('ev-pill', kind === 'card' ? pill : pill + (live || on ? '' : ', ' + hm));
  const league = leagueUrl(e.sport, e.sub + ' ' + e.title);
  const leagueEl = league ? h('span', { class: 'ev-league' }, h('img', { attrs: { src: league, alt: '', draggable: 'false' } })) : null;

  // Una carrera no tiene escudos: en la portada el logo de la competición ocupa su sitio.
  const big = kind === 'hero' && !teams ? leagueEl : null;
  if (big) big.classList.add('is-big');

  let parts: Array<HTMLElement | null>;
  if (kind === 'line') {
    const names = teams ? h('span', { class: 'ev-names' }, crest(teams[0], e.sport), span('ev-team', teams[0]), span('ev-dash', '–'), span('ev-team', teams[1]), crest(teams[1], e.sport)) : h('span', { class: 'ev-names' }, span('ev-title', e.title));
    parts = [names, span('ev-comp', comp), live || on ? pillEl : span('ev-when', (pill === 'Hoy' || pill === 'Mañana' ? pill : day) + ', ' + hm)];
  } else {
    const mid = teams
      ? h('span', { class: 'ev-mid' }, h('span', { class: 'ev-side' }, crest(teams[0], e.sport), span('ev-team', teams[0])), span('ev-vs', 'contra'), h('span', { class: 'ev-side' }, crest(teams[1], e.sport), span('ev-team', teams[1])))
      : h('span', { class: 'ev-mid' + (big ? ' ev-race' : '') }, big, span('ev-title', e.title));
    parts = [
      h('span', { class: 'ev-top' }, pillEl, big ? null : leagueEl, span('ev-comp', comp)),
      mid,
      h('span', { class: 'ev-foot' }, span('ev-ch', ch), kind === 'card' ? span('ev-when', day + ', ' + hm) : live ? span('ev-now', 'En juego, ver ahora') : null),
    ];
  }
  return h(
    'button',
    {
      class: 'ev-card ev-' + kind + (live ? ' is-live' : ''),
      attrs: { type: 'button', 'data-focus-key': key, 'aria-label': [e.title, e.sub, pill, hm, ch].join(', ') },
      on: {
        click: () => {
          if (onOpen) onOpen();
          openProgramme(app, { title: e.title, sub: e.sub, start: e.start, stop: e.stop, channel: e.channel });
        },
      },
    },
    ...parts,
  );
}
