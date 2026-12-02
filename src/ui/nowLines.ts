/**
 * "Ahora: <programa>" de las filas de canal (TV): respuesta inmediata si ya se sabe (sin guía o en la caché del minuto) y,
 * si no, consulta a la base de datos agrupada y con una pequeña espera, para que recorrer una lista deprisa no lance
 * una consulta por cada fila que pasa.
 */
import { getNowNext, peekNowNext } from '../epg';
import { nowLineText } from '../tvLogic';
import type { NowNext } from '../epgLogic';
import type { Channel } from '../types';

type Setter = (text: string, none: boolean) => void;

const BATCH_MS = 140;
const MAX_PENDING = 40;

export interface NowLines {
  line(ch: Channel, set: Setter): void;
  destroy(): void;
}

function paint(nn: NowNext, set: Setter): void {
  const t = nowLineText(nn);
  if (t === null) set('Sin guía', true);
  else set(t, false);
}

export function createNowLines(): NowLines {
  let pending: Array<{ ch: Channel; set: Setter }> = [];
  let timer = 0;
  let destroyed = false;

  function flush(): void {
    timer = 0;
    const batch = pending;
    pending = [];
    for (let i = 0; i < batch.length; i++) {
      const b = batch[i];
      getNowNext(b.ch).then(
        (nn) => {
          if (!destroyed) paint(nn, b.set);
        },
        () => {
          if (!destroyed) b.set('Sin guía', true);
        },
      );
    }
  }

  return {
    line(ch: Channel, set: Setter): void {
      if (destroyed) return;
      const hit = peekNowNext(ch);
      if (hit) {
        paint(hit, set);
        return;
      }
      set('', false);
      pending.push({ ch, set });
      if (pending.length > MAX_PENDING) pending.shift();
      if (!timer) timer = window.setTimeout(flush, BATCH_MS);
    },
    destroy(): void {
      destroyed = true;
      pending = [];
      window.clearTimeout(timer);
      timer = 0;
    },
  };
}
