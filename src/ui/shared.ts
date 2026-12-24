/**
 * Piezas compartidas por el shell (main.ts), las vistas (TV/móvil/importar/listas/ajustes) y el reproductor.
 *
 * Es el punto de enchufe para los módulos que llegan después: cada uno se importa con
 * `import.meta.glob` desde main.ts y se registra aquí por efecto de su importación:
 *   - T9  mobile.ts       -> registerShell('mobile', fábrica)
 *   - T11 qr.ts           -> registerImportSource(...) y registerLaunchLinkHandler(...)
 *   - T12 epg.ts          -> registerPlayerExtension(api => ...) (now/next bajo el título)
 *   - T13 settingsView.ts -> registerPage({ id: 'settings', ... }) (la entrada "Ajustes" aparece sola)
 * Lo que no esté registrado no se muestra: no hay botones muertos.
 */
import type { Channel, ParseReport, Playlist } from '../types';
import type { Player } from '../player';
import type { UiMode } from '../platform';
import { h, icon } from './dom';
import type { IconName } from './dom';
import { hasOpenDialog } from './dialog';
import { createLogo, updateLogo } from './logo';
import type { VirtualRenderer } from './virtualList';

/* ───────────────────────── Contexto de aplicación ───────────────────────── */

/**
 * Motor de vídeo prestado (TV): la vista previa de «TV en directo» presta su <video> y su motor al reproductor a
 * pantalla completa para ampliarlo sin volver a cargar la emisión. Un solo motor vivo en todo momento.
 */
export interface EngineLoan {
  video: HTMLVideoElement;
  player: Player;
  /** El reproductor ya ha tomado el motor (a partir de aquí el prestamista no debe tocarlo). */
  adopted(): void;
  /**
   * El reproductor se cierra y devuelve el motor con el canal que estaba viendo. true = el prestamista lo recupera
   * (vuelve a su vista previa); false = el reproductor lo destruye.
   */
  giveBack(video: HTMLVideoElement, player: Player, channel: Channel): boolean;
}

export interface AppContext {
  /** Modo de interfaz aplicado ahora mismo. */
  mode(): UiMode;
  /**
   * Abre el reproductor. `list` es la lista desde la que se abre (anterior/siguiente se mueven por ella).
   * `restore(actual)` devuelve el foco al cerrar, con el canal que se estaba viendo al cerrar (puede no ser el que se
   * abrió si se cambió con anterior/siguiente); por defecto vuelve al elemento que tenía el foco.
   */
  openChannel(channel: Channel, list: Channel[], restore?: (current: Channel) => boolean, engine?: EngineLoan): void;
  /** Abre una página (lists, import, settings...). Devuelve false si no existe. */
  openPage(id: string): boolean;
  /** Cierra la página superior. */
  closePage(): void;
  /** Cierra todas las páginas y vuelve a la pantalla principal. */
  goHome(): void;
  isPlayerOpen(): boolean;
  closePlayer(): void;
}

/* ───────────────────────── Registro de páginas ───────────────────────── */

export interface PageDef {
  id: string;
  title: string;
  icon: IconName;
  /** Monta el contenido en `host` y devuelve la función que libera listeners, timers y listas virtuales. */
  mount(host: HTMLElement, app: AppContext): (() => void) | void;
}

const pages: { [id: string]: PageDef } = {};

export function registerPage(def: PageDef): void {
  pages[def.id] = def;
}
export function getPage(id: string): PageDef | null {
  return Object.prototype.hasOwnProperty.call(pages, id) ? pages[id] : null;
}
export function hasPage(id: string): boolean {
  return getPage(id) !== null;
}

/* ───────────────────────── Registro de shells (TV / móvil) ───────────────────────── */

export interface Shell {
  readonly el: HTMLElement;
  /** Foco inicial razonable (Continuar viendo, primera fila...). */
  focusDefault(): boolean;
  /** "Atrás" interno (p. ej. de un grupo a la lista de grupos). true = consumido. */
  handleBack(): boolean;
  /** Se llama tras volver a mostrarse (cerrar una página): refrescar tamaños de listas virtuales. */
  onShow(): void;
  destroy(): void;
}
export type ShellFactory = (app: AppContext) => Shell;

const shells: { [mode: string]: ShellFactory } = {};

export function registerShell(mode: UiMode, factory: ShellFactory): void {
  shells[mode] = factory;
}
export function getShellFactory(mode: UiMode): ShellFactory | null {
  return Object.prototype.hasOwnProperty.call(shells, mode) ? shells[mode] : null;
}

/* ───────────────────────── Fuentes de importación (QR, traspaso...) ───────────────────────── */

export interface ImportResultLike {
  playlist: Playlist;
  report: ParseReport;
  usedFallback?: boolean;
  /** Aviso opcional tras importar (p. ej. Xtream sin HLS). */
  notice?: string;
}

export interface ImportJob {
  label: string;
  run(signal: AbortSignal): Promise<ImportResultLike>;
  /** false si el trabajo no se puede cancelar (archivo local: es instantáneo). Por defecto true. */
  cancellable?: boolean;
}

export interface ImportSourceApi {
  app: AppContext;
  /** Nombre opcional escrito en el formulario. */
  getName(): string;
  /** Lanza una importación con progreso, cancelación, informe y diálogo de error con alternativas. */
  run(job: ImportJob): void;
  /** true si ya hay MAX_LISTS listas. */
  isAtLimit(): boolean;
}

export interface ImportSourceDef {
  id: string;
  label: string;
  icon: IconName;
  mount(host: HTMLElement, api: ImportSourceApi): { focus?(): void; destroy?(): void } | void;
}

const importSources: ImportSourceDef[] = [];

export function registerImportSource(def: ImportSourceDef): void {
  for (let i = 0; i < importSources.length; i++) {
    if (importSources[i].id === def.id) {
      importSources[i] = def;
      return;
    }
  }
  importSources.push(def);
}
export function getImportSources(): ImportSourceDef[] {
  return importSources.slice();
}

/* ───────────────────────── Enlace de arranque (#cfg=...) ───────────────────────── */

export type LaunchLinkHandler = (hash: string, app: AppContext) => boolean;
const launchHandlers: LaunchLinkHandler[] = [];

/** T11: registra el manejador del fragmento. Devuelve true si lo ha consumido (main limpia el fragmento). */
export function registerLaunchLinkHandler(fn: LaunchLinkHandler): void {
  launchHandlers.push(fn);
}

/** Hook único: main lo llama una vez que la interfaz está lista. */
export function consumeLaunchLink(app: AppContext): boolean {
  const hash = typeof location !== 'undefined' ? location.hash : '';
  if (!hash || hash.length < 2) return false;
  let consumed = false;
  for (let i = 0; i < launchHandlers.length && !consumed; i++) {
    try {
      consumed = launchHandlers[i](hash, app) === true;
    } catch (_e) {
      consumed = false;
    }
  }
  if (consumed) {
    try {
      history.replaceState(history.state, '', location.pathname + location.search);
    } catch (_e) {
      /* sin history API: el fragmento se queda */
    }
  }
  return consumed;
}

/* ───────────────────────── Extensiones del reproductor (EPG, gestos) ───────────────────────── */

export interface PlayerViewApi {
  /** Contenedor `.player` (para añadir gestos táctiles). */
  readonly el: HTMLElement;
  /** Hueco bajo el título para "ahora / después" (vacío y oculto por defecto). */
  readonly nowNextSlot: HTMLElement;
  getChannel(): Channel;
  next(): void;
  prev(): void;
  showControls(): void;
  close(): void;
  /** Avisa cada vez que cambia el canal (incluida la primera carga). Devuelve la baja. */
  onChannel(cb: (channel: Channel) => void): () => void;
}
export type PlayerExtension = (api: PlayerViewApi) => (() => void) | void;

const playerExtensions: PlayerExtension[] = [];

export function registerPlayerExtension(ext: PlayerExtension): void {
  playerExtensions.push(ext);
}
export function getPlayerExtensions(): PlayerExtension[] {
  return playerExtensions.slice();
}

/* ───────────────────────── Teclas previas a nav.ts ───────────────────────── */

type KeyHook = (ev: KeyboardEvent) => boolean | void;
const keyHooks: KeyHook[] = [];
let keyHooksInstalled = false;

/**
 * Manejadores de teclado que deben adelantarse a nav.ts (p. ej. "→ lleva a la estrella de la fila").
 * Devuelven true para consumir la tecla. Se ignoran con un diálogo abierto.
 */
export function registerKeyHook(fn: KeyHook): () => void {
  keyHooks.push(fn);
  return () => {
    const i = keyHooks.indexOf(fn);
    if (i >= 0) keyHooks.splice(i, 1);
  };
}

/** main.ts lo llama UNA vez ANTES de startNav (los listeners de captura se ejecutan en orden de alta). */
export function installKeyHooks(): void {
  if (keyHooksInstalled) return;
  keyHooksInstalled = true;
  window.addEventListener(
    'keydown',
    (ev: KeyboardEvent) => {
      if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey || hasOpenDialog()) return;
      const copy = keyHooks.slice();
      for (let i = 0; i < copy.length; i++) {
        let r: boolean | void;
        try {
          r = copy[i](ev);
        } catch (_e) {
          r = false;
        }
        if (r === true) {
          ev.preventDefault();
          return;
        }
      }
    },
    true,
  );
}

/* ───────────────────────── Medidas en rem ───────────────────────── */

/** Altura de paso de una fila de lista virtual en px a partir de rem (la interfaz TV escala con el viewport). */
export function remPitch(rem: number): number {
  let fs = 14;
  try {
    fs = parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 14;
  } catch (_e) {
    fs = 14;
  }
  return Math.max(24, Math.round(fs * rem));
}

/* ───────────────────────── Texto ───────────────────────── */

export function formatInt(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function countLabel(n: number, one: string, many: string): string {
  return formatInt(n) + ' ' + (n === 1 ? one : many);
}

export function channelsLabel(n: number): string {
  return countLabel(n, 'canal', 'canales');
}

export function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1).trim() + '…' : s;
}

export function groupLabel(group: string): string {
  return group ? group : 'Sin grupo';
}

export function formatClock(d: Date): string {
  const hh = d.getHours();
  const mm = d.getMinutes();
  return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
}

/* ───────────────────────── Estados vacíos ───────────────────────── */

export interface EmptyAction {
  label: string;
  primary?: boolean;
  autofocus?: boolean;
  onClick: () => void;
}

/** Estado vacío con título, texto y SIEMPRE al menos una salida (botón). */
export function emptyState(o: { icon: IconName; title: string; text?: string; actions: EmptyAction[] }): HTMLElement {
  const box = h('div', { class: 'empty-state', attrs: { role: 'status' } }, icon(o.icon), h('h2', { text: o.title }));
  if (o.text) box.appendChild(h('p', { text: o.text }));
  const row = h('div');
  for (let i = 0; i < o.actions.length; i++) {
    const a = o.actions[i];
    row.appendChild(
      h('button', {
        class: 'btn' + (a.primary ? ' btn-primary' : ''),
        text: a.label,
        attrs: { type: 'button', 'data-autofocus': a.autofocus ? '' : null },
        on: { click: a.onClick },
      }),
    );
  }
  box.appendChild(row);
  return box;
}

/* ───────────────────────── Filas de canal y de grupo (listas virtuales) ───────────────────────── */

export interface RowDeps {
  isFavorite(ch: Channel): boolean;
  isCurrent(ch: Channel): boolean;
}

const rowChannel = new WeakMap<HTMLElement, Channel>();

/** Canal al que pertenece una fila (o su estrella) renderizada con createChannelRenderer. */
export function channelOfRow(el: Element | null): Channel | null {
  const row = el ? (el.closest ? (el.closest('.row-channel') as HTMLElement | null) : null) : null;
  return row ? rowChannel.get(row) || null : null;
}

export function starOfRow(row: Element | null): HTMLElement | null {
  return row ? (row.querySelector('.row-fav') as HTMLElement | null) : null;
}

/** Fila de canal: logo, nombre, grupo y estrella de favorito. Reutilizable por TV y móvil. */
export function createChannelRenderer(deps: RowDeps): VirtualRenderer<Channel> {
  return {
    create(): HTMLElement {
      const starOff = icon('starOutline', { size: 28, class: 'star-off' });
      const starOn = icon('star', { size: 28, class: 'star-on' });
      const star = h('button', { class: 'row-fav', attrs: { type: 'button', tabindex: -1 } }, starOff, starOn);
      return h(
        'div',
        { class: 'row row-channel', attrs: { role: 'button' } },
        createLogo(),
        h('div', { class: 'row-body' }, h('div', { class: 'row-title' }), h('div', { class: 'row-sub' })),
        star,
      );
    },
    update(el: HTMLElement, ch: Channel): void {
      rowChannel.set(el, ch);
      const logo = el.firstChild as HTMLElement;
      updateLogo(logo, ch.name, ch.logo);
      const body = logo.nextSibling as HTMLElement;
      const title = body.firstChild as HTMLElement;
      const sub = body.lastChild as HTMLElement;
      if (title.textContent !== ch.name) title.textContent = ch.name;
      const g = groupLabel(ch.group);
      if (sub.textContent !== g) sub.textContent = g;
      const fav = deps.isFavorite(ch);
      const star = el.lastChild as HTMLElement;
      star.classList.toggle('is-fav', fav);
      star.setAttribute('aria-pressed', fav ? 'true' : 'false');
      star.setAttribute('aria-label', fav ? 'Quitar de favoritos' : 'Añadir a favoritos');
      el.classList.toggle('is-active', deps.isCurrent(ch));
      el.setAttribute('aria-label', ch.name + ', ' + g + (fav ? ', favorito' : ''));
    },
  };
}

export interface TvRowDeps extends RowDeps {
  /** Pide el "Ahora: ..." de la guía; `set` puede llamarse enseguida o más tarde (la fila se recicla: comprueba el canal). */
  nowLine(ch: Channel, set: (text: string, none: boolean) => void): void;
}

/**
 * Fila de canal para TV: logo, "número · nombre" y debajo "Ahora: <programa>" de la guía (o "Sin guía" en gris),
 * ambas en una línea con elipsis. La estrella solo aparece si es favorito (indicador: el favorito se marca con Menú
 * o desde el panel de detalle).
 */
export function createTvChannelRenderer(deps: TvRowDeps): VirtualRenderer<Channel> {
  return {
    create(): HTMLElement {
      const star = h('span', { class: 'row-fav', attrs: { 'aria-hidden': 'true' } }, icon('star', { size: 16, class: 'star-on' }));
      return h(
        'div',
        { class: 'row row-channel row-tv', attrs: { role: 'button' } },
        createLogo(),
        h('div', { class: 'row-body' }, h('div', { class: 'row-title' }), h('div', { class: 'row-now' })),
        star,
      );
    },
    update(el: HTMLElement, ch: Channel, index: number): void {
      rowChannel.set(el, ch);
      const logo = el.firstChild as HTMLElement;
      updateLogo(logo, ch.name, ch.logo);
      const body = logo.nextSibling as HTMLElement;
      const title = body.firstChild as HTMLElement;
      const now = body.lastChild as HTMLElement;
      const n = String(index + 1);
      const t = n + ' · ' + ch.name;
      if (title.textContent !== t) title.textContent = t;
      deps.nowLine(ch, (text, none) => {
        if (rowChannel.get(el) !== ch) return;
        if (now.textContent !== text) now.textContent = text;
        now.classList.toggle('is-none', none);
      });
      const fav = deps.isFavorite(ch);
      (el.lastChild as HTMLElement).classList.toggle('is-fav', fav);
      el.classList.toggle('is-active', deps.isCurrent(ch));
      const g = groupLabel(ch.group);
      el.setAttribute('aria-label', n + ', ' + ch.name + ', ' + g + (fav ? ', favorito' : ''));
    },
  };
}

/** Fila de «TV en directo»: número, logo, nombre y marca de favorito, en una sola línea. */
export function createLiveRowRenderer(deps: { isFavorite(ch: Channel): boolean; isCurrent(ch: Channel): boolean }): VirtualRenderer<Channel> {
  return {
    create(): HTMLElement {
      return h(
        'div',
        { class: 'row row-channel row-live', attrs: { role: 'button' } },
        h('span', { class: 'row-num' }),
        createLogo(),
        h('div', { class: 'row-body' }, h('div', { class: 'row-title' }, h('span', { class: 'row-text' }))),
        icon('star', { size: 16, class: 'row-star' }),
      );
    },
    update(el: HTMLElement, ch: Channel, index: number): void {
      rowChannel.set(el, ch);
      const num = el.firstChild as HTMLElement;
      const logo = num.nextSibling as HTMLElement;
      const text = (logo.nextSibling as HTMLElement).firstChild!.firstChild as HTMLElement;
      const n = String(index + 1);
      if (num.textContent !== n) num.textContent = n;
      updateLogo(logo, ch.name, ch.logo);
      if (text.textContent !== ch.name) text.textContent = ch.name;
      const fav = deps.isFavorite(ch);
      el.classList.toggle('is-fav', fav);
      el.classList.toggle('is-active', deps.isCurrent(ch));
      el.setAttribute('aria-label', n + ', ' + ch.name + (fav ? ', favorito' : ''));
    },
  };
}

export interface GroupItem {
  /** Valor real de Channel.group ('' = sin grupo). */
  name: string;
  count: number;
}

const rowGroup = new WeakMap<HTMLElement, GroupItem>();

export function groupOfRow(el: Element | null): GroupItem | null {
  const row = el ? (el.closest ? (el.closest('.row-group') as HTMLElement | null) : null) : null;
  return row ? rowGroup.get(row) || null : null;
}

/** Botón de acciones (ocultar / borrar) de una fila de grupo. */
export function moreOfRow(row: Element | null): HTMLElement | null {
  return row ? (row.querySelector('.row-more') as HTMLElement | null) : null;
}

export function createGroupRenderer(): VirtualRenderer<GroupItem> {
  return {
    create(): HTMLElement {
      return h(
        'div',
        { class: 'row row-group', attrs: { role: 'button' } },
        h('span', { class: 'row-group-icon' }, icon('folder', { size: 28 })),
        h('div', { class: 'row-body' }, h('div', { class: 'row-title' }), h('div', { class: 'row-sub' })),
        icon('chevronRight', { size: 24, class: 'row-chevron' }),
        h('button', { class: 'row-more', attrs: { type: 'button', tabindex: -1, 'aria-label': 'Acciones del grupo', title: 'Ocultar o borrar el grupo' } }, icon('menu', { size: 24 })),
      );
    },
    update(el: HTMLElement, g: GroupItem): void {
      rowGroup.set(el, g);
      const body = (el.firstChild as HTMLElement).nextSibling as HTMLElement;
      const label = groupLabel(g.name);
      const title = body.firstChild as HTMLElement;
      const sub = body.lastChild as HTMLElement;
      if (title.textContent !== label) title.textContent = label;
      const c = channelsLabel(g.count);
      if (sub.textContent !== c) sub.textContent = c;
      el.setAttribute('aria-label', label + ', ' + c);
    },
  };
}
