/**
 * U2 · Grupos ocultos y borrados: lógica PURA (sin DOM ni IndexedDB).
 *
 * Los ajustes por grupo viven en el propio registro de la lista (Playlist.hiddenGroups / Playlist.excludedGroups).
 * Los registros anteriores (sin esos campos) se leen como "sin grupos ocultos ni borrados": no hace falta migrar el
 * esquema de IndexedDB ni tocar el formato de la copia de seguridad (los campos son opcionales y aditivos).
 */
import type { Channel, Playlist } from './types';

/** Tope de nombres guardados por lista y de longitud de cada uno (una copia hostil no puede inflar el registro). */
export const MAX_GROUP_NAMES = 5000;
export const MAX_GROUP_NAME_LEN = 300;

/** Lista de nombres de grupo saneada: solo cadenas, sin repetidos, con límites. '' (sin grupo) es válido. */
export function sanitizeGroupList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const seen: { [k: string]: true } = Object.create(null);
  const out: string[] = [];
  for (let i = 0; i < v.length && out.length < MAX_GROUP_NAMES; i++) {
    const g = v[i];
    if (typeof g !== 'string' || g.length > MAX_GROUP_NAME_LEN || seen[g] === true) continue;
    seen[g] = true;
    out.push(g);
  }
  return out;
}

export interface GroupPrefs {
  hidden: string[];
  excluded: string[];
}

/** Preferencias de una lista; un registro antiguo (sin campos) da dos listas vacías. */
export function getGroupPrefs(p: Playlist | null | undefined): GroupPrefs {
  if (!p) return { hidden: [], excluded: [] };
  return { hidden: sanitizeGroupList(p.hiddenGroups), excluded: sanitizeGroupList(p.excludedGroups) };
}

/** Copia de la lista con las preferencias dadas. Si quedan vacías el campo se OMITE (el registro vuelve a su forma original). */
export function withGroupPrefs(p: Playlist, prefs: GroupPrefs): Playlist {
  const out: Playlist = { ...p };
  delete out.hiddenGroups;
  delete out.excludedGroups;
  if (prefs.hidden.length) out.hiddenGroups = sanitizeGroupList(prefs.hidden);
  if (prefs.excluded.length) out.excludedGroups = sanitizeGroupList(prefs.excluded);
  return out;
}

export function toSet(names: string[]): { [name: string]: true } {
  const o: { [name: string]: true } = Object.create(null);
  for (let i = 0; i < names.length; i++) o[names[i]] = true;
  return o;
}

/** Unión sin repetidos conservando el orden. */
export function unionGroups(a: string[], b: string[]): string[] {
  return sanitizeGroupList(a.concat(b));
}

/** a menos b. */
export function subtractGroups(a: string[], b: string[]): string[] {
  const s = toSet(b);
  const out: string[] = [];
  for (let i = 0; i < a.length; i++) if (s[a[i]] !== true) out.push(a[i]);
  return out;
}

/** Quita los canales de grupos borrados (una refresca desde el origen). Devuelve el MISMO array si no hay nada que quitar. */
export function filterExcluded(channels: Channel[], excluded: string[]): Channel[] {
  if (excluded.length === 0) return channels;
  const s = toSet(excluded);
  const out: Channel[] = [];
  for (let i = 0; i < channels.length; i++) if (s[channels[i].group] !== true) out.push(channels[i]);
  return out.length === channels.length ? channels : out;
}

export interface Partition {
  /** Canales visibles (el MISMO array si no hay grupos ocultos: sin copia). */
  visible: Channel[];
  /** Canales ocultos contados por grupo (solo grupos que existen). */
  hiddenCounts: Map<string, number>;
  /** Canales ocultos que `keep` pidió conservar (favoritos): son los únicos que se retienen en memoria. */
  kept: Channel[];
}

/**
 * Reparte los canales en visibles y ocultos en UNA pasada O(n). De los ocultos solo se conservan los que `keep`
 * acepta; el resto no queda referenciado y se libera.
 */
export function partitionChannels(all: Channel[], hidden: string[], keep?: (c: Channel) => boolean): Partition {
  const hiddenCounts = new Map<string, number>();
  if (hidden.length === 0) return { visible: all, hiddenCounts, kept: [] };
  const hs = toSet(hidden);
  const visible: Channel[] = [];
  const kept: Channel[] = [];
  for (let i = 0; i < all.length; i++) {
    const c = all[i];
    if (hs[c.group] === true) {
      hiddenCounts.set(c.group, (hiddenCounts.get(c.group) || 0) + 1);
      if (keep && keep(c)) kept.push(c);
    } else visible.push(c);
  }
  return { visible, hiddenCounts, kept };
}

export interface GroupRow {
  name: string;
  count: number;
  hidden: boolean;
}

/** Plan "Ocultar todos menos…": todos los grupos conocidos salvo `keep`. */
export function hideAllExcept(allNames: string[], keep: string[]): string[] {
  return subtractGroups(sanitizeGroupList(allNames), keep);
}

export interface SelectionSummary {
  groups: number;
  channels: number;
}

/** Nº de grupos y de canales de una selección de nombres. */
export function summarizeGroups(rows: GroupRow[], names: string[]): SelectionSummary {
  const s = toSet(names);
  let groups = 0;
  let channels = 0;
  for (let i = 0; i < rows.length; i++) {
    if (s[rows[i].name] === true) {
      groups++;
      channels += rows[i].count;
    }
  }
  return { groups, channels };
}

/** Texto de confirmación del borrado: dice cuántos canales y grupos se eliminan. */
export function deleteMessage(sum: SelectionSummary): string {
  const g = sum.groups === 1 ? '1 grupo' : sum.groups + ' grupos';
  const c = sum.channels === 1 ? '1 canal' : String(sum.channels).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' canales';
  return 'Se borrarán ' + g + ' con ' + c + ' de esta lista, junto con sus favoritos y recientes. Al actualizar la lista desde su origen no volverán. Tendrás 6 segundos para deshacerlo.';
}
