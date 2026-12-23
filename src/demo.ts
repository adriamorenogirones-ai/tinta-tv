/**
 * Contenido de demostración: lista remota de iptv-org y copia embebida de 10 canales públicos
 * (televisiones públicas, HTTPS + HLS, sin geobloqueo en la fecha de la comprobación) para que la
 * app nunca arranque vacía aunque no haya red. Comprobados con curl: manifiesto, variante y
 * segmento con cabecera Origin devuelven 200/206 y Access-Control-Allow-Origin. Los tvg-logo son los de
 * la lista de iptv-org (comprobados con curl: 200 e image/*); un logo caído cae a las iniciales.
 */
import { MAX_LISTS, createImportError } from './types';
import type { ParseReport, Playlist } from './types';
import { parseM3U, toChannels } from './parser';
import { addPlaylistWithChannels, getPlaylists, replaceChannels } from './db';

export const DEMO_URL = 'https://iptv-org.github.io/iptv/countries/es.m3u';
export const DEMO_NAME = 'Demo';

export const DEMO_M3U = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="24Horas.es@SD" tvg-logo="https://i.ibb.co/21sXZ3GT/24h.png" group-title="Noticias",24 Horas (RTVE)',
  'https://rtvelivestream.rtve.es/rtvesec/24h/24h_main_dvr.m3u8',
  '#EXTINF:-1 tvg-id="24HorasCatalunya.es@SD" tvg-logo="https://i.ibb.co/21sXZ3GT/24h.png" group-title="Noticias",24 Horas Catalunya (RTVE)',
  'https://rtvelivestream.rtve.es/rtvesec/cat/24h_cat_main_dvr.m3u8',
  '#EXTINF:-1 tvg-id="3CatInfo.es@SD" tvg-logo="https://upload.wikimedia.org/wikipedia/commons/thumb/6/69/3CatInfo_logo.svg/960px-3CatInfo_logo.svg.png" group-title="Noticias",3Cat Info',
  'https://directes-tv-int.3catdirectes.cat/live-origin/canal324-hls/master.m3u8',
  '#EXTINF:-1 tvg-id="CanalSurNoticias.es@SD" tvg-logo="https://i.imgur.com/A3JscwS.png" group-title="Noticias",Canal Sur Noticias',
  'https://cdnlive.codev8.net/rtvalive/smil:channel42.smil/playlist.m3u8',
  '#EXTINF:-1 tvg-id="CanalSurAndalucia.es@SD" tvg-logo="https://i.imgur.com/lznnA4v.png" group-title="Autonómicas",Canal Sur Andalucía',
  'https://dfk2a268yviz9.cloudfront.net/v1/master/3722c60a815c199d9c0ef36c5b73da68a62b09d1/cc-ddiii1m6jt6of/CanalSurAndaluciaES.m3u8',
  '#EXTINF:-1 tvg-id="CanalSur2.es@SD" tvg-logo="https://upload.wikimedia.org/wikipedia/commons/thumb/b/b4/Canal_Sur_2_-_2017_logo.png/500px-Canal_Sur_2_-_2017_logo.png" group-title="Autonómicas",Canal Sur 2',
  'https://cdnlive.codev8.net/rtvalive/smil:channel22.smil/playlist.m3u8',
  '#EXTINF:-1 tvg-id="GaliciaTVEuropa.es@SD" tvg-logo="https://i.imgur.com/dvkzH8n.png" group-title="Autonómicas",Galicia TV Europa',
  'https://crtvg-europa.flumotion.cloud/playlist.m3u8',
  '#EXTINF:-1 tvg-id="ETB1On.es@HD" tvg-logo="https://upload.wikimedia.org/wikipedia/commons/5/52/Logo_ETB1_On_2026.svg" group-title="Autonómicas",ETB1 On',
  'https://cdn1.etbon.eus/etb1on/index.m3u8',
  '#EXTINF:-1 tvg-id="BonDiaTV.es@SD" tvg-logo="https://i.imgur.com/VgRCu2U.png" group-title="Autonómicas",Bon Dia TV (3Cat)',
  'https://directes-tv-int.3catdirectes.cat/live-content/bondia-hls/master.m3u8',
  '#EXTINF:-1 tvg-id="3CatCameresdeltemps.es@SD" tvg-logo="https://i.imgur.com/zXy2kbe.png" group-title="Tiempo",3Cat Càmeres del temps',
  'https://directes-tv-int.3catdirectes.cat/live-content/beauties-hls/master.m3u8',
  '',
].join('\n');

/** Identificador único para listas nuevas. */
export function newListId(): string {
  return 'l' + Date.now().toString(36) + Math.floor(Math.random() * 0x7fffffff).toString(36);
}

/**
 * Guarda el texto M3U como lista "Demo": si ya existe una lista de demostración la actualiza
 * (mismo id) en vez de duplicarla; si no, crea una nueva respetando el límite de listas.
 */
export function saveDemoFromText(text: string): Promise<{ playlist: Playlist; report: ParseReport }> {
  const parsed = parseM3U(text);
  if (parsed.channels.length === 0) {
    const err = createImportError('not-m3u', 'La demostración no contiene canales válidos.');
    (err as unknown as { report: ParseReport }).report = parsed.report;
    return Promise.reject(err);
  }
  return getPlaylists().then((lists) => {
    let existing: Playlist | null = null;
    for (let i = 0; i < lists.length; i++) {
      if (lists[i].isDemo) {
        existing = lists[i];
        break;
      }
    }
    if (existing) {
      const id = existing.id;
      return replaceChannels(id, toChannels(id, parsed.channels)).then(({ playlist }) => ({ playlist, report: parsed.report }));
    }
    if (lists.length >= MAX_LISTS) {
      return Promise.reject(createImportError('limit', 'Has alcanzado el máximo de ' + MAX_LISTS + ' listas. Borra alguna para añadir otra.'));
    }
    const now = Date.now();
    const id = newListId();
    const playlist: Playlist = {
      id,
      name: DEMO_NAME,
      kind: 'demo',
      sourceUrl: DEMO_URL,
      createdAt: now,
      updatedAt: now,
      channelCount: parsed.channels.length,
      isDemo: true,
    };
    return addPlaylistWithChannels(playlist, toChannels(id, parsed.channels)).then((saved) => ({ playlist: saved, report: parsed.report }));
  });
}

/**
 * Si no hay ninguna lista, crea la demostración embebida (sin red). Devuelve la lista creada,
 * o null si ya había listas. La usa el arranque para que la app nunca quede vacía.
 */
export function ensureDemoFallback(): Promise<Playlist | null> {
  return getPlaylists().then((lists) => {
    if (lists.length > 0) return null;
    return saveDemoFromText(DEMO_M3U).then((r) => r.playlist);
  });
}
