/** Historial de versiones guardado en este aparato (localStorage), sin direcciones ni credenciales. */
import { EMPTY_STATS, applyEvent, pruneStats, rankVersions, statsId, versionKey, versionsOf } from './versions';
import type { StatsEvent, StatsMap, VersionStats } from './versions';
import { getAllChannels } from './state';
import type { Channel } from './types';

const KEY = 'tinta.versions.v1';
let map: StatsMap | null = null;
let saveTimer = 0;

function clean(raw: unknown): StatsMap {
  const out: StatsMap = {};
  if (!raw || typeof raw !== 'object') return out;
  const src = raw as { [id: string]: { [k: string]: unknown } };
  for (const id in src) {
    const v = src[id];
    if (!v || typeof v !== 'object') continue;
    const s: VersionStats = { ...EMPTY_STATS };
    const num = (k: string): number => (typeof v[k] === 'number' && isFinite(v[k] as number) && (v[k] as number) >= 0 ? (v[k] as number) : 0);
    s.ok = num('ok');
    s.bad = num('bad');
    s.cuts = num('cuts');
    s.min = num('min');
    s.start = num('start');
    s.height = num('height');
    s.speed = num('speed');
    s.at = num('at');
    s.lastOk = v.lastOk === true;
    out[id] = s;
  }
  return out;
}

export function allStats(): StatsMap {
  if (map) return map;
  try {
    map = clean(JSON.parse(localStorage.getItem(KEY) || '{}'));
  } catch (_e) {
    map = {};
  }
  return map;
}

export function statsFor(ch: Channel): VersionStats | undefined {
  return allStats()[statsId(ch.url)];
}

export function noteVersion(ch: Channel, ev: StatsEvent): void {
  const m = allStats();
  const id = statsId(ch.url);
  m[id] = applyEvent(m[id], ev, Date.now());
  map = pruneStats(m);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(map));
    } catch (_e) {
      /* sin espacio: se sigue usando en memoria */
    }
  }, 500);
}

let cacheFor: Channel[] | null = null;
let counts: { [key: string]: number } = {};

/** Cuántas versiones tiene el canal en la lista activa (1 = solo él). Barato: se cuenta una vez por lista. */
export function versionCount(ch: Channel): number {
  const all = getAllChannels();
  if (all !== cacheFor) {
    cacheFor = all;
    counts = Object.create(null);
    for (let i = 0; i < all.length; i++) {
      const k = versionKey(all[i].name);
      if (k.length >= 2) counts[k] = (counts[k] || 0) + 1;
    }
  }
  return counts[versionKey(ch.name)] || 1;
}

/** Versiones del canal en la lista activa, de mejor a peor según lo aprendido. */
export function rankedVersions(ch: Channel): Channel[] {
  return rankVersions(versionsOf(ch, getAllChannels()), allStats(), Date.now());
}

/** La mejor versión conocida de un canal: la usan los accesos de deportes y la guía. */
export function bestVersion(ch: Channel): Channel {
  return rankedVersions(ch)[0] || ch;
}
