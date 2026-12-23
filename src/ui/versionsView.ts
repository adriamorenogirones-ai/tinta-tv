/**
 * «Comprobar versiones»: prueba de una en una las versiones de un canal (la cuenta suele permitir una sola conexión),
 * mide si dan imagen, cuánto tardan y si la descarga va holgada, y las ordena de mejor a peor.
 */
import type { Channel, PlayerState } from '../types';
import { createPlayer } from '../player';
import { getSettings } from '../settings';
import { accountInUse } from '../listAuto';
import { getLists } from '../state';
import { verdictOf, versionLabel } from '../versions';
import type { VersionStats } from '../versions';
import { noteVersion, rankedVersions, statsFor } from '../versionStore';
import { clear, h, icon } from './dom';
import { openDialog } from './dialog';

/** Se mira cada versión este tiempo desde que hay imagen. */
const WATCH_MS = 8000;
/** Tope por versión si no llega a dar imagen. */
const MAX_MS = 14000;
/** Respiro entre versiones: el servidor tarda un poco en dar por cerrada la conexión anterior. */
const GAP_MS = 2000;

const VERDICT: { [k: string]: string } = { good: 'Va bien', fair: 'Va justa', bad: 'No funciona', unknown: 'Sin probar' };

export interface VersionsOptions {
  channel: Channel;
  /** Libera la conexión antes de probar (parar lo que se esté viendo). */
  release(): void;
  /** El usuario elige una versión. */
  onPick(ch: Channel): void;
  /** Se cierra sin elegir (tested = se paró la emisión para probar). */
  onCancel(tested: boolean): void;
}

function detail(s: VersionStats | undefined): string {
  if (!s || s.ok + s.bad === 0) return '';
  if (!s.lastOk) return '';
  const p: string[] = [];
  if (s.height > 0) p.push(s.height + 'p');
  if (s.start > 0) p.push('arranca en ' + (s.start / 1000).toFixed(1).replace('.', ',') + ' s');
  if (s.min >= 5) p.push(s.cuts < 0.5 ? 'sin cortes' : Math.round(s.cuts) + (Math.round(s.cuts) === 1 ? ' corte' : ' cortes') + ' en ' + Math.round(s.min) + ' min');
  else if (s.speed > 0 && s.speed < 1.3) p.push('la descarga llega muy justa');
  return p.join(' · ');
}

export function openVersions(o: VersionsOptions): void {
  let closed = false;
  let picked: Channel | null = null;
  let tested = false;
  let running = false;
  let testing: string | null = null;
  let stopCurrent: (() => void) | null = null;

  const note = h('p', { class: 'dialog-text ver-note', attrs: { role: 'status' } });
  const box = h('div', { class: 'ver-list' });
  const videoBox = h('div', { class: 'ver-video hidden' });
  const testBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button', 'data-focus-key': 'ver-test' }, on: { click: () => (running ? stop() : void run()) } });
  const body = h('div', { class: 'ver-body' }, note, h('div', { class: 'ver-top' }, testBtn, videoBox), box);

  function render(): void {
    if (closed) return;
    const ae = document.activeElement as HTMLElement | null;
    const key = ae && box.contains(ae) ? ae.getAttribute('data-url-i') : null;
    const list = rankedVersions(o.channel);
    clear(box);
    let refocus: HTMLElement | null = null;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const s = statsFor(c);
      const busy = testing === c.url;
      const v = busy ? 'testing' : verdictOf(s);
      const d = busy ? '' : detail(s);
      const row = h(
        'button',
        { class: 'ver-row ver-' + v, attrs: { type: 'button', 'data-url-i': c.order }, on: { click: () => pick(c) } },
        h('span', { class: 'ver-tag', text: versionLabel(c.name) }),
        h('span', { class: 'ver-main' }, h('span', { class: 'ver-name', text: c.name }), d ? h('span', { class: 'ver-detail', text: d }) : null),
        c.url === o.channel.url ? h('span', { class: 'ver-cur', text: 'Actual' }) : null,
        h('span', { class: 'ver-verdict', text: busy ? 'Probando…' : VERDICT[v] }),
      );
      if (key !== null && key === String(c.order)) refocus = row;
      box.appendChild(row);
    }
    if (refocus) refocus.focus();
    clear(testBtn);
    testBtn.appendChild(icon(running ? 'close' : 'refresh', { size: 22 }));
    testBtn.appendChild(h('span', { text: running ? 'Parar la prueba' : 'Comprobar versiones' }));
  }

  function pick(c: Channel): void {
    picked = c;
    dlg.close();
  }

  function stop(): void {
    running = false;
    testing = null;
    if (stopCurrent) stopCurrent();
    render();
  }

  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function testOne(c: Channel): Promise<void> {
    return new Promise<void>((resolve) => {
      const video = h('video', { class: 'player-video', attrs: { playsinline: '', 'webkit-playsinline': '', preload: 'auto' } });
      clear(videoBox);
      videoBox.appendChild(video);
      const t0 = Date.now();
      let startMs = 0;
      let done = false;
      let timer = 0;
      let last: PlayerState | null = null;
      const player = createPlayer(video, {
        // En silencio: son unos segundos de cada una.
        getSettings: () => ({ ...getSettings(), muted: true }),
        onState: (st) => {
          if (done) return;
          last = st;
          if (st.status === 'playing' && startMs === 0) {
            startMs = Date.now() - t0;
            window.clearTimeout(timer);
            timer = window.setTimeout(() => finish(true), WATCH_MS);
          } else if (st.status === 'error') finish(!st.notChannelFault);
        },
      });
      const finish = (count: boolean): void => {
        if (done) return;
        done = true;
        stopCurrent = null;
        window.clearTimeout(timer);
        const q = player.getQuality();
        const alive = !!last && last.status === 'playing';
        if (count) {
          if (startMs > 0 && alive) {
            noteVersion(c, { type: 'ok', startMs, height: q.height });
            noteVersion(c, { type: 'watched', minutes: WATCH_MS / 60000, cuts: last ? last.freezes : 0, speed: q.speed, height: q.height });
          } else noteVersion(c, { type: 'bad' });
        }
        player.destroy();
        clear(videoBox);
        resolve();
      };
      stopCurrent = () => finish(false);
      timer = window.setTimeout(() => finish(true), MAX_MS);
      player.load(c, true);
    });
  }

  async function run(): Promise<void> {
    running = true;
    tested = true;
    o.release();
    const list = rankedVersions(o.channel);
    note.textContent = 'Preparando la prueba…';
    render();
    await wait(GAP_MS);
    if (!running || closed) return;
    const pl = getLists().filter((p) => p.id === o.channel.listId)[0];
    const other = pl ? await accountInUse(pl) : false;
    if (!running || closed) return;
    videoBox.classList.remove('hidden');
    let i = 0;
    for (; i < list.length && running && !closed; i++) {
      testing = list[i].url;
      note.textContent = (other ? 'Ojo: parece que otro aparato está usando tu cuenta, y puede falsear la prueba. ' : '') + 'Probando ' + (i + 1) + ' de ' + list.length + '…';
      render();
      await testOne(list[i]);
      if (running && i < list.length - 1) await wait(GAP_MS);
    }
    if (closed) return;
    const complete = running;
    running = false;
    testing = null;
    videoBox.classList.add('hidden');
    const best = rankedVersions(o.channel)[0];
    const ok = verdictOf(statsFor(best)) !== 'bad';
    note.textContent = !complete
      ? 'Prueba parada. Elige una versión para verla.'
      : ok
        ? 'Ordenadas de mejor a peor. Pulsa una para verla.'
        : 'Ninguna funciona ahora mismo: es un fallo del proveedor o de la conexión.';
    render();
    const first = box.querySelector('button') as HTMLElement | null;
    if (first) first.focus();
  }

  const n = rankedVersions(o.channel).length;
  note.textContent = 'Este canal tiene ' + n + ' versiones. La prueba tarda unos 10 segundos por versión y para lo que estés viendo.';
  const dlg = openDialog({
    title: 'Versiones del canal',
    body,
    className: 'dialog-wide',
    buttons: [{ label: 'Cerrar', value: 'close' }],
    initialFocus: testBtn,
    onClose: () => {
      closed = true;
      running = false;
      if (stopCurrent) stopCurrent();
      if (picked) o.onPick(picked);
      else o.onCancel(tested);
    },
  });
  render();
}
