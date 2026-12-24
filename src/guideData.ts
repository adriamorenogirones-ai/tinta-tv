/** Puente entre la guía guardada y los canales de la lista activa: qué canal da cada programa y qué deportes vienen. */
import { getEpgFrom } from './db';
import { guideIdOf, loadEpg } from './epg';
import { getSettings } from './settings';
import { buildEvents } from './sports';
import type { SportEvent } from './sports';
import { getAllChannels } from './state';
import type { Channel, EpgProgramme } from './types';
import { bestVersion } from './versionStore';

/** Identificador de la guía → canales de la lista que la usan. */
export function channelsByGuide(): Map<string, Channel[]> {
  const m = new Map<string, Channel[]>();
  const all = getAllChannels();
  for (let i = 0; i < all.length; i++) {
    const id = guideIdOf(all[i]);
    if (!id) continue;
    const l = m.get(id);
    if (l) l.push(all[i]);
    else m.set(id, [all[i]]);
  }
  return m;
}

export function loadProgrammes(from = Date.now()): Promise<EpgProgramme[]> {
  return loadEpg().then(() => getEpgFrom(from));
}

export interface HomeEvent extends SportEvent {
  channel: Channel;
}

/** Eventos de los deportes elegidos que se pueden ver en la lista activa y que terminan después de `from`, por hora. */
export function loadEvents(from = Date.now()): Promise<HomeEvent[]> {
  const s = getSettings();
  if (s.sports.length === 0) return Promise.resolve([]);
  return loadProgrammes(from).then((ps) => {
    const by = channelsByGuide();
    const evs = buildEvents(ps, { now: from, chosen: s.sports, replays: s.sportsReplays });
    const out: HomeEvent[] = [];
    for (let i = 0; i < evs.length; i++) {
      const e = evs[i];
      for (let k = 0; k < e.guideIds.length; k++) {
        const chs = by.get(e.guideIds[k]);
        if (!chs) continue;
        out.push({ ...e, channel: bestVersion(chs[0]) });
        break;
      }
    }
    return out;
  });
}
