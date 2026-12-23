/**
 * Al actualizar una lista, el proveedor puede cambiar la dirección de los canales. Aquí se decide a qué canal nuevo
 * corresponde cada favorito o reciente cuya dirección ya no existe. Lógica pura.
 */
import { versionKey, versionLabel } from './versions';
import type { Channel } from './types';

/** Número de emisión de una dirección Xtream (…/usuario/clave/1234.m3u8). */
function streamId(url: string): string {
  const m = /\/(\d+)(?:\.[a-z0-9]+)?(?:[?#].*)?$/i.exec(url);
  return m ? m[1] : '';
}

function norm(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Dirección vieja → nueva para cada elemento desaparecido. Por orden: mismo nombre (y mejor si coincide el número de
 * emisión o el grupo) y, si no, otra versión del mismo canal. Sin candidato claro no aparece: se deja como estaba.
 */
export function relinkUrls(old: Channel[], next: Channel[], items: Array<{ url: string; name: string }>): Map<string, string> {
  const out = new Map<string, string>();
  const alive = new Set<string>();
  for (let i = 0; i < next.length; i++) alive.add(next[i].url);
  const lost = items.filter((x) => !alive.has(x.url));
  if (lost.length === 0) return out;
  const oldBy = new Map<string, Channel>();
  for (let i = 0; i < old.length; i++) oldBy.set(old[i].url, old[i]);
  const byName = new Map<string, Channel[]>();
  const byKey = new Map<string, Channel[]>();
  const add = (m: Map<string, Channel[]>, k: string, c: Channel): void => {
    if (!k) return;
    const l = m.get(k);
    if (l) l.push(c);
    else m.set(k, [c]);
  };
  for (let i = 0; i < next.length; i++) {
    add(byName, norm(next[i].name), next[i]);
    add(byKey, versionKey(next[i].name), next[i]);
  }
  for (let i = 0; i < lost.length; i++) {
    const it = lost[i];
    if (out.has(it.url)) continue;
    const was = oldBy.get(it.url);
    const name = was ? was.name : it.name;
    const group = was ? was.group : '';
    const id = streamId(it.url);
    const label = versionLabel(name);
    const pick = (list: Channel[] | undefined): Channel | null => {
      if (!list) return null;
      let best: Channel | null = null;
      let bestP = -1;
      for (let k = 0; k < list.length; k++) {
        const c = list[k];
        const p = (id !== '' && streamId(c.url) === id ? 8 : 0) + (versionLabel(c.name) === label ? 4 : 0) + (c.group === group ? 2 : 0);
        if (p > bestP) {
          best = c;
          bestP = p;
        }
      }
      return best;
    };
    const key = versionKey(name);
    const found = pick(byName.get(norm(name))) || (key.length >= 2 ? pick(byKey.get(key)) : null);
    if (found) out.set(it.url, found.url);
  }
  return out;
}

/** true si la lista descargada es igual que la guardada (no hay nada que cambiar). */
export function sameChannels(a: Channel[], b: Channel[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.url !== y.url || x.name !== y.name || x.group !== y.group || x.logo !== y.logo || x.tvgId !== y.tvgId || x.order !== y.order) return false;
  }
  return true;
}

/** Una actualización automática que deja la lista en menos de la mitad es sospechosa (el servidor falla a medias). */
export function suspiciousShrink(before: number, after: number): boolean {
  return before >= 20 && after < before / 2;
}
