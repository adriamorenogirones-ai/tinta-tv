/**
 * Páginas «Películas» y «Series» (categorías, buscador y carteles) y la ficha de un título.
 * Mando: OK en una categoría la abre y pasa a los carteles; OK en un cartel abre su ficha.
 */
import { mapKey } from '../nav';
import { getActiveList } from '../state';
import type { Playlist } from '../types';
import { continueList, forgetWatched, hasVod, isDone, loadCatalog, loadDetail, nextUp, posterUrl, resumeAt, searchVod, watchedOf } from '../vod';
import type { Catalog, VodDetail, VodItem, VodKind, Watched } from '../vod';
import { episodeLabel, playEpisode, playMovie } from '../vodPlay';
import type { VodTitle } from '../vodPlay';
import { imageSrc } from './logo';
import { clear, h } from './dom';
import { emptyState, registerKeyHook, registerPage, remPitch } from './shared';
import type { AppContext } from './shared';
import { createVirtualList } from './virtualList';

const CONT = '*seguir';
const MAX_RESULTS = 300;
/** Última categoría abierta, para volver a ella. */
const lastCat: { [k: string]: string } = {};
let current: VodTitle | null = null;

export function openVod(app: AppContext, t: VodTitle): void {
  current = t;
  app.openPage(t.kind === 'movie' ? 'movie' : 'serie');
}

function errText(e: unknown): string {
  return e && typeof (e as Error).message === 'string' ? (e as Error).message : 'No se ha podido conectar.';
}

function fromWatched(w: Watched): VodItem {
  return { kind: w.kind, id: w.id, title: w.title, year: w.year, poster: w.poster, rating: 0, category: '', ext: w.ext, key: '' };
}

/** Parte vista de un título (0 a 1). */
export function seenPart(w: Watched | null): number {
  const p = w ? w.pos[w.kind === 'movie' ? w.id : w.last] : undefined;
  return p && p[1] > 0 ? Math.min(1, p[0] / p[1]) : 0;
}

function mountCatalog(kind: VodKind, host: HTMLElement, app: AppContext): (() => void) | void {
  const p = getActiveList();
  if (!p || !hasVod(p)) {
    host.appendChild(
      emptyState({ icon: 'film', title: 'Esta lista no trae ' + (kind === 'movie' ? 'películas' : 'series'), text: 'Solo las listas con servidor, usuario y contraseña (Xtream) las incluyen.', actions: [{ label: 'Volver', primary: true, onClick: () => app.closePage() }] }),
    );
    return;
  }
  const list: Playlist = p;
  let destroyed = false;
  let cat: Catalog | null = null;
  let timer = 0;
  /** Último cartel con el foco. */
  let at = 0;
  const tv = app.mode() === 'tv';
  const memKey = list.id + kind;
  host.classList.add('page-fixed');

  const input = h('input', {
    class: 'input',
    attrs: { type: 'text', placeholder: kind === 'movie' ? 'Buscar película' : 'Buscar serie', 'aria-label': kind === 'movie' ? 'Buscar película' : 'Buscar serie', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', 'data-focus-key': 'vod-search' },
  });
  const cats = h('div', { class: 'vod-cats' });
  const grid = h('div', { class: 'vod-grid', attrs: { 'aria-label': kind === 'movie' ? 'Películas' : 'Series' } });
  const state = h('div', { class: 'vod-state', attrs: { role: 'status' } });
  const el = h('div', { class: 'vod' }, cats, h('div', { class: 'vod-main' }, input, state, grid));
  host.appendChild(el);

  const vl = createVirtualList<VodItem>(grid, {
    rowHeight: tv ? remPitch(14.6) : 220,
    columns: tv ? 6 : 3,
    overscan: 1,
    renderer: {
      create: () => {
        const img = h('img', { attrs: { alt: '', decoding: 'async', draggable: 'false', referrerpolicy: 'no-referrer' } });
        img.addEventListener('error', () => img.classList.add('hidden'));
        return h('div', { class: 'vod-item', attrs: { role: 'button' } }, h('div', { class: 'vod-poster' }, h('div', { class: 'vod-poster-name' }), img, h('div', { class: 'vod-bar hidden' }, h('span', { class: 'vod-fill' }))), h('div', { class: 'vod-name' }));
      },
      update(node: HTMLElement, it: VodItem): void {
        const box = node.firstChild as HTMLElement;
        const img = box.childNodes[1] as HTMLImageElement;
        const bar = box.childNodes[2] as HTMLElement;
        const src = it.poster ? imageSrc(posterUrl(it.poster, 'w342')) : '';
        (box.firstChild as HTMLElement).textContent = it.title;
        if (img.getAttribute('src') !== src) {
          // Se quita la imagen anterior antes de pedir la nueva: si no, el cartel reciclado enseña otra película.
          img.removeAttribute('src');
          img.classList.toggle('hidden', src === '');
          if (src) img.setAttribute('src', src);
        }
        (node.lastChild as HTMLElement).textContent = it.title;
        const w = watchedOf(list.id, kind, it.id);
        const part = seenPart(w);
        bar.classList.toggle('hidden', part === 0);
        (bar.firstChild as HTMLElement).style.width = Math.round(part * 100) + '%';
        node.setAttribute('aria-label', it.title + (it.year ? ', ' + it.year : ''));
      },
    },
    onActivate: (_i, it) => openVod(app, it),
  });

  function say(text: string): void {
    state.textContent = text;
    state.classList.toggle('hidden', text === '');
    grid.classList.toggle('hidden', text !== '');
  }

  function show(items: VodItem[], none: string): void {
    say(items.length === 0 ? none : '');
    vl.setItems(items);
    vl.refresh();
  }

  function pick(id: string, enter: boolean): void {
    if (!cat) return;
    at = 0;
    lastCat[memKey] = id;
    input.value = '';
    const btns = cats.querySelectorAll('button');
    for (let i = 0; i < btns.length; i++) {
      const on = btns[i].getAttribute('data-cat') === id;
      btns[i].classList.toggle('is-active', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    show(id === CONT ? continueList(list.id).filter((w) => w.kind === kind).map(fromWatched) : cat.items.filter((x) => x.category === id), 'No hay nada en esta categoría.');
    if (enter && tv) vl.focusIndex(0);
  }

  function search(): void {
    if (!cat) return;
    const q = input.value.trim();
    if (q === '') {
      pick(lastCat[memKey], false);
      return;
    }
    const adult: { [id: string]: true } = Object.create(null);
    cat.categories.forEach((c) => {
      if (c.adult) adult[c.id] = true;
    });
    const btns = cats.querySelectorAll('.is-active');
    for (let i = 0; i < btns.length; i++) btns[i].classList.remove('is-active');
    show(searchVod(cat.items.filter((x) => !adult[x.category]), q, MAX_RESULTS), 'No se ha encontrado «' + q + '».');
  }
  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(search, 250);
  });

  function load(): void {
    clear(state);
    say(kind === 'movie' ? 'Cargando películas…' : 'Cargando series…');
    loadCatalog(list, kind).then(
      (c) => {
        if (destroyed) return;
        cat = c;
        clear(cats);
        const defs = c.categories.filter((x) => !x.adult).concat(c.categories.filter((x) => x.adult)).map((x) => ({ id: x.id, name: x.name }));
        if (continueList(list.id).some((w) => w.kind === kind)) defs.unshift({ id: CONT, name: 'Seguir viendo' });
        if (defs.length === 0) {
          say('Tu proveedor no ofrece ' + (kind === 'movie' ? 'películas' : 'series') + ' en esta lista.');
          return;
        }
        defs.forEach((d) => {
          cats.appendChild(h('button', { class: 'vod-cat', text: d.name, attrs: { type: 'button', 'data-cat': d.id, 'data-focus-key': 'vod-cat:' + d.id }, on: { click: () => pick(d.id, true) } }));
        });
        const want = defs.some((d) => d.id === lastCat[memKey]) ? lastCat[memKey] : (defs[0].id === CONT && defs.length > 1 ? defs[1] : defs[0]).id;
        // Solo se lleva el foco a los carteles si el usuario no se ha ido ya a otro sitio (al buscador, por ejemplo).
        pick(want, document.activeElement !== input && !app.isPlayerOpen());
      },
      (e: unknown) => {
        if (destroyed) return;
        say('');
        grid.classList.add('hidden');
        state.classList.remove('hidden');
        state.appendChild(emptyState({ icon: 'warning', title: 'No se ha podido cargar', text: errText(e), actions: [{ label: 'Reintentar', primary: true, onClick: load }] }));
      },
    );
  }
  load();

  // → desde una categoría entra en los carteles, y en el último de la fila no salta al buscador.
  const offKeys = registerKeyHook((ev) => {
    const ae = document.activeElement as HTMLElement | null;
    if (!ae || app.isPlayerOpen() || mapKey(ev) !== 'right') return false;
    if (grid.contains(ae)) {
      vl.moveFocus('right');
      return true;
    }
    return cats.contains(ae) && vl.getItems().length > 0 && !grid.classList.contains('hidden') ? vl.focusIndex(Math.min(at, vl.getItems().length - 1)) : false;
  });
  grid.addEventListener('focusin', () => {
    at = Math.max(0, vl.getFocusedIndex());
  });

  return () => {
    destroyed = true;
    offKeys();
    window.clearTimeout(timer);
    vl.destroy();
  };
}

function minutesLabel(m: number): string {
  return m >= 60 ? Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '') : m + ' min';
}

function mountDetail(host: HTMLElement, app: AppContext): (() => void) | void {
  const list = getActiveList();
  const t = current;
  if (!list || !t) return;
  let destroyed = false;
  let detail: VodDetail | null = null;
  let season = -1;
  const meta = h('p', { class: 'vod-meta', text: t.year });
  const plot = h('p', { class: 'vod-plot', text: 'Cargando…' });
  const people = h('p', { class: 'vod-meta' });
  const leftBar = h('span', { class: 'vod-left-fill' });
  const leftText = h('span', { class: 'vod-left-t' });
  const left = h('div', { class: 'vod-left hidden' }, h('span', { class: 'vod-left-bar' }, leftBar), leftText);
  const actions = h('div', { class: 'import-actions' });
  const seasons = h('div', { class: 'vod-seasons' });
  const eps = h('div');
  const poster = h('div', { class: 'vod-poster' }, h('div', { class: 'vod-poster-name', text: t.title }));
  if (t.poster) {
    const img = h('img', { attrs: { alt: '', referrerpolicy: 'no-referrer', src: imageSrc(posterUrl(t.poster, 'w342')) } });
    img.addEventListener('error', () => img.classList.add('hidden'));
    poster.appendChild(img);
  }
  host.appendChild(h('div', { class: 'vod-detail' }, poster, h('div', { class: 'vod-info' }, h('h2', { class: 'vod-h', text: t.title }), meta, plot, people, left, actions, seasons, eps)));

  const button = (key: string, label: string, primary: boolean, run: () => void): HTMLButtonElement =>
    h('button', { class: 'btn' + (primary ? ' btn-primary' : ''), text: label, attrs: { type: 'button', 'data-focus-key': 'vod-' + key, 'data-autofocus': primary ? '' : null }, on: { click: run } });
  const done = (): void => {
    if (destroyed) return;
    season = -1;
    paint(true);
  };

  function paint(focus: boolean): void {
    const l = list as Playlist;
    const m = t as VodTitle;
    const w = watchedOf(l.id, m.kind, m.id);
    clear(actions);
    if (m.kind === 'movie') {
      const at = w ? resumeAt(w.pos[m.id]) : 0;
      left.classList.toggle('hidden', at <= 0);
      if (w && at > 0) {
        const p = w.pos[m.id];
        leftBar.style.width = Math.round((p[0] / p[1]) * 100) + '%';
        leftText.textContent = 'Te quedan ' + minutesLabel(Math.max(1, Math.round((p[1] - p[0]) / 60)));
      }
      actions.appendChild(button('play', at > 0 ? 'Seguir en el minuto ' + Math.max(1, Math.floor(at / 60)) : 'Ver', true, () => playMovie(l, m, false, done)));
      if (at > 0) actions.appendChild(button('restart', 'Desde el principio', false, () => playMovie(l, m, true, done)));
    } else if (detail && detail.episodes.length > 0) {
      const i = nextUp(detail.episodes, w);
      const e = detail.episodes[i];
      if (season < 0) season = e.season;
      const at = w ? resumeAt(w.pos[e.id]) : 0;
      actions.appendChild(button('play', (w ? 'Seguir: ' : 'Ver ') + episodeLabel(e) + (at > 0 ? ', minuto ' + Math.max(1, Math.floor(at / 60)) : ''), true, () => playEpisode(l, m, (detail as VodDetail).episodes, i, done)));
      paintEpisodes(w);
    }
    if (w) {
      actions.appendChild(
        button('forget', 'Quitar de «Seguir viendo»', false, () => {
          forgetWatched(w);
          paint(true);
        }),
      );
    }
    if (focus) {
      const b = actions.querySelector('button');
      if (b) (b as HTMLElement).focus();
    }
  }

  function paintEpisodes(w: Watched | null): void {
    const l = list as Playlist;
    const m = t as VodTitle;
    const all = (detail as VodDetail).episodes;
    clear(seasons);
    clear(eps);
    const nums: number[] = [];
    all.forEach((e) => {
      if (nums.indexOf(e.season) < 0) nums.push(e.season);
    });
    if (nums.length > 1) {
      nums.forEach((n) => {
        const b = h('button', { class: 'vod-season' + (n === season ? ' is-active' : ''), text: n === 0 ? 'Especiales' : 'Temporada ' + n, attrs: { type: 'button', 'aria-pressed': n === season ? 'true' : 'false', 'data-focus-key': 'vod-s:' + n } });
        b.addEventListener('click', () => {
          season = n;
          paintEpisodes(w);
          const x = seasons.querySelector('.is-active') as HTMLElement | null;
          if (x) x.focus();
        });
        seasons.appendChild(b);
      });
    }
    all.forEach((e, i) => {
      if (e.season !== season) return;
      const pos = w ? w.pos[e.id] : undefined;
      const st = isDone(pos) ? 'Visto' : resumeAt(pos) > 0 ? 'Vas por el minuto ' + Math.max(1, Math.floor(resumeAt(pos) / 60)) : e.minutes > 0 ? minutesLabel(e.minutes) : '';
      eps.appendChild(
        h(
          'button',
          { class: 'vod-ep', attrs: { type: 'button', 'data-focus-key': 'vod-e:' + e.id }, on: { click: () => playEpisode(l, m, all, i, done) } },
          h('span', { class: 'vod-ep-n', text: String(e.number) }),
          h('span', { class: 'vod-ep-t', text: e.title }),
          h('span', { class: 'vod-ep-s', text: st }),
        ),
      );
    });
  }

  paint(false);
  loadDetail(list, t).then(
    (d) => {
      if (destroyed) return;
      detail = d;
      meta.textContent = [t.year, d.minutes > 0 ? minutesLabel(d.minutes) : '', d.genre, t.rating ? 'Nota ' + t.rating.toFixed(1).replace('.', ',') : ''].filter((x) => x !== '').join(' · ');
      plot.textContent = d.plot || 'Sin descripción.';
      people.textContent = d.cast ? 'Con ' + d.cast.split(/\s*,\s*/).slice(0, 4).join(', ') : '';
      if (t.kind === 'series' && d.episodes.length === 0) plot.textContent = 'El proveedor no tiene episodios de esta serie.';
      const ae = document.activeElement;
      paint(!app.isPlayerOpen() && t.kind === 'series' && (!ae || !host.contains(ae)));
    },
    (e: unknown) => {
      if (!destroyed) plot.textContent = t.kind === 'movie' ? '' : errText(e);
    },
  );
  return () => {
    destroyed = true;
  };
}

registerPage({ id: 'movies', title: 'Películas', icon: 'film', mount: (host, app) => mountCatalog('movie', host, app) });
registerPage({ id: 'series', title: 'Series', icon: 'series', mount: (host, app) => mountCatalog('series', host, app) });
registerPage({ id: 'movie', title: 'Película', icon: 'film', mount: mountDetail });
registerPage({ id: 'serie', title: 'Serie', icon: 'series', mount: mountDetail });
