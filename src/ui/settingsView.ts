/**
 * Página "Ajustes" (id 'settings'): aparece en la barra lateral de TV y en la pestaña Ajustes del móvil.
 * Todo se guarda con updateSettings y se aplica en vivo (main.ts reacciona a los cambios de ajustes).
 *
 * Teclado en TV (coherente con nav.ts): las flechas mueven el foco entre controles por geometría (izquierda/derecha
 * entre las opciones de un selector) y Enter elige. Ningún control captura las flechas, así que el foco nunca queda atrapado.
 */
import { version as APP_VERSION } from '../../package.json';
import { clearAll, getDbWarning, getFavorites, onDbStatus } from '../db';
import { ensureDevice, getDeviceNow, subscribeDevice } from '../device';
import { createBackupRow } from '../backup';
import { getEpgIndicator, getEpgInfo, isEpgBusy, loadEpg, removeEpg, subscribeEpg } from '../epg';
import { getPublicAppUrl } from '../qr';
import { normalizePublicUrl } from '../qrPayload';
import { getSettings, subscribe as subscribeSettings, updateSettings } from '../settings';
import { stepValue } from '../settingsLogic';
import { getLists, reloadAll, subscribeState } from '../state';
import type { FontSizeSetting, SortSetting, ModeSetting, Settings, ThemeSetting } from '../types';
import { h } from './dom';
import { confirmDialog } from './dialog';
import { countLabel, hasPage, registerPage } from './shared';
import type { AppContext } from './shared';
import { toast } from './toast';

/* ───────────────────────── Controles ───────────────────────── */

let idSeq = 0;

interface Control {
  el: HTMLElement;
  refresh(): void;
}

interface SegOption<T extends string> {
  value: T;
  label: string;
}

/** Selector segmentado: botones con aria-pressed; el elegido se aplica al instante. */
function createSeg<T extends string>(o: {
  label: string;
  key: string;
  options: Array<SegOption<T>>;
  get(): T;
  set(v: T, label: string): void;
  autofocus?: boolean;
}): Control {
  const btns: HTMLButtonElement[] = [];
  const el = h('div', { class: 'seg', attrs: { role: 'group', 'aria-label': o.label } });
  for (let i = 0; i < o.options.length; i++) {
    const opt = o.options[i];
    const b = h('button', {
      class: 'seg-btn',
      text: opt.label,
      attrs: { type: 'button', 'aria-pressed': 'false', 'data-focus-key': 'set-' + o.key + ':' + opt.value },
      on: { click: () => o.set(opt.value, opt.label) },
    });
    btns.push(b);
    el.appendChild(b);
  }
  function refresh(): void {
    const cur = o.get();
    for (let i = 0; i < btns.length; i++) {
      const on = o.options[i].value === cur;
      btns[i].classList.toggle('is-active', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
      if (o.autofocus) {
        if (on) btns[i].setAttribute('data-autofocus', '');
        else btns[i].removeAttribute('data-autofocus');
      }
    }
  }
  refresh();
  return { el, refresh };
}

/** Interruptor accesible (role=switch) con texto Activado/Desactivado. */
function createSwitch(o: { labelledBy: string; key: string; get(): boolean; set(v: boolean): void }): Control {
  const state = h('span', { class: 'switch-state' });
  const el = h(
    'button',
    {
      class: 'switch',
      attrs: { type: 'button', role: 'switch', 'aria-checked': 'false', 'aria-labelledby': o.labelledBy, 'data-focus-key': 'set-' + o.key },
      on: { click: () => o.set(!o.get()) },
    },
    h('span', { class: 'switch-track', attrs: { 'aria-hidden': 'true' } }, h('span', { class: 'switch-knob' })),
    state,
  );
  function refresh(): void {
    const on = o.get();
    el.setAttribute('aria-checked', on ? 'true' : 'false');
    el.classList.toggle('is-on', on);
    state.textContent = on ? 'Activado' : 'Desactivado';
  }
  refresh();
  return { el, refresh };
}

/** Contador con − / +. Los botones del límite siguen enfocables (aria-disabled) para no perder el foco. */
function createStepper(o: {
  label: string;
  key: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  get(): number;
  set(v: number): void;
}): Control {
  const value = h('span', { class: 'stepper-value', attrs: { role: 'status', 'aria-live': 'polite' } });
  const mk = (sign: string, aria: string, dir: number, key: string): HTMLButtonElement =>
    h('button', {
      class: 'btn stepper-btn',
      text: sign,
      attrs: { type: 'button', 'aria-label': aria + ' (' + o.label.toLowerCase() + ')', 'data-focus-key': 'set-' + o.key + ':' + key },
      on: {
        click: () => {
          const cur = o.get();
          const next = stepValue(cur, dir, o.min, o.max, o.step);
          if (next !== cur) o.set(next);
        },
      },
    });
  const minus = mk('−', 'Disminuir', -1, 'minus');
  const plus = mk('+', 'Aumentar', 1, 'plus');
  const el = h('div', { class: 'stepper', attrs: { role: 'group', 'aria-label': o.label } }, minus, value, plus);
  function refresh(): void {
    const cur = o.get();
    value.textContent = cur + o.unit;
    const atMin = cur <= o.min;
    const atMax = cur >= o.max;
    minus.setAttribute('aria-disabled', atMin ? 'true' : 'false');
    plus.setAttribute('aria-disabled', atMax ? 'true' : 'false');
    minus.classList.toggle('is-limit', atMin);
    plus.classList.toggle('is-limit', atMax);
  }
  refresh();
  return { el, refresh };
}

/** Fila "etiqueta + ayuda | control". */
function row(label: string, hint: string, build: (labelId: string) => HTMLElement): HTMLElement {
  const id = 'set-l' + ++idSeq;
  const text = h('div', { class: 'set-text' }, h('div', { class: 'set-label', text: label, attrs: { id } }));
  if (hint) text.appendChild(h('div', { class: 'hint', text: hint }));
  return h('div', { class: 'set-row' }, text, h('div', { class: 'set-ctl' }, build(id)));
}

function panel(title: string, ...children: HTMLElement[]): HTMLElement {
  const sec = h('section', { class: 'panel set-panel', attrs: { 'aria-label': title } }, h('h2', { class: 'panel-title', text: title }));
  for (let i = 0; i < children.length; i++) sec.appendChild(children[i]);
  return sec;
}

function two(n: number): string {
  return (n < 10 ? '0' : '') + n;
}

function formatDate(ts: number): string {
  const d = new Date(ts);
  return two(d.getDate()) + '/' + two(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
}

function errText(e: unknown): string {
  return e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' && (e as Error).message ? (e as Error).message : 'error desconocido';
}

/** Bloque de texto alcanzable con el mando (tabindex 0) para poder desplazarse por las instrucciones. */
function block(title: string, ...children: HTMLElement[]): HTMLElement {
  const el = h('div', { class: 'about-block', attrs: { tabindex: 0 } }, h('h3', { class: 'about-h', text: title }));
  for (let i = 0; i < children.length; i++) el.appendChild(children[i]);
  return el;
}

function list(tag: 'ol' | 'ul', items: string[]): HTMLElement {
  const el = h(tag, { class: 'about-list' });
  for (let i = 0; i < items.length; i++) el.appendChild(h('li', { text: items[i] }));
  return el;
}

/* ───────────────────────── Página ───────────────────────── */

export function mountSettingsPage(host: HTMLElement, app: AppContext): () => void {
  let destroyed = false;
  let wiping = false;
  // Montada dentro de la pestaña del móvil (no como página apilada): si se pasa a TV, el shell se destruye.
  const embedded = !host.closest('.page');
  const controls: Control[] = [];
  const add = (c: Control): HTMLElement => {
    controls.push(c);
    return c.el;
  };

  /* ---- aviso de almacenamiento ---- */
  const dbNote = h('div', { class: 'notice notice-warn set-warn hidden', attrs: { role: 'alert' } });
  function refreshDb(): void {
    const w = getDbWarning();
    dbNote.textContent = w || '';
    dbNote.classList.toggle('hidden', !w);
  }

  /* ---- pantalla ---- */
  const modeSeg = createSeg<ModeSetting>({
    label: 'Modo de interfaz',
    key: 'mode',
    options: [
      { value: 'auto', label: 'Automático' },
      { value: 'tv', label: 'TV' },
      { value: 'mobile', label: 'Móvil' },
    ],
    get: () => getSettings().mode,
    set: (v, label) => {
      const before = app.mode();
      updateSettings({ mode: v });
      toast('Modo: ' + label, { duration: 1800 });
      // Desde la pestaña del móvil, al pasar a TV el shell se rehace: volvemos a abrir Ajustes en su sitio.
      if (embedded && app.mode() !== before && app.mode() === 'tv') {
        window.setTimeout(() => {
          app.openPage('settings');
        }, 0);
      }
    },
  });
  const themeSeg = createSeg<ThemeSetting>({
    label: 'Tema',
    key: 'theme',
    autofocus: true,
    options: [
      { value: 'dark', label: 'Tinta y papel' },
      { value: 'contrast', label: 'Alto contraste' },
      { value: 'system', label: 'Sistema' },
    ],
    get: () => getSettings().theme,
    set: (v, label) => {
      updateSettings({ theme: v });
      toast('Tema: ' + label.toLowerCase(), { duration: 1800 });
    },
  });
  const fontSeg = createSeg<FontSizeSetting>({
    label: 'Tamaño de fuente',
    key: 'font',
    options: [
      { value: 'normal', label: 'Normal' },
      { value: 'large', label: 'Grande' },
    ],
    get: () => getSettings().fontSize,
    set: (v, label) => {
      updateSettings({ fontSize: v });
      toast('Fuente: ' + label.toLowerCase(), { duration: 1800 });
    },
  });
  const sortSeg = createSeg<SortSetting>({
    label: 'Orden de los canales',
    key: 'sort',
    options: [
      { value: 'name', label: 'Nombre' },
      { value: 'group', label: 'Grupo' },
      { value: 'recent', label: 'Último visto' },
    ],
    get: () => getSettings().sort,
    set: (v) => updateSettings({ sort: v }),
  });
  const screenPanel = panel(
    'Pantalla',
    row('Tema', app.mode() === 'tv' ? 'Sistema: tinta y papel de día y alto contraste al ponerse el sol.' : 'Sistema: alto contraste cuando el aparato pasa a modo oscuro.', () => add(themeSeg)),
    row('Tamaño del texto', '', () => add(fontSeg)),
    row('Orden de los canales', '', () => add(sortSeg)),
  );

  /* ---- reproducción ---- */
  const autoplay = createSwitch({
    labelledBy: '',
    key: 'autoplay',
    get: () => getSettings().autoplayLast,
    set: (v) => {
      updateSettings({ autoplayLast: v });
      toast(v ? 'Al entrar en TV en directo se pondrá el último canal' : 'La vista previa empezará vacía', { duration: 2000 });
    },
  });
  const retries = createStepper({
    label: 'Reintentos',
    key: 'retries',
    min: 1,
    max: 5,
    step: 1,
    unit: '',
    get: () => getSettings().retries,
    set: (v) => {
      updateSettings({ retries: v });
      toast('Reintentos: ' + v, { duration: 1500 });
    },
  });
  const timeout = createStepper({
    label: 'Espera máxima',
    key: 'timeout',
    min: 5,
    max: 30,
    step: 5,
    unit: ' s',
    get: () => getSettings().timeoutSec,
    set: (v) => {
      updateSettings({ timeoutSec: v });
      toast('Espera máxima: ' + v + ' s', { duration: 1500 });
    },
  });
  const autoplayRow = row('Al entrar en TV en directo, poner el último canal en la vista previa', 'Solo en modo TV. Al abrir la app siempre se ve el inicio, sin reproducir nada.', (id) => {
    autoplay.el.setAttribute('aria-labelledby', id);
    return add(autoplay);
  });
  const autoVersion = createSwitch({
    labelledBy: '',
    key: 'autoversion',
    get: () => getSettings().autoVersion,
    set: (v) => updateSettings({ autoVersion: v }),
  });
  const autoLists = createSwitch({
    labelledBy: '',
    key: 'autolists',
    get: () => getSettings().autoLists,
    set: (v) => updateSettings({ autoLists: v }),
  });
  const playbackPanel = panel(
    'Reproducción',
    autoplayRow,
    row('Si un canal está roto, pasar a otra versión del mismo canal', 'Por ejemplo, de DAZN LaLiga SD a DAZN LaLiga HD; nunca a otro canal. Solo si no da imagen tras los reintentos o se para 3 veces en 5 minutos.', (id) => {
      autoVersion.el.setAttribute('aria-labelledby', id);
      return add(autoVersion);
    }),
    row('Deportes del inicio', 'Qué competiciones aparecen en la pantalla de inicio.', () => h('button', { class: 'btn', text: 'Elegir deportes', attrs: { type: 'button', 'data-focus-key': 'set-sports' }, on: { click: () => app.openPage('sports-pick') } })),
  );

  const technicalPanel = panel(
    'Funcionamiento',
    row('Modo', 'Automático: TV en Fire TV y Silk, o con pantalla ancha si usas las flechas o el mando.', () => add(modeSeg)),
    row('Actualizar las listas solas', 'Una vez al día. Los favoritos y los recientes se conservan.', (id) => {
      autoLists.el.setAttribute('aria-labelledby', id);
      return add(autoLists);
    }),
    row('Reintentos automáticos', 'Cuántas veces se vuelve a probar un canal que no carga.', () => add(retries)),
    row('Espera máxima al cargar un canal', 'De 5 a 30 segundos por intento.', () => add(timeout)),
  );

  /* ---- dirección pública ---- */
  const urlInput = h('input', {
    class: 'input',
    attrs: {
      type: 'url',
      placeholder: 'https://midominio.com/tinta-tv/',
      autocomplete: 'off',
      autocapitalize: 'off',
      autocorrect: 'off',
      spellcheck: 'false',
      inputmode: 'url',
      'aria-label': 'Dirección pública de la app',
      'data-focus-key': 'set-publicurl',
    },
  });
  const urlMsg = h('div', { class: 'msg-error set-msg', attrs: { role: 'alert' } });
  const urlEffective = h('p', { class: 'hint set-effective' });
  const urlSave = h('button', {
    class: 'btn btn-primary',
    text: 'Guardar dirección',
    attrs: { type: 'button', 'data-focus-key': 'set-publicurl-save' },
    on: { click: () => saveUrl() },
  });
  urlInput.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      saveUrl();
    }
  });
  urlInput.addEventListener('input', () => {
    urlMsg.textContent = '';
    urlInput.classList.remove('input-error');
    urlInput.removeAttribute('aria-invalid');
  });
  function saveUrl(): void {
    const check = normalizePublicUrl(urlInput.value);
    if (!check.ok) {
      urlMsg.textContent = check.reason;
      urlInput.classList.add('input-error');
      urlInput.setAttribute('aria-invalid', 'true');
      urlInput.focus();
      return;
    }
    urlMsg.textContent = '';
    urlInput.classList.remove('input-error');
    urlInput.removeAttribute('aria-invalid');
    updateSettings({ publicUrl: check.url });
    urlInput.value = check.url;
    refreshUrl();
    toast(check.url ? 'Dirección guardada' : 'Dirección automática', { kind: 'success', duration: 2000 });
  }
  function refreshUrl(): void {
    if (document.activeElement !== urlInput && !urlInput.classList.contains('input-error')) urlInput.value = getSettings().publicUrl;
    const info = getPublicAppUrl();
    let t: string;
    if (!info.url) t = 'Ahora mismo no hay ninguna dirección para el QR.';
    else if (info.source === 'settings') t = 'En uso para el QR: ' + info.url;
    else if (info.source === 'env') t = 'En uso (configurada al compilar): ' + info.url;
    else t = 'En uso (la de esta página): ' + info.url;
    urlEffective.textContent = t + (info.warning ? ' ' + info.warning : '');
  }
  const urlPanel = panel(
    'Dirección pública de la app',
    h('p', { class: 'muted set-lead', text: 'El QR de "Añadir lista" lleva esta dirección para abrir Tinta TV en otro dispositivo. Déjala vacía para usar la de esta página.' }),
    urlEffective,
    urlInput,
    urlMsg,
    h('div', { class: 'import-actions' }, urlSave),
  );

  /* ---- U6: gestión a distancia ---- */
  const remoteId = h('div', { class: 'rm-id', attrs: { role: 'status', 'aria-label': 'Identificador de este aparato' } });
  const remoteInfo = h('p', { class: 'hint' });
  function refreshRemote(): void {
    const d = getDeviceNow();
    remoteId.textContent = d ? d.id : 'Generando…';
    const s = getSettings();
    remoteInfo.textContent = s.remoteUrl
      ? 'Configuración remota activa (cada ' + s.remoteIntervalMin + ' min). ' + (s.remoteConfirm ? 'Pide confirmación antes de aplicar.' : 'Se aplica sola.')
      : 'Configuración remota desactivada.';
  }
  const remotePanel = panel(
    'Gestión a distancia',
    h('p', { class: 'muted set-lead', text: 'Añade, cambia o borra listas de este aparato desde el ordenador o el móvil. Este es su código:' }),
    remoteId,
    remoteInfo,
    hasPage('remote')
      ? h('div', { class: 'import-actions' }, h('button', { class: 'btn btn-primary', text: 'Abrir gestión a distancia', attrs: { type: 'button', 'data-focus-key': 'set-remote-open' }, on: { click: () => app.openPage('remote') } }))
      : h('p', { class: 'hint', text: 'No disponible en esta versión.' }),
  );

  /* ---- guía EPG ---- */
  const epgIndicator = h('div', { class: 'set-epg-ind', attrs: { role: 'status' } });
  const epgDetail = h('p', { class: 'muted' });
  const epgOpen = hasPage('epg')
    ? h('button', {
        class: 'btn',
        text: 'Ajustes de la guía',
        attrs: { type: 'button', 'data-focus-key': 'set-epg-open' },
        on: { click: () => app.openPage('epg') },
      })
    : null;
  const epgRemove = h('button', {
    class: 'btn btn-danger',
    text: 'Borrar guía',
    attrs: { type: 'button', 'data-focus-key': 'set-epg-clear' },
    on: { click: () => removeGuide() },
  });
  function refreshEpg(): void {
    const info = getEpgInfo();
    epgIndicator.textContent = getEpgIndicator();
    epgDetail.textContent = info.loaded
      ? (info.auto ? 'Guía automática, actualizada el ' : 'Guía importada el ') + formatDate(info.updatedAt) + ' (' + countLabel(info.programmes, 'programa', 'programas') + ').'
      : getSettings().autoGuide
        ? 'Se descarga sola en segundo plano.'
        : 'La guía automática está desactivada. Actívala desde la página de la guía.';
    const hadFocus = document.activeElement === epgRemove;
    epgRemove.classList.toggle('hidden', !info.loaded || info.auto);
    if (hadFocus && (!info.loaded || info.auto)) {
      if (epgOpen) epgOpen.focus();
      else modeFocus();
    }
  }
  function modeFocus(): void {
    const first = host.querySelector('.seg-btn') as HTMLElement | null;
    if (first) first.focus();
  }
  function removeGuide(): void {
    if (isEpgBusy()) {
      toast('Hay una importación de guía en curso. Espera o cancélala en la página de la guía.', { kind: 'warn' });
      return;
    }
    confirmDialog({
      title: '¿Borrar la guía?',
      message: 'Se borrarán todos los programas guardados. Podrás importar otra guía cuando quieras.',
      confirmLabel: 'Borrar guía',
      cancelLabel: 'Cancelar',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      removeEpg().then(
        () => toast('Guía borrada', { kind: 'success' }),
        (e: unknown) => toast('No se pudo borrar la guía: ' + errText(e), { kind: 'error' }),
      );
    });
  }
  const epgActions = h('div', { class: 'import-actions' });
  if (epgOpen) epgActions.appendChild(epgOpen);
  epgActions.appendChild(epgRemove);
  const epgPanel = panel('Guía de programación', epgIndicator, epgDetail, epgActions);

  /* ---- copia de seguridad ---- */
  const backupPanel = panel('Copia de seguridad', createBackupRow());

  /* ---- borrar todo ---- */
  const wipeBtn = h('button', {
    class: 'btn btn-danger',
    text: 'Borrar todos los datos…',
    attrs: { type: 'button', 'data-focus-key': 'set-wipe' },
    on: { click: () => startWipe() },
  });
  function startWipe(): void {
    if (wiping) return;
    if (isEpgBusy()) {
      toast('Hay una importación de guía en curso. Espera o cancélala antes de borrar.', { kind: 'warn' });
      return;
    }
    const lists = getLists();
    let channels = 0;
    for (let i = 0; i < lists.length; i++) channels += lists[i].channelCount;
    getFavorites()
      .then(
        (favs) => favs.length,
        () => 0,
      )
      .then((favCount) => {
        const parts: string[] = [];
        if (lists.length) parts.push(countLabel(lists.length, 'lista', 'listas'));
        if (channels) parts.push(countLabel(channels, 'canal', 'canales'));
        if (favCount) parts.push(countLabel(favCount, 'favorito', 'favoritos'));
        parts.push('los recientes', 'la guía', 'los ajustes');
        return confirmDialog({
          title: 'Borrar todos los datos',
          message: 'Se borrarán ' + parts.join(', ') + ' de este dispositivo. Haz antes una copia de seguridad si quieres conservarlos.',
          confirmLabel: 'Continuar',
          cancelLabel: 'Cancelar',
          danger: true,
        });
      })
      .then((first) => {
      if (!first) return;
      confirmDialog({
        title: 'Última confirmación',
        message: 'Esto no se puede deshacer. Tinta TV quedará como recién instalada y volverá a la pantalla de bienvenida. ¿Borrar todo ahora?',
        confirmLabel: 'Sí, borrar todo',
        cancelLabel: 'No, conservar mis datos',
        danger: true,
      }).then((second) => {
        if (!second) {
          if (!destroyed) wipeBtn.focus();
          return;
        }
        doWipe();
      });
    });
  }
  function doWipe(): void {
    wiping = true;
    wipeBtn.setAttribute('aria-disabled', 'true');
    removeEpg()
      .then(() => clearAll())
      .then(() => reloadAll())
      .then(
        () => {
          wiping = false;
          app.goHome();
          toast('Todos los datos se han borrado', { kind: 'success' });
        },
        (e: unknown) => {
          wiping = false;
          wipeBtn.removeAttribute('aria-disabled');
          toast('No se han podido borrar los datos: ' + errText(e), { kind: 'error' });
        },
      );
  }
  const dangerPanel = panel(
    'Borrar todos los datos',
    h('p', { class: 'muted set-lead', text: 'Elimina listas, canales, favoritos, recientes, guía y ajustes de este dispositivo. Pide dos confirmaciones y no se puede deshacer.' }),
    h('div', { class: 'import-actions' }, wipeBtn),
  );

  /* ---- acerca de / instalar ---- */
  const aboutPanel = panel(
    'Acerca de Tinta TV e instalación',
    block(
      'Tinta TV ' + APP_VERSION,
      h('p', { text: 'Reproductor de listas M3U/IPTV. No incluye, vende ni enlaza contenido: tú aportas tus listas. No hay cuentas, anuncios ni analítica; las listas y los ajustes se guardan solo en este dispositivo.' }),
    ),
    block(
      'Instalar en Fire TV Stick',
      h('p', { text: 'Sirve para Fire TV con Fire OS 5 o superior. Los Fire TV con Vega OS (modelos nuevos) no instalan APK: usa Silk.' }),
      list('ol', [
        'Instala la app Downloader desde la tienda de Amazon.',
        'En Ajustes > Mi Fire TV > Acerca de, pulsa 7 veces el botón central sobre el nombre del aparato. Así aparece Opciones para desarrolladores.',
        'En Opciones para desarrolladores, activa Instalar apps desconocidas para Downloader (en Fire OS 5 y 6: Apps de orígenes desconocidos).',
        'Abre Downloader, escribe la dirección del APK de Tinta TV en el campo URL y pulsa Ir.',
        'Al terminar la descarga pulsa Instalar y luego Hecho. Después puedes borrar el APK.',
      ]),
      h('p', { text: 'Sin APK: abre la dirección https de Tinta TV en el navegador Silk. Silk y el APK guardan datos distintos.' }),
    ),
    block(
      'Instalar en iPhone',
      list('ol', ['Abre la dirección https de Tinta TV en Safari.', 'Pulsa Compartir.', 'Elige Añadir a pantalla de inicio y pulsa Añadir.']),
      h('p', { text: 'Safari y el icono instalado no comparten datos: para pasar una lista de uno a otro usa Añadir lista > Traspaso QR > Pegar enlace de traspaso. iOS no permite instalar archivos APK.' }),
    ),
    block(
      'Listas a distancia',
      h('p', { text: 'Cada aparato tiene un código propio (el de arriba, en Gestión a distancia). Se usa para dirigirle cambios; no es una contraseña. Cada aparato admite hasta 10 listas.' }),
      list('ul', [
        'Enlace o QR dirigido: en Gestión a distancia > Enlaces y QR dirigidos a otro aparato, escribe el código del aparato destino, elige Añadir, Modificar o Borrar y pulsa Crear enlace y QR. Ábrelo en ese aparato, o pégalo en Añadir lista > Traspaso QR > Pegar enlace de traspaso. El enlace no puede pasar de 1.500 caracteres.',
        'Archivo de configuración remota: un archivo JSON tuyo en la nube (por ejemplo, un Gist secreto de GitHub). Pega su dirección https en Gestión a distancia > Configuración remota y pulsa Guardar y comprobar. Para añadir, cambiar o borrar listas basta editar el archivo; se aplica al abrir Tinta TV y cada cierto tiempo (de 15 minutos a 6 horas, a tu elección), o al pulsar Comprobar ahora.',
        'Desde el móvil, en la misma wifi (solo en el APK): Gestión a distancia > Gestionar desde el móvil. Escanea el QR, escribe el PIN de 6 dígitos y confirma en la tele cada cambio. Se apaga solo a los 10 minutos y no va cifrado: solo en tu wifi de casa.',
      ]),
      h('p', { text: 'Los QR y enlaces de una lista Xtream llevan la contraseña legible, y quien tenga la dirección de tu archivo JSON también la ve. Guía completa con ejemplos: archivo GUIA.md del proyecto.' }),
    ),
    block(
      'Limitaciones',
      list('ul', [
        'CORS: la descarga de una lista por URL puede fallar desde el navegador si el proveedor la bloquea. Entonces importa el archivo o pega el texto. En la app de Android no pasa.',
        'USB en Fire TV: el selector de archivos puede no ver las unidades USB. En TV es mejor usar URL, pegar texto o el QR.',
        'Contenido http en una página https: el navegador lo bloquea (contenido mixto). La app de Android lo permite.',
        'iPhone: Safari y la app instalada en pantalla de inicio no comparten almacenamiento. Para pasar tus listas de uno a otro usa "Pegar enlace de traspaso" en Añadir lista.',
      ]),
    ),
  );

  /* ---- montaje ---- */
  // Lo que casi nunca se toca queda detrás de un botón.
  const advanced = h('div', { class: 'hidden', attrs: { id: 'set-advanced' } }, technicalPanel, epgPanel, backupPanel, urlPanel, aboutPanel, dangerPanel);
  const more = h('button', {
    class: 'btn btn-block set-more',
    text: 'Mostrar opciones avanzadas',
    attrs: { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'set-advanced', 'data-focus-key': 'set-more' },
    on: {
      click: () => {
        const open = advanced.classList.contains('hidden');
        advanced.classList.toggle('hidden', !open);
        more.setAttribute('aria-expanded', open ? 'true' : 'false');
        more.textContent = open ? 'Ocultar opciones avanzadas' : 'Mostrar opciones avanzadas';
      },
    },
  });
  host.appendChild(h('div', { class: 'settings-page' }, dbNote, screenPanel, playbackPanel, remotePanel, more, advanced));

  function refreshAll(): void {
    for (let i = 0; i < controls.length; i++) controls[i].refresh();
    // Sin vista previa (móvil) el ajuste no aplica: se oculta.
    autoplayRow.classList.toggle('hidden', app.mode() !== 'tv');
    refreshUrl();
    refreshEpg();
  }
  refreshDb();
  refreshAll();
  refreshRemote();
  ensureDevice().then(() => {
    if (!destroyed) refreshRemote();
  });

  const offSettings = subscribeSettings((_s: Settings) => {
    if (!destroyed) {
      refreshAll();
      refreshRemote();
    }
  });
  const offDevice = subscribeDevice(() => {
    if (!destroyed) refreshRemote();
  });
  const offEpg = subscribeEpg(() => {
    if (!destroyed) refreshEpg();
  });
  const offState = subscribeState((ev) => {
    if (!destroyed && (ev === 'active' || ev === 'lists')) refreshEpg();
  });
  const offDb = onDbStatus(() => {
    if (!destroyed) refreshDb();
  });
  loadEpg().then(() => {
    if (!destroyed) refreshEpg();
  });

  return () => {
    destroyed = true;
    offSettings();
    offDevice();
    offEpg();
    offState();
    offDb();
  };
}

registerPage({ id: 'settings', title: 'Ajustes', icon: 'settings', mount: mountSettingsPage });
