/** Páginas «Deportes» (lo que viene de las competiciones elegidas) y «Elegir deportes». */
import { subscribeEpg } from '../epg';
import { loadEvents } from '../guideData';
import { getSettings, subscribe as subscribeSettings, updateSettings } from '../settings';
import { SPORT_SECTIONS, dayLabel, dayStart } from '../sports';
import { clear, h } from './dom';
import { emptyState, registerPage } from './shared';
import type { AppContext } from './shared';
import { eventCard } from './sportsCard';

function mountSports(host: HTMLElement, app: AppContext): () => void {
  let destroyed = false;
  let timer = 0;
  let first = true;
  const pick = h('button', { class: 'btn', text: 'Elegir deportes', attrs: { type: 'button', 'data-focus-key': 'sp-pick' }, on: { click: () => app.openPage('sports-pick') } });
  const state = h('span', { class: 'switch-state' });
  const replays = h(
    'button',
    { class: 'switch', attrs: { type: 'button', role: 'switch', 'aria-label': 'Incluir repeticiones', 'data-focus-key': 'sp-replays' }, on: { click: () => updateSettings({ sportsReplays: !getSettings().sportsReplays }) } },
    h('span', { class: 'switch-track', attrs: { 'aria-hidden': 'true' } }, h('span', { class: 'switch-knob' })),
    state,
  );
  const box = h('div', { class: 'sp-days' });
  host.appendChild(h('div', { class: 'sp-page' }, h('div', { class: 'sp-bar' }, pick, replays), box));

  function load(): void {
    const on = getSettings().sportsReplays;
    replays.classList.toggle('is-on', on);
    replays.setAttribute('aria-checked', on ? 'true' : 'false');
    state.textContent = on ? 'Con repeticiones' : 'Solo directos';
    loadEvents(dayStart(Date.now())).then((all) => {
      if (destroyed) return;
      const now = Date.now();
      // Lo que ya ha terminado hoy, al final.
      const evs = all.filter((e) => e.stop > now).concat(all.filter((e) => e.stop <= now && e.live).reverse());
      const ae = document.activeElement as HTMLElement | null;
      const key = ae && box.contains(ae) ? ae.getAttribute('data-focus-key') : null;
      clear(box);
      if (evs.length === 0) {
        const none = getSettings().sports.length === 0;
        box.appendChild(
          emptyState({
            icon: 'ball',
            title: none ? 'Elige qué deportes te interesan' : 'Nada en los próximos días',
            text: none ? 'Aquí y en el inicio solo verás las competiciones que marques.' : 'La guía solo llega a unos días vista. Puedes marcar más competiciones.',
            actions: [{ label: 'Elegir deportes', primary: true, onClick: () => app.openPage('sports-pick') }],
          }),
        );
      }
      let label = '';
      let grid: HTMLElement | null = null;
      for (let i = 0; i < evs.length && i < 200; i++) {
        const l = evs[i].stop <= now ? 'Terminado hoy' : evs[i].start <= now ? 'Ahora' : dayLabel(evs[i].start, now);
        if (l !== label || !grid) {
          label = l;
          grid = h('div', { class: 'sp-grid' });
          box.appendChild(h('h2', { class: 'sp-day', text: l.charAt(0).toUpperCase() + l.slice(1) }));
          box.appendChild(grid);
        }
        grid.appendChild(eventCard(app, evs[i], 'ev:' + evs[i].start + evs[i].title));
      }
      if (key || first) {
        const nodes = box.querySelectorAll('button');
        let t: HTMLElement | null = null;
        for (let i = 0; i < nodes.length && !t; i++) if (nodes[i].getAttribute('data-focus-key') === key) t = nodes[i] as HTMLElement;
        if (!t && nodes.length) t = nodes[0] as HTMLElement;
        if (t && app.mode() === 'tv' && !app.isPlayerOpen()) t.focus();
        first = false;
      }
    });
  }
  const soon = (): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(load, 300);
  };
  const offs = [subscribeEpg(soon), subscribeSettings(soon)];
  load();
  return () => {
    destroyed = true;
    window.clearTimeout(timer);
    offs.forEach((f) => f());
  };
}

function mountPick(host: HTMLElement, app: AppContext): () => void {
  const page = h('div', { class: 'sp-page' }, h('p', { class: 'muted', text: 'Marca lo que quieras ver en el inicio. Todo lo demás no aparecerá.' }));
  for (let i = 0; i < SPORT_SECTIONS.length; i++) {
    const s = SPORT_SECTIONS[i];
    const grid = h('div', { class: 'sp-chips' });
    for (let k = 0; k < s.items.length; k++) {
      const d = s.items[k];
      const b = h('button', { class: 'btn sp-chip', text: d.label, attrs: { type: 'button', 'data-focus-key': 'sport:' + d.id, 'data-autofocus': i === 0 && k === 0 ? '' : null } });
      const paint = (): void => {
        const on = getSettings().sports.indexOf(d.id) >= 0;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      };
      b.addEventListener('click', () => {
        const cur = getSettings().sports;
        updateSettings({ sports: cur.indexOf(d.id) >= 0 ? cur.filter((x) => x !== d.id) : cur.concat([d.id]) });
        paint();
      });
      paint();
      grid.appendChild(b);
    }
    page.appendChild(h('h2', { class: 'sp-day', text: s.title }));
    page.appendChild(grid);
  }
  page.appendChild(h('div', { class: 'import-actions' }, h('button', { class: 'btn btn-primary', text: 'Hecho', attrs: { type: 'button', 'data-focus-key': 'sp-done' }, on: { click: () => app.closePage() } })));
  host.appendChild(page);
  return () => undefined;
}

registerPage({ id: 'sports', title: 'Deportes', icon: 'ball', mount: mountSports });
registerPage({ id: 'sports-pick', title: 'Elegir deportes', icon: 'ball', mount: mountPick });
