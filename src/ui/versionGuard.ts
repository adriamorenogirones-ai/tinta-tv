/**
 * Vigila la emisión y, si el canal está roto, cambia a otra versión del MISMO canal (reglas en versions.ts).
 * Lo comparten el reproductor y la vista previa de TV. También apunta lo aprendido de cada versión.
 */
import type { Channel, PlayerState } from '../types';
import type { Player } from '../player';
import { getSettings } from '../settings';
import { createSwitchSession, versionLabel } from '../versions';
import type { SwitchAction, SwitchSession } from '../versions';
import { noteVersion, rankedVersions, versionCount } from '../versionStore';
import { toast } from './toast';

const WATCH_TICK_MS = 60000;

export interface VersionGuard {
  /** El usuario ha elegido un canal: empieza una sesión nueva. */
  begin(ch: Channel): void;
  /** Pasa el estado del motor. true = el guardián ha tomado el control (no pintar el error). */
  onState(st: PlayerState): boolean;
  /** Texto que explica por qué se ha parado tras probar las versiones ('' = no aplica). */
  verdict(): string;
  destroy(): void;
}

export interface GuardOptions {
  player: Player;
  /** Se cambia a otra versión del canal: actualizar lo que se muestra (el motor ya la está cargando). */
  onSwitch(ch: Channel): void;
}

export function createVersionGuard(opts: GuardOptions): VersionGuard {
  let session: SwitchSession | null = null;
  let loadedAt = 0;
  let started = false;
  let freezes = 0;
  let notedCuts = 0;
  let verdict = '';
  let timer = 0;
  let destroyed = false;

  function flushWatched(minutes: number): void {
    if (!session || !started) return;
    const q = opts.player.getQuality();
    const cuts = freezes - notedCuts;
    notedCuts = freezes;
    noteVersion(session.current(), { type: 'watched', minutes, cuts, speed: q.speed, height: q.height });
  }

  function resetCounters(): void {
    loadedAt = Date.now();
    started = false;
    freezes = 0;
    notedCuts = 0;
  }

  function apply(a: SwitchAction): boolean {
    if (a.type === 'none') return false;
    if (a.type === 'give-up') {
      if (a.tried > 1) {
        verdict =
          a.reason === 'dead'
            ? 'He probado las ' + a.tried + ' versiones de este canal y ninguna funciona ahora. Es un fallo del proveedor o de la conexión, no de este canal.'
            : '';
        if (a.reason === 'freezing') toast('Las otras versiones no van mejor: los cortes vienen del proveedor o de la conexión.', { kind: 'warn', duration: 6000 });
      }
      return false;
    }
    resetCounters();
    opts.onSwitch(a.to);
    if (a.type === 'jump') {
      toast((a.reason === 'dead' ? 'No funciona. Probando el mismo canal en ' : 'Se corta mucho. Cambiando al mismo canal en ') + versionLabel(a.to.name) + ': ' + a.to.name, { kind: 'info', duration: 5000 });
    } else {
      toast('Las otras versiones no funcionan: vuelvo a la anterior.', { kind: 'warn', duration: 5000 });
    }
    opts.player.load(a.to, a.type === 'jump');
    return true;
  }

  timer = window.setInterval(() => {
    const st = opts.player.getState();
    if (st.status === 'playing' && session && st.channel && st.channel.url === session.current().url) flushWatched(1);
  }, WATCH_TICK_MS);

  return {
    begin(ch: Channel): void {
      flushWatched(0);
      verdict = '';
      resetCounters();
      session = createSwitchSession(ch, () => (getSettings().autoVersion && versionCount(ch) > 1 ? rankedVersions(ch) : []));
      const st = opts.player.getState();
      // Motor que ya venía emitiendo este canal (de la vista previa a pantalla completa y al revés).
      if (st.channel && st.channel.url === ch.url) {
        freezes = st.freezes;
        notedCuts = st.freezes;
        if (st.status === 'playing') {
          started = true;
          session.onPlaying();
        }
      }
    },
    onState(st: PlayerState): boolean {
      if (destroyed || !session || !st.channel || st.channel.url !== session.current().url) return false;
      if (st.status === 'playing' && !started) {
        started = true;
        verdict = '';
        session.onPlaying();
        noteVersion(session.current(), { type: 'ok', startMs: Date.now() - loadedAt, height: opts.player.getQuality().height });
      }
      if (st.freezes > freezes) {
        freezes = st.freezes;
        const a = session.onFreeze(Date.now());
        if (a.type !== 'none') {
          flushWatched(0);
          return apply(a);
        }
      }
      if (st.status === 'error') {
        // Sin internet no se cambia nada ni se apunta: no es culpa del canal.
        if (st.notChannelFault) return false;
        flushWatched(0);
        noteVersion(session.current(), { type: 'bad' });
        return apply(session.onDead(Date.now()));
      }
      return false;
    },
    verdict: () => verdict,
    destroy(): void {
      if (destroyed) return;
      flushWatched(0);
      destroyed = true;
      window.clearInterval(timer);
    },
  };
}
