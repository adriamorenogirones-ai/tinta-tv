/**
 * Página «Guía»: parrilla de ahora y más tarde (canales en filas, horas en columnas) y búsqueda de programas.
 * Mando: ↑ ↓ cambian de canal, ← → de programa (la parrilla avanza sola), OK lo pone o explica cuándo es.
 */
import { formatHm, formatRange } from '../epgLogic';
import { subscribeEpg } from '../epg';
import { channelsByGuide, loadProgrammes } from '../guideData';
import { mapKey } from '../nav';
import { dayLabel } from '../sports';
import { getAllChannels, isFavorite, subscribeState } from '../state';
import { fold } from '../tvLogic';
import type { Channel, EpgProgramme } from '../types';
import { versionKey } from '../versions';
import { clear, h, icon } from './dom';
import { hasOpenDialog } from './dialog';
import { createLogo, updateLogo } from './logo';
import { cleanDesc, openProgramme } from './programme';
import { emptyState, registerKeyHook, registerPage, remPitch } from './shared';
import type { AppContext } from './shared';
import { createVirtualList } from './virtualList';

const HALF = 30 * 60000;
const MAX_RESULTS = 200;

interface Row {
  channel: Channel;
  list: EpgProgramme[];
  sports: boolean;
}
interface Hit {
  p: EpgProgramme;
  channel: Channel;
}
type Filter = 'all' | 'favorites' | 'sports';

function floorHalf(ms: number): number {
  return Math.floor(ms / HALF) * HALF;
}

function mountGuide(host: HTMLElement, app: AppContext): () => void {
  let destroyed = false;
  let rows: Row[] = [];
  let shown: Row[] = [];
  let programmes: EpgProgramme[] = [];
  let owner: Map<string, Channel[]> = new Map();
  let filter: Filter = 'all';
  let query = '';
  let searchTimer = 0;
  let loadToken = 0;
  const tv = app.mode() === 'tv';
  const span = tv ? 5 * HALF : 3 * HALF;
  let from = floorHalf(Date.now());
  /** Momento bajo el cursor: al cambiar de fila se queda en la misma hora. */
  let cur = Date.now();

  host.classList.add('page-fixed');
  const input = h('input', {
    class: 'input gd-search',
    attrs: { type: 'text', placeholder: 'Buscar programa, equipo o competición', 'aria-label': 'Buscar en la guía', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', 'data-focus-key': 'gd-search' },
  });
  const btn = (key: string, label: string, run: () => void): HTMLButtonElement =>
    h('button', { class: 'btn gd-btn', text: label, attrs: { type: 'button', 'data-focus-key': 'gd-' + key }, on: { click: run } });
  const fAll = btn('all', 'Todos', () => setFilter('all'));
  const fFav = btn('fav', 'Favoritos', () => setFilter('favorites'));
  const fSport = btn('sport', 'Deportes', () => setFilter('sports'));
  const bNow = btn('now', 'Ahora', () => goTo(Date.now()));
  const bNight = btn('night', 'Esta noche', () => {
    const d = new Date();
    goTo(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 21, 0).getTime());
  });
  const bNext = btn('next', 'Mañana', () => {
    const d = new Date();
    goTo(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, Math.max(8, d.getHours()), 0).getTime());
  });
  const bConf = h('button', { class: 'btn gd-btn', attrs: { type: 'button', 'aria-label': 'Ajustes de la guía', title: 'Ajustes de la guía', 'data-focus-key': 'gd-conf' }, on: { click: () => app.openPage('epg') } }, icon('settings', { size: 20 }));
  const bar = h('div', { class: 'gd-bar' }, input, fAll, fFav, fSport, h('span', { class: 'gd-sep' }), bNow, bNight, bNext, bConf);
  const day = h('span', { class: 'gd-day' });
  const hours = h('div', { class: 'gd-hours' });
  const timeline = h('div', { class: 'gd-timeline' }, day, hours);
  const grid = h('div', { class: 'gd-grid', attrs: { 'aria-label': 'Parrilla' } });
  const results = h('div', { class: 'gd-grid hidden', attrs: { 'aria-label': 'Programas encontrados' } });
  const empty = h('div', { class: 'gd-empty hidden' });
  const info = h('div', { class: 'gd-info' });
  const el = h('div', { class: 'gd' }, bar, timeline, grid, results, empty, info);
  host.appendChild(el);

  /* ---------------- parrilla ---------------- */
  function at(r: Row, t: number): EpgProgramme | null {
    for (let i = 0; i < r.list.length; i++) if (r.list[i].start <= t && t < r.list[i].stop) return r.list[i];
    return null;
  }

  const vl = createVirtualList<Row>(grid, {
    rowHeight: tv ? remPitch(3.1) : 64,
    renderer: {
      create: () => h('div', { class: 'gd-row', attrs: { role: 'button' } }, h('div', { class: 'gd-ch' }, createLogo(), h('span', { class: 'gd-chname' })), h('div', { class: 'gd-track' })),
      update(node: HTMLElement, r: Row): void {
        const ch = node.firstChild as HTMLElement;
        updateLogo(ch.firstChild as HTMLElement, r.channel.name, r.channel.logo);
        (ch.lastChild as HTMLElement).textContent = r.channel.name.replace(/^ES\s*[-|:]\s*/, '');
        const track = node.lastChild as HTMLElement;
        clear(track);
        const now = Date.now();
        const c = at(r, cur);
        for (let i = 0; i < r.list.length; i++) {
          const p = r.list[i];
          if (p.stop <= from || p.start >= from + span) continue;
          const a = Math.max(0, (p.start - from) / span);
          const b = Math.min(1, (p.stop - from) / span);
          const live = p.start <= now && now < p.stop;
          const cell = h(
            'div',
            { class: 'gd-cell' + (live ? ' is-now' : '') + (p === c ? ' is-cur' : ''), data: { start: p.start }, style: { left: a * 100 + '%', width: (b - a) * 100 + '%' } },
            h('div', { class: 'gd-box' }, h('div', { class: 'gd-title', text: p.title }), h('div', { class: 'gd-time', text: formatHm(p.start) })),
          );
          track.appendChild(cell);
        }
        node.setAttribute('aria-label', r.channel.name + (c ? ', ' + c.title + ', ' + formatRange(c.start, c.stop) : ', sin programa'));
      },
    },
    onActivate: (_i, r, ev) => {
      const t = ev.target as HTMLElement | null;
      const cell = t && t.closest ? (t.closest('.gd-cell') as HTMLElement | null) : null;
      // Con el dedo o el ratón se abre el programa tocado; con el mando, el que está bajo el cursor.
      if (cell) cur = Math.max(Number(cell.getAttribute('data-start')), from);
      const p = at(r, cur);
      if (p) openProgramme(app, { title: p.title, desc: p.desc, start: p.start, stop: p.stop, channel: r.channel });
    },
  });

  function paintHours(): void {
    day.textContent = dayLabel(from, Date.now());
    clear(hours);
    for (let t = from; t < from + span; t += HALF) hours.appendChild(h('span', { class: 'gd-hour', style: { width: (HALF / span) * 100 + '%' }, text: formatHm(t) }));
    const done = (Date.now() - from) / span;
    hours.appendChild(h('span', { class: 'gd-nowline' }));
    if (done > 0 && done <= 1) hours.appendChild(h('span', { class: 'gd-now', style: { width: done * 100 + '%' } }));
  }

  function paintInfo(): void {
    clear(info);
    if (query) return;
    const i = vl.getFocusedIndex();
    const r = i >= 0 ? shown[i] : null;
    const p = r ? at(r, cur) : null;
    if (!r) return;
    info.appendChild(h('span', { class: 'gd-info-t', text: p ? p.title : 'Sin programa a esta hora' }));
    if (p) {
      info.appendChild(h('span', { class: 'gd-info-r', text: formatRange(p.start, p.stop) }));
      info.appendChild(h('span', { class: 'gd-info-d', text: cleanDesc(p.desc) }));
    }
  }

  function goTo(t: number): void {
    from = floorHalf(Math.max(t, Date.now() - HALF));
    cur = Math.max(t, Date.now());
    paintHours();
    vl.invalidate();
    paintInfo();
  }

  function move(dir: 'left' | 'right'): boolean {
    const i = vl.getFocusedIndex();
    const r = shown[i];
    if (!r) return false;
    const now = Date.now();
    const c = at(r, cur);
    let to: EpgProgramme | null = null;
    if (dir === 'right') {
      for (let k = 0; k < r.list.length && !to; k++) if (r.list[k].start > cur && r.list[k] !== c) to = r.list[k];
    } else {
      for (let k = r.list.length - 1; k >= 0 && !to; k--) if (r.list[k].stop <= (c ? c.start : cur) && r.list[k].stop > now) to = r.list[k];
    }
    if (!to) return true;
    cur = Math.max(to.start, now);
    // El programa elegido queda a la vista, con algo de lo que viene después.
    if (cur < from || cur >= from + span - HALF) from = Math.max(floorHalf(now), floorHalf(cur) - (dir === 'right' ? HALF : 0));
    paintHours();
    vl.invalidate();
    paintInfo();
    return true;
  }

  /* ---------------- búsqueda ---------------- */
  const hitVl = createVirtualList<Hit>(results, {
    rowHeight: tv ? remPitch(3.1) : 64,
    renderer: {
      create: () => h('div', { class: 'gd-hit', attrs: { role: 'button' } }, h('span', { class: 'gd-hit-when' }), h('span', { class: 'gd-hit-main' }, h('span', { class: 'gd-title' }), h('span', { class: 'gd-time' }))),
      update(node: HTMLElement, x: Hit): void {
        const now = Date.now();
        const live = x.p.start <= now;
        const when = node.firstChild as HTMLElement;
        when.textContent = live ? 'Ahora' : dayLabel(x.p.start, now) + ' ' + formatHm(x.p.start);
        when.classList.toggle('is-now', live);
        const m = node.lastChild as HTMLElement;
        (m.firstChild as HTMLElement).textContent = x.p.title;
        (m.lastChild as HTMLElement).textContent = x.channel.name + ' · ' + formatRange(x.p.start, x.p.stop);
        node.setAttribute('aria-label', x.p.title + ', ' + when.textContent + ', ' + x.channel.name);
      },
    },
    onActivate: (_i, x) => openProgramme(app, { title: x.p.title, desc: x.p.desc, start: x.p.start, stop: x.p.stop, channel: x.channel }),
  });

  function search(): Hit[] {
    const terms = fold(query).split(/\s+/).filter((t) => t !== '');
    const now = Date.now();
    const out: Hit[] = [];
    for (let i = 0; i < programmes.length; i++) {
      const p = programmes[i];
      if (p.stop <= now) continue;
      const chs = owner.get(p.channelId);
      if (!chs) continue;
      const text = fold(p.title);
      let ok = true;
      for (let k = 0; k < terms.length && ok; k++) if (text.indexOf(terms[k]) < 0) ok = false;
      if (ok) out.push({ p, channel: chs[0] });
    }
    // Primero los directos de cada momento: buscar un equipo suele ser buscar su partido.
    const live = (x: Hit): number => (/^DIRECTO\b/.test(x.p.title) ? 0 : 1);
    out.sort((a, b) => live(a) - live(b) || a.p.start - b.p.start);
    return out.slice(0, MAX_RESULTS);
  }

  /* ---------------- pintado ---------------- */
  function setFilter(f: Filter): void {
    filter = f;
    render();
  }

  function render(): void {
    if (destroyed) return;
    fAll.classList.toggle('is-active', filter === 'all');
    fFav.classList.toggle('is-active', filter === 'favorites');
    fSport.classList.toggle('is-active', filter === 'sports');
    const searching = query.length >= 2;
    const hits = searching ? search() : [];
    shown = rows.filter((r) => filter === 'all' || (filter === 'favorites' ? r.channel.name !== '' && hasFavorite(r) : r.sports));
    const none = searching ? hits.length === 0 : shown.length === 0;
    timeline.classList.toggle('hidden', searching || none);
    grid.classList.toggle('hidden', searching || none);
    results.classList.toggle('hidden', !searching || none);
    info.classList.toggle('hidden', searching || none);
    empty.classList.toggle('hidden', !none);
    if (none) {
      clear(empty);
      if (searching) empty.appendChild(h('p', { class: 'muted', text: 'Ningún programa con «' + query + '» en los próximos días.' }));
      else if (rows.length > 0) empty.appendChild(h('p', { class: 'muted', text: filter === 'favorites' ? 'Ninguno de tus favoritos tiene guía.' : 'Ningún canal de deportes con guía.' }));
      else
        empty.appendChild(
          emptyState({ icon: 'calendar', title: 'Todavía no hay guía', text: 'Se descarga sola en segundo plano; puede tardar un minuto.', actions: [{ label: 'Ver estado de la guía', primary: true, onClick: () => app.openPage('epg') }] }),
        );
      return;
    }
    if (searching) {
      hitVl.setItems(hits);
      hitVl.refresh();
    } else {
      paintHours();
      vl.setItems(shown, { keepScroll: true });
      vl.refresh();
    }
  }

  let favKeys: { [k: string]: true } = {};
  function hasFavorite(r: Row): boolean {
    return favKeys[versionKey(r.channel.name)] === true;
  }

  function load(focus: boolean): void {
    const tok = ++loadToken;
    loadProgrammes().then(
      (ps) => {
        if (destroyed || tok !== loadToken) return;
        const hadFocus = grid.contains(document.activeElement);
        const idx = vl.getFocusedIndex();
        programmes = ps;
        owner = channelsByGuide();
        const by: { [id: string]: EpgProgramme[] } = Object.create(null);
        for (let i = 0; i < ps.length; i++) (by[ps[i].channelId] = by[ps[i].channelId] || []).push(ps[i]);
        rows = [];
        owner.forEach((chs, id) => {
          const list = by[id];
          if (!list) return;
          list.sort((a, b) => a.start - b.start);
          const s = list.filter((p) => p.desc.lastIndexOf('Deportes,', 0) === 0).length;
          rows.push({ channel: chs[0], list, sports: s * 2 >= list.length });
        });
        favKeys = {};
        const all = getAllChannels();
        for (let i = 0; i < all.length; i++) if (isFavorite(all[i])) favKeys[versionKey(all[i].name)] = true;
        render();
        if (hadFocus && idx >= 0) vl.focusIndex(Math.min(idx, shown.length - 1));
        else if (focus && shown.length > 0 && tv && !hasOpenDialog()) vl.focusIndex(0);
      },
      () => render(),
    );
  }

  input.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      query = input.value.trim();
      render();
    }, 250);
  });
  const onFocus = (): void => paintInfo();
  grid.addEventListener('focusin', onFocus);
  const unhook = registerKeyHook((ev) => {
    if (destroyed || app.isPlayerOpen() || ev.shiftKey) return false;
    const ae = document.activeElement;
    if (!ae || !grid.contains(ae)) return false;
    const a = mapKey(ev);
    return a === 'left' || a === 'right' ? move(a) : false;
  });
  let guideTimer = 0;
  const reload = (): void => {
    window.clearTimeout(guideTimer);
    guideTimer = window.setTimeout(() => load(false), 400);
  };
  const offEpg = subscribeEpg(reload);
  const offState = subscribeState((ev) => {
    if (ev === 'active' || ev === 'favorites') reload();
  });
  const tick = window.setInterval(() => {
    if (app.isPlayerOpen() || query) return;
    if (cur < Date.now()) {
      cur = Date.now();
      if (from < floorHalf(cur)) from = floorHalf(cur);
    }
    paintHours();
    vl.invalidate();
  }, 60000);
  paintHours();
  load(true);

  return () => {
    destroyed = true;
    window.clearTimeout(searchTimer);
    window.clearTimeout(guideTimer);
    window.clearInterval(tick);
    offEpg();
    offState();
    unhook();
    vl.destroy();
    hitVl.destroy();
    programmes = [];
  };
}

registerPage({ id: 'guide', title: 'Guía', icon: 'calendar', mount: mountGuide });
