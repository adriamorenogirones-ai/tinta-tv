/** Tipos compartidos de Tinta TV. Sin lógica, salvo DEFAULT_SETTINGS, itemKey e ImportError. */

export const MAX_LISTS = 10;
export const MAX_RECENTS = 20;
export const BACKUP_VERSION = 1;

/** Canal ya almacenado. `key` es nombre+grupo normalizado (minúsculas, sin acentos) para buscar. */
export interface Channel {
  /** Id único del canal dentro de la base de datos (`${listId}:${order}`). */
  id: string;
  listId: string;
  name: string;
  url: string;
  tvgId: string;
  logo: string;
  group: string;
  /** Posición original en la lista (0..n-1). */
  order: number;
  /** Texto normalizado (NFD, sin diacríticos, minúsculas) de nombre + grupo. */
  key: string;
}

export type PlaylistKind = 'file' | 'url' | 'text' | 'xtream' | 'demo';

export interface XtreamCreds {
  host: string;
  username: string;
  password: string;
}

export interface ListAccount {
  /** Fin de la suscripción en ms (0 = no caduca o no se sabe). */
  expiresAt: number;
  /** Conexiones simultáneas permitidas (0 = no se sabe). */
  maxConnections: number;
  checkedAt: number;
}

export interface Playlist {
  id: string;
  name: string;
  kind: PlaylistKind;
  /** URL de origen (kind 'url') para poder actualizar. */
  sourceUrl?: string;
  xtream?: XtreamCreds;
  createdAt: number;
  updatedAt: number;
  channelCount: number;
  /** Datos de la cuenta que informa el proveedor (Xtream). */
  account?: ListAccount;
  isDemo: boolean;
  /** U2: grupos ocultos (sus canales siguen guardados, fuera de la memoria activa). Ausente = ninguno. */
  hiddenGroups?: string[];
  /** U2: grupos borrados; al actualizar la lista desde su origen no vuelven. Ausente = ninguno. */
  excludedGroups?: string[];
  /**
   * U6: referencia estable de una lista gestionada a distancia (enlace dirigido o configuración remota).
   * Ausente = lista local, que la configuración remota nunca toca.
   */
  remoteRef?: string;
  /** U6: quién la gestiona. 'config' = el JSON remoto (puede borrarla si desaparece); 'link' = un enlace dirigido (nunca se borra sola). */
  remoteSource?: 'config' | 'link';
}

/** Canal tal como sale del parser, antes de asignarle lista/id. */
export interface ParsedChannel {
  name: string;
  url: string;
  tvgId: string;
  logo: string;
  group: string;
}

export interface ParseIssue {
  /** Número de línea (base 1). */
  line: number;
  /** Texto de la línea (recortado). */
  text: string;
  reason: string;
}

export interface ParseReport {
  imported: number;
  /** Líneas ignoradas (problemáticas, no las meras directivas conocidas). */
  ignored: number;
  duplicates: number;
  /** Primeras 10 líneas problemáticas. */
  issues: ParseIssue[];
}

export interface ParseResult {
  channels: ParsedChannel[];
  report: ParseReport;
}

/** Favorito: identificación estable por lista + URL (no por índice). */
export interface Favorite {
  listId: string;
  url: string;
  /** Nombre en el momento de marcar (por si el canal desaparece). */
  name: string;
  addedAt: number;
}

export interface Recent {
  listId: string;
  url: string;
  name: string;
  watchedAt: number;
}

/** Clave estable para favoritos/recientes. */
export function itemKey(listId: string, url: string): string {
  return listId + '\u0001' + url;
}

export interface EpgProgramme {
  /** tvg-id del canal. */
  channelId: string;
  title: string;
  desc: string;
  /** Epoch ms. */
  start: number;
  stop: number;
}

/** Copia en memoria de una lista para poder deshacer su borrado. */
export interface ListSnapshot {
  playlist: Playlist;
  channels: Channel[];
  favorites: Favorite[];
  recents: Recent[];
}

/** U2: copia para deshacer el borrado de grupos (solo vive mientras dura el aviso). */
export interface GroupDeleteSnapshot {
  listId: string;
  groups: string[];
  /** Cuáles de `groups` estaban ocultos antes de borrarlos. */
  hiddenBefore: string[];
  channels: Channel[];
  favorites: Favorite[];
  recents: Recent[];
  /** Lista tal como queda tras el borrado. */
  playlist: Playlist;
}

export type ModeSetting = 'auto' | 'tv' | 'mobile';
export type ThemeSetting = 'dark' | 'contrast' | 'system';
export type FontSizeSetting = 'normal' | 'large';
export type SortSetting = 'name' | 'group' | 'recent';
export type AspectSetting = 'fit' | 'fill' | '16:9';

export interface LastChannel {
  listId: string;
  url: string;
  name: string;
}

export interface Settings {
  mode: ModeSetting;
  theme: ThemeSetting;
  fontSize: FontSizeSetting;
  autoplayLast: boolean;
  /** 1-5 */
  retries: number;
  /** 5-30 */
  timeoutSec: number;
  sort: SortSetting;
  /** URL pública de la app para el QR; vacío = automática. */
  publicUrl: string;
  /** 0-1 */
  volume: number;
  muted: boolean;
  aspect: AspectSetting;
  activeListId: string | null;
  lastChannel: LastChannel | null;
  /** U6: URL https del JSON de configuración remota; vacío = desactivada. */
  remoteUrl: string;
  /** U6: minutos entre comprobaciones (15-360). */
  remoteIntervalMin: number;
  /** U6: true = pedir confirmación antes de aplicar los cambios remotos. */
  remoteConfirm: boolean;
  /** Descargar y renovar sola la guía de programación. */
  autoGuide: boolean;
  /** Si un canal está roto, pasar solo a otra versión del mismo canal. */
  autoVersion: boolean;
  /** Actualizar sola la lista una vez al día. */
  autoLists: boolean;
  /** Competiciones y deportes elegidos para el inicio (ids de sports.ts). */
  sports: string[];
  /** Mostrar también repeticiones, no solo directos. */
  sportsReplays: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  mode: 'auto',
  theme: 'dark',
  fontSize: 'normal',
  autoplayLast: false,
  retries: 3,
  timeoutSec: 10,
  sort: 'name',
  publicUrl: '',
  volume: 1,
  muted: false,
  aspect: 'fit',
  activeListId: null,
  lastChannel: null,
  remoteUrl: '',
  remoteIntervalMin: 60,
  remoteConfirm: true,
  autoGuide: true,
  autoVersion: true,
  autoLists: true,
  sports: [],
  sportsReplays: false,
};

/** Copia de seguridad .json (listas + favoritos + recientes + ajustes). */
export interface BackupFile {
  app: 'canal';
  version: number;
  exportedAt: number;
  playlists: Playlist[];
  channels: Channel[];
  favorites: Favorite[];
  recents: Recent[];
  settings: Settings;
}

export type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'retrying' | 'error';

export type PlayerEngine = 'native' | 'hlsjs' | 'none';

export interface AudioTrackInfo {
  id: number;
  label: string;
  active: boolean;
}

export interface PlayerState {
  status: PlayerStatus;
  channel: Channel | null;
  engine: PlayerEngine;
  /** Intento actual (0 = primera carga). */
  attempt: number;
  maxAttempts: number;
  /** Mensaje de error legible en español. */
  error: string | null;
  audioTracks: AudioTrackInfo[];
  /** Subtítulos que trae la emisión (vacío = ninguno); activo como mucho uno. */
  subtitleTracks: AudioTrackInfo[];
  /** Cortes de imagen con la emisión en marcha desde que se cargó el canal. */
  freezes: number;
  /** Con status 'error': true si el fallo no es de esta versión del canal (sin internet, contenido mixto). */
  notChannelFault?: boolean;
}

export type ImportErrorKind =
  | 'cors'
  | 'timeout'
  | 'http'
  | 'drive-html'
  | 'not-m3u'
  | 'empty'
  | 'mixed-content'
  | 'offline'
  | 'limit'
  | 'invalid-url'
  /** Credenciales incorrectas o cuenta caducada/desactivada (Xtream). */
  | 'auth';

/**
 * Error tipado de importación. Con target chrome49 las clases que extienden Error
 * se bajan a ES5 y `instanceof` puede fallar: usar siempre `isImportError()`.
 */
export interface ImportError extends Error {
  readonly name: 'ImportError';
  readonly kind: ImportErrorKind;
  /** Código HTTP si kind === 'http'. */
  readonly status?: number;
}

export function createImportError(kind: ImportErrorKind, message: string, status?: number): ImportError {
  const e = new Error(message) as Error & { name: string; kind: ImportErrorKind; status?: number };
  e.name = 'ImportError';
  e.kind = kind;
  if (status !== undefined) e.status = status;
  return e as ImportError;
}

export function isImportError(e: unknown): e is ImportError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'ImportError' &&
    typeof (e as { kind?: unknown }).kind === 'string'
  );
}
