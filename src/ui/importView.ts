/**
 * Añadir lista (archivo, URL, pegar texto, Xtream, demo y fuentes registradas como el QR) y pantalla de bienvenida.
 * Progreso con cancelación, informe "X canales importados, Y líneas ignoradas" con detalle expandible y diálogos de
 * error con TODAS las alternativas de `alternativesFor` como botones que funcionan.
 */
import { MAX_LISTS, isImportError } from '../types';
import type { ImportErrorKind, ParseIssue } from '../types';
import {
  alternativesFor,
  errorHint,
  getImportReport,
  importDemo,
  importFromFile,
  importFromText,
  importFromUrl,
  importFromXtream,
} from '../importers';
import type { Alternative } from '../importers';
import { ensureDemoFallback } from '../demo';
import { formatReport } from '../parser';
import { ensureDevice, getDeviceNow, subscribeDevice } from '../device';
import { getLists, importedList, subscribeState } from '../state';
import { clear, h, icon } from './dom';
import { brandWordmark } from './brand';
import { openDialog } from './dialog';
import type { DialogButton } from './dialog';
import { toast } from './toast';
import { getImportSources, hasPage, truncate } from './shared';
import type { AppContext, ImportJob, ImportResultLike, ImportSourceApi } from './shared';

export const DEMO_BUTTON_TEXT = 'Cargar canales de demostración (públicos, iptv-org)';

/* ───────────────────────── Cancelación (AbortController puede faltar en WebViews antiguos) ───────────────────────── */

interface Abortable {
  signal: AbortSignal;
  abort(): void;
}

function makeAbortable(): Abortable {
  if (typeof AbortController !== 'undefined') {
    const c = new AbortController();
    return { signal: c.signal, abort: () => c.abort() };
  }
  const fns: Array<() => void> = [];
  const sig = {
    aborted: false,
    addEventListener(_t: string, fn: () => void) {
      fns.push(fn);
    },
    removeEventListener(_t: string, fn: () => void) {
      const i = fns.indexOf(fn);
      if (i >= 0) fns.splice(i, 1);
    },
  };
  return {
    signal: sig as unknown as AbortSignal,
    abort() {
      sig.aborted = true;
      const copy = fns.slice();
      for (let i = 0; i < copy.length; i++) copy[i]();
    },
  };
}

export function isAbort(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError';
}

function errorText(e: unknown): string {
  if (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' && (e as Error).message) return (e as Error).message;
  return 'Error desconocido.';
}

/* ───────────────────────── Diálogo de error con alternativas ───────────────────────── */

export interface ErrorHandlers {
  retry?: () => void;
  file?: () => void;
  text?: () => void;
  url?: () => void;
  xtream?: () => void;
  /** Solo para el error de límite de listas. */
  manage?: () => void;
}

const ALT_LABEL: { [k in Alternative]: string } = {
  retry: 'Reintentar',
  file: 'Importar archivo',
  text: 'Pegar texto',
  url: 'Probar otra dirección',
  xtream: 'Usar Xtream',
};

function issueLines(issues: ParseIssue[], max: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < issues.length && i < max; i++) {
    out.push('Línea ' + issues[i].line + ': ' + issues[i].reason + (issues[i].text ? ' — ' + truncate(issues[i].text, 80) : ''));
  }
  return out;
}

/**
 * Muestra el error (con su texto real) y un botón por cada alternativa de `alternativesFor(kind)` para la que haya
 * manejador. Los llamadores que pueden resolver todas las alternativas (la pantalla de importar) las pasan todas.
 */
export function showImportError(err: unknown, handlers: ErrorHandlers, title?: string): void {
  const kind: ImportErrorKind | null = isImportError(err) ? err.kind : null;
  const body = h('div', null, h('p', { class: 'dialog-text', text: errorText(err) }));
  const hint = kind ? errorHint(kind) : '';
  if (hint) body.appendChild(h('p', { class: 'hint', text: hint }));
  const rep = getImportReport(err);
  if (rep && rep.issues && rep.issues.length) {
    const lines = issueLines(rep.issues, 5);
    body.appendChild(h('p', { class: 'hint', text: 'Primeras líneas problemáticas (' + rep.ignored + ' ignoradas en total):' }));
    body.appendChild(h('div', { class: 'import-issues' }, lines.map((t) => h('div', { text: t }))));
  }
  const alts: Alternative[] = kind ? alternativesFor(kind) : ['retry'];
  const buttons: DialogButton[] = [];
  for (let i = 0; i < alts.length; i++) {
    const a = alts[i];
    if (!handlers[a]) continue;
    buttons.push({ label: ALT_LABEL[a], value: a, kind: buttons.length === 0 ? 'primary' : 'default' });
  }
  if (kind === 'limit' && handlers.manage) buttons.unshift({ label: 'Gestionar listas', value: 'manage', kind: 'primary' });
  buttons.push({ label: 'Cerrar', value: 'close' });
  openDialog({
    title: title || 'No se pudo importar la lista',
    body,
    buttons,
    className: 'dialog-wide',
    onClose: (r) => {
      if (!r) return;
      const fn = (handlers as { [k: string]: (() => void) | undefined })[r];
      if (fn) fn();
    },
  });
}

/* ───────────────────────── Página "Añadir lista" ───────────────────────── */

let pendingTab: string | null = null;

/** Abre la página de importar, opcionalmente con una pestaña ya seleccionada (file, url, text, xtream, demo). */
export function openImportPage(app: AppContext, tab?: string): void {
  pendingTab = tab || null;
  app.openPage('import');
}

interface Tab {
  id: string;
  label: string;
  btn: HTMLButtonElement;
  panel: HTMLElement;
  focus: () => void;
  mounted: boolean;
  mount?: () => void;
}

function field(label: string, input: HTMLElement, hint?: string): HTMLElement {
  const f = h('label', { class: 'field' }, h('span', { class: 'label', text: label }), input);
  if (hint) f.appendChild(h('span', { class: 'hint', text: hint }));
  return f;
}

function textInput(placeholder: string, type: string, extra?: { [k: string]: string }): HTMLInputElement {
  const attrs: { [k: string]: string } = { type, placeholder, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' };
  if (extra) for (const k in extra) attrs[k] = extra[k];
  return h('input', { class: 'input', attrs });
}

export function mountImportPage(host: HTMLElement, app: AppContext): () => void {
  let destroyed = false;
  let busy = false;
  let abortable: Abortable | null = null;
  let elapsedTimer = 0;
  let lastJob: ImportJob | null = null;
  const cleanups: Array<() => void> = [];
  const tvFirst = app.mode() === 'tv';
  const api: ImportSourceApi = {
    app,
    getName: () => nameInput.value.trim(),
    run: (job) => run(job),
    isAtLimit: () => getLists().length >= MAX_LISTS,
  };

  /* --- formulario --- */
  const nameInput = textInput('Si lo dejas vacío se usa el nombre del archivo o del servidor', 'text', { maxlength: '60' });
  const nameField = field('Nombre de la lista (opcional)', nameInput);
  const tabBar = h('div', { class: 'seg import-tabs', attrs: { role: 'group', 'aria-label': 'Origen de la lista' } });
  const panels = h('div', { class: 'import-panels' });
  const form = h('div', { class: 'import-form' }, nameField, tabBar, panels);
  const tabs: Tab[] = [];

  function addTab(id: string, label: string, panel: HTMLElement, focus: () => void, mount?: () => void): void {
    const btn = h('button', { class: 'seg-btn', text: label, attrs: { type: 'button', 'aria-pressed': 'false', 'data-focus-key': 'import-tab-' + id } });
    const tab: Tab = { id, label, btn, panel, focus, mounted: !mount, mount };
    btn.addEventListener('click', () => selectTab(id, false));
    panel.classList.add('hidden', 'import-panel');
    tabBar.appendChild(btn);
    panels.appendChild(panel);
    tabs.push(tab);
  }

  /** Desplaza la barra de pestañas (si desborda) para que `btn` quede entero a la vista. */
  function revealTab(btn: HTMLElement): void {
    const bar = tabBar;
    const l = btn.offsetLeft;
    const r = l + btn.offsetWidth;
    if (l < bar.scrollLeft) bar.scrollLeft = Math.max(0, l - 8);
    else if (r > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = r - bar.clientWidth + 8;
  }
  tabBar.addEventListener('focusin', (ev: FocusEvent) => revealTab(ev.target as HTMLElement));

  function selectTab(id: string, focusField: boolean): void {
    let sel: Tab | null = null;
    for (let i = 0; i < tabs.length; i++) {
      const on = tabs[i].id === id;
      tabs[i].btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      tabs[i].btn.classList.toggle('is-active', on);
      if (on) revealTab(tabs[i].btn);
      tabs[i].panel.classList.toggle('hidden', !on);
      if (on) sel = tabs[i];
    }
    if (!sel) return;
    if (!sel.mounted && sel.mount) {
      sel.mounted = true;
      sel.mount();
    }
    if (focusField) sel.focus();
  }

  function inlineMsg(): HTMLElement {
    return h('div', { class: 'msg-error import-msg', attrs: { role: 'alert' } });
  }
  function showMsg(box: HTMLElement, text: string): void {
    box.textContent = text;
  }

  /* URL */
  const urlInput = textInput('https://servidor.com/lista.m3u', 'url', { inputmode: 'url' });
  const urlMsg = inlineMsg();
  const urlBtn = h('button', { class: 'btn btn-primary', text: 'Importar desde la URL', attrs: { type: 'button' }, on: { click: () => submitUrl() } });
  const urlPanel = h(
    'div',
    null,
    field(
      'Dirección de la lista (URL)',
      urlInput,
      'Vale un enlace directo o de Dropbox, GitHub o Google Drive (se convierten solos). Si tu proveedor bloquea la descarga desde el navegador, podrás importar el archivo o pegar el texto.',
    ),
    urlMsg,
    h('div', { class: 'import-actions' }, urlBtn),
  );
  urlInput.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      submitUrl();
    }
  });
  function submitUrl(): void {
    const v = urlInput.value.trim();
    if (!v) {
      showMsg(urlMsg, 'Escribe la dirección de la lista.');
      urlInput.classList.add('input-error');
      urlInput.focus();
      return;
    }
    showMsg(urlMsg, '');
    urlInput.classList.remove('input-error');
    run({ label: 'Descargando la lista…', run: (signal) => importFromUrl(v, { name: api.getName() || undefined, signal }) });
  }

  /* Pegar texto */
  const textArea = h('textarea', { class: 'textarea', attrs: { placeholder: '#EXTM3U\n#EXTINF:-1 group-title="Noticias",Mi canal\nhttps://…/stream.m3u8', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' } });
  const textMsg = inlineMsg();
  const textBtn = h('button', { class: 'btn btn-primary', text: 'Importar texto', attrs: { type: 'button' }, on: { click: () => submitText() } });
  const textPanel = h(
    'div',
    null,
    field('Contenido de la lista (M3U)', textArea, 'Pega el contenido completo de la lista. También vale una única dirección http(s).'),
    textMsg,
    h('div', { class: 'import-actions' }, textBtn),
  );
  function submitText(): void {
    const v = textArea.value;
    if (!v.trim()) {
      showMsg(textMsg, 'Pega primero el contenido de la lista.');
      textArea.classList.add('input-error');
      textArea.focus();
      return;
    }
    showMsg(textMsg, '');
    textArea.classList.remove('input-error');
    run({ label: 'Leyendo la lista…', cancellable: true, run: (signal) => importFromText(v, api.getName() || undefined, { signal }) });
  }

  /* Xtream */
  const xHost = textInput('servidor.com:8080', 'text', { inputmode: 'url' });
  const xUser = textInput('usuario', 'text');
  const xPass = textInput('contraseña', 'password');
  const xShow = h('button', {
    class: 'btn btn-ghost',
    text: 'Mostrar contraseña',
    attrs: { type: 'button', 'aria-pressed': 'false' },
    on: {
      click: () => {
        const show = xPass.type === 'password';
        xPass.type = show ? 'text' : 'password';
        xShow.textContent = show ? 'Ocultar contraseña' : 'Mostrar contraseña';
        xShow.setAttribute('aria-pressed', show ? 'true' : 'false');
      },
    },
  });
  const xMsg = inlineMsg();
  const xBtn = h('button', { class: 'btn btn-primary', text: 'Importar desde Xtream', attrs: { type: 'button' }, on: { click: () => submitXtream() } });
  const xPanel = h(
    'div',
    null,
    h('div', { class: 'notice' }, 'Las credenciales se guardan solo en este dispositivo (en la base de datos local) y únicamente se envían a tu servidor para descargar la lista.'),
    h('div', { class: 'import-gap' }),
    field('Servidor', xHost, 'Con el puerto si lo hay. Si lo escribes con https:// se usará https; si no, http.'),
    field('Usuario', xUser),
    field('Contraseña', xPass),
    h('div', { class: 'import-actions' }, xShow),
    xMsg,
    h('div', { class: 'import-actions' }, xBtn),
  );
  function submitXtream(): void {
    const host = xHost.value.trim();
    const username = xUser.value.trim();
    const password = xPass.value.trim();
    if (!host || !username || !password) {
      showMsg(xMsg, 'Rellena el servidor, el usuario y la contraseña.');
      (!host ? xHost : !username ? xUser : xPass).focus();
      return;
    }
    showMsg(xMsg, '');
    run({
      label: 'Conectando con el servidor…',
      run: (signal) =>
        importFromXtream({ host, username, password }, api.getName() || undefined, {
          signal,
          onProgress: (text) => {
            if (!destroyed) progressText.textContent = text;
          },
        }),
    });
  }

  /* Archivo */
  const fileInput = h('input', { class: 'sr-only', attrs: { type: 'file', tabindex: -1, 'aria-hidden': 'true', 'data-nav-skip': '' } });
  const fileName = h('div', { class: 'hint import-file-name' });
  const fileBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' }, on: { click: () => fileInput.click() } }, icon('upload', { size: 24 }), 'Elegir archivo…');
  const filePanel = h(
    'div',
    null,
    h('p', { class: 'import-lead', text: 'Elige un archivo .m3u, .m3u8 o .txt de este dispositivo.' }),
    h('div', { class: 'import-actions' }, fileBtn, fileInput),
    fileName,
    h('p', { class: 'hint', text: 'En Fire TV el selector de archivos puede no ver memorias USB: usa mejor la URL o pegar el texto.' }),
  );
  fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0];
    if (!f) return;
    fileName.textContent = 'Archivo: ' + f.name;
    run({ label: 'Leyendo el archivo…', cancellable: false, run: () => importFromFile(f, api.getName() || undefined) });
    fileInput.value = '';
  });

  /* Demo */
  const demoBtn = h('button', { class: 'btn btn-primary', text: DEMO_BUTTON_TEXT, attrs: { type: 'button' }, on: { click: () => runDemo() } });
  const demoPanel = h(
    'div',
    null,
    h('p', { class: 'import-lead', text: 'Lista de televisiones públicas y gratuitas de España del proyecto iptv-org.' }),
    h('div', { class: 'import-actions' }, demoBtn),
    h('p', { class: 'hint', text: 'Si no hay conexión se carga una demostración básica de 10 canales incluida en la app. Si ya tienes la lista Demo, se actualiza en vez de duplicarse.' }),
  );
  function runDemo(): void {
    run({ label: 'Cargando canales de demostración…', run: (signal) => importDemo({ signal }) });
  }

  const order = tvFirst ? ['url', 'text', 'xtream', 'file', 'demo'] : ['file', 'url', 'text', 'xtream', 'demo'];
  const builders: { [id: string]: () => void } = {
    url: () => addTab('url', 'URL', urlPanel, () => urlInput.focus()),
    text: () => addTab('text', 'Pegar texto', textPanel, () => textArea.focus()),
    xtream: () => addTab('xtream', 'Xtream', xPanel, () => xHost.focus()),
    file: () => addTab('file', 'Archivo', filePanel, () => fileBtn.focus()),
    demo: () => addTab('demo', 'Demo', demoPanel, () => demoBtn.focus()),
  };
  for (let i = 0; i < order.length; i++) builders[order[i]]();
  const extras = getImportSources();
  const extraHandles: Array<{ focus?(): void; destroy?(): void }> = [];
  for (let i = 0; i < extras.length; i++) {
    const def = extras[i];
    const holder = h('div');
    let handle: { focus?(): void; destroy?(): void } | null = null;
    addTab(
      def.id,
      def.label,
      holder,
      () => {
        if (handle && handle.focus) handle.focus();
      },
      () => {
        const r = def.mount(holder, api);
        if (r) {
          handle = r;
          extraHandles.push(r);
        }
      },
    );
  }

  /* --- límite de listas --- */
  const limitBox = h(
    'div',
    { class: 'import-limit hidden' },
    h('div', { class: 'notice' }, 'Has alcanzado el máximo de ' + MAX_LISTS + ' listas. Borra alguna para añadir otra.'),
    h(
      'div',
      { class: 'import-actions' },
      h('button', { class: 'btn btn-primary', text: 'Gestionar listas', attrs: { type: 'button', 'data-autofocus': '' }, on: { click: () => app.openPage('lists') } }),
    ),
  );

  /* --- progreso --- */
  const progressText = h('div', { class: 'import-progress-text' });
  const progressTime = h('div', { class: 'hint' });
  const cancelBtn = h('button', { class: 'btn', text: 'Cancelar', attrs: { type: 'button' }, on: { click: () => cancel() } });
  const progress = h(
    'div',
    { class: 'panel import-progress hidden', attrs: { role: 'status', 'aria-live': 'polite' } },
    h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }),
    progressText,
    progressTime,
    h('div', { class: 'import-actions' }, cancelBtn),
  );

  const result = h('div', { class: 'import-result hidden' });
  host.appendChild(h('div', { class: 'import-page' }, form, limitBox, progress, result));

  function applyLimit(): void {
    if (busy || !result.classList.contains('hidden')) return;
    const limit = api.isAtLimit();
    form.classList.toggle('hidden', limit);
    limitBox.classList.toggle('hidden', !limit);
  }

  function showForm(focus: boolean): void {
    progress.classList.add('hidden');
    result.classList.add('hidden');
    applyLimit();
    if (focus) {
      const t = currentTab();
      if (t && !form.classList.contains('hidden')) t.btn.focus();
      else {
        const b = limitBox.querySelector('button');
        if (b) (b as HTMLElement).focus();
      }
    }
  }

  function currentTab(): Tab | null {
    for (let i = 0; i < tabs.length; i++) if (tabs[i].btn.getAttribute('aria-pressed') === 'true') return tabs[i];
    return null;
  }

  function stopElapsed(): void {
    window.clearInterval(elapsedTimer);
    elapsedTimer = 0;
  }

  function cancel(): void {
    if (abortable) abortable.abort();
  }

  function run(job: ImportJob): void {
    if (busy || destroyed) return;
    busy = true;
    lastJob = job;
    const ab = makeAbortable();
    abortable = ab;
    const started = Date.now();
    progressText.textContent = job.label;
    progressTime.textContent = '';
    cancelBtn.classList.toggle('hidden', job.cancellable === false);
    form.classList.add('hidden');
    limitBox.classList.add('hidden');
    result.classList.add('hidden');
    progress.classList.remove('hidden');
    if (job.cancellable === false) {
      // sin botón de cancelar el foco se queda en el panel de progreso
      progress.setAttribute('tabindex', '-1');
      progress.focus();
    } else cancelBtn.focus();
    elapsedTimer = window.setInterval(() => {
      progressTime.textContent = 'Esperando… ' + Math.round((Date.now() - started) / 1000) + ' s';
    }, 1000);
    let p: Promise<ImportResultLike>;
    try {
      p = job.run(ab.signal);
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then((res) => importedList(res.playlist).then(() => res)).then(
      (res) => {
        stopElapsed();
        abortable = null;
        busy = false;
        if (destroyed) return;
        showResult(res);
      },
      (err: unknown) => {
        stopElapsed();
        abortable = null;
        busy = false;
        if (destroyed) return;
        showForm(true);
        if (isAbort(err)) {
          toast('Importación cancelada', { kind: 'info' });
          return;
        }
        showImportError(err, {
          retry: () => {
            if (lastJob) run(lastJob);
          },
          file: () => {
            selectTab('file', false);
            fileInput.click();
            const t = currentTab();
            if (t) t.focus();
          },
          text: () => selectTab('text', true),
          url: () => selectTab('url', true),
          xtream: () => selectTab('xtream', true),
          manage: () => app.openPage('lists'),
        });
      },
    );
  }

  function showResult(res: ImportResultLike): void {
    progress.classList.add('hidden');
    form.classList.add('hidden');
    limitBox.classList.add('hidden');
    clear(result);
    const rep = res.report;
    const box = h(
      'div',
      { class: 'panel' },
      h('h2', { class: 'panel-title import-ok' }, icon('check', { size: 28 }), res.playlist.updatedAt > res.playlist.createdAt ? 'Lista actualizada' : 'Lista añadida'),
      h('p', { class: 'import-list-name', text: res.playlist.name }),
      h('p', { class: 'msg-ok import-report', text: formatReport(rep) + (rep.duplicates > 0 ? ' (' + rep.duplicates + ' duplicados omitidos)' : '') }),
    );
    if (res.notice) box.appendChild(h('div', { class: 'notice', text: res.notice }));
    if (res.usedFallback) {
      box.appendChild(
        h('div', { class: 'notice' }, 'No se pudo descargar la lista completa de iptv-org: se ha cargado la demostración básica de 10 canales incluida en la app. Puedes actualizarla desde Listas cuando tengas conexión.'),
      );
    }
    if (rep.issues && rep.issues.length) {
      const lines = issueLines(rep.issues, 10);
      const detail = h('div', { class: 'import-issues hidden' }, lines.map((t) => h('div', { text: t })));
      const toggle = h('button', {
        class: 'btn btn-ghost',
        text: 'Ver detalle (' + lines.length + (lines.length === 1 ? ' línea)' : ' líneas)'),
        attrs: { type: 'button', 'aria-expanded': 'false' },
        on: {
          click: () => {
            const open = detail.classList.contains('hidden');
            detail.classList.toggle('hidden', !open);
            toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            toggle.textContent = (open ? 'Ocultar detalle (' : 'Ver detalle (') + lines.length + (lines.length === 1 ? ' línea)' : ' líneas)');
          },
        },
      });
      box.appendChild(h('div', { class: 'import-actions' }, toggle));
      box.appendChild(detail);
    }
    const again = h('button', {
      class: 'btn',
      text: 'Añadir otra lista',
      attrs: { type: 'button' },
      on: {
        click: () => {
          urlInput.value = '';
          textArea.value = '';
          nameInput.value = '';
          showForm(true);
        },
      },
    });
    const done = h('button', { class: 'btn btn-primary', text: 'Ver canales', attrs: { type: 'button' }, on: { click: () => app.goHome() } });
    box.appendChild(h('div', { class: 'import-actions' }, done, again));
    result.appendChild(box);
    result.classList.remove('hidden');
    done.focus();
  }

  cleanups.push(
    subscribeState((ev) => {
      if (ev === 'lists' && !destroyed) applyLimit();
    }),
  );

  const first = pendingTab && tabs.some((t) => t.id === pendingTab) ? (pendingTab as string) : tabs[0].id;
  pendingTab = null;
  selectTab(first, false);
  for (let i = 0; i < tabs.length; i++) if (tabs[i].id === first) tabs[i].btn.setAttribute('data-autofocus', '');
  applyLimit();

  return () => {
    destroyed = true;
    if (abortable) abortable.abort();
    stopElapsed();
    for (let i = 0; i < cleanups.length; i++) cleanups[i]();
    for (let i = 0; i < extraHandles.length; i++) {
      try {
        if (extraHandles[i].destroy) (extraHandles[i].destroy as () => void)();
      } catch (_e) {
        /* limpieza best-effort */
      }
    }
  };
}

/* ───────────────────────── Bienvenida (primer arranque, sin listas) ───────────────────────── */

export interface Welcome {
  readonly el: HTMLElement;
  focus(): boolean;
  destroy(): void;
}

/**
 * Sin listas la app nunca queda vacía sin salida: el botón de demostración está enfocado. Decisión: no se precarga
 * nada a escondidas; la demostración remota se pide al pulsar y, si falla (sin red, bloqueo...), importDemo usa la
 * copia embebida de 10 canales y, como último recurso, ensureDemoFallback(). La demo completa sigue disponible
 * desde Listas > Actualizar y desde Añadir lista > Demo.
 */
export function createWelcome(app: AppContext): Welcome {
  let destroyed = false;
  let busy = false;
  let abortable: Abortable | null = null;
  let timer = 0;

  const demoBtn = h('button', { class: 'btn btn-primary btn-xl', text: DEMO_BUTTON_TEXT, attrs: { type: 'button', 'data-autofocus': '' }, on: { click: () => runDemo() } });
  const ownBtn = h('button', { class: 'btn', text: 'Añadir mi lista', attrs: { type: 'button' }, on: { click: () => openImportPage(app) } });
  const choices = h('div', { class: 'welcome-actions' }, demoBtn, ownBtn);
  // U6: un aparato recién instalado puede recibir listas a distancia sin tocar nada más.
  const codeText = h('div', { class: 'rm-id welcome-code', attrs: { role: 'status', 'aria-label': 'Código de este aparato' } });
  const remoteBox = h('div', { class: 'welcome-remote' });
  const offDevice = subscribeDevice(() => paintCode());
  function paintCode(): void {
    const d = getDeviceNow();
    codeText.textContent = d ? d.id : '…';
  }
  if (hasPage('remote')) {
    remoteBox.appendChild(h('p', { class: 'hint', text: 'Código de este aparato (para enviarle listas desde otro sitio):' }));
    remoteBox.appendChild(codeText);
    remoteBox.appendChild(h('div', { class: 'welcome-actions' }, h('button', { class: 'btn', text: 'Gestión a distancia', attrs: { type: 'button', 'data-focus-key': 'welcome-remote' }, on: { click: () => app.openPage('remote') } })));
    paintCode();
    ensureDevice().then(paintCode, paintCode);
  }
  const progressText = h('div', { class: 'import-progress-text', text: 'Cargando canales de demostración…' });
  const progressTime = h('div', { class: 'hint' });
  const cancelBtn = h('button', { class: 'btn', text: 'Cancelar', attrs: { type: 'button' }, on: { click: () => abortable && abortable.abort() } });
  const progress = h(
    'div',
    { class: 'import-progress hidden', attrs: { role: 'status', 'aria-live': 'polite' } },
    h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }),
    progressText,
    progressTime,
    h('div', { class: 'import-actions' }, cancelBtn),
  );
  const el = h(
    'div',
    { class: 'welcome' },
    h(
      'div',
      { class: 'welcome-card' },
      h('h1', { class: 'welcome-brand' }, brandWordmark(44)),
      h('p', { class: 'welcome-lead', text: 'Reproductor de listas M3U. Tus listas y favoritos se quedan en este dispositivo: sin cuentas ni seguimiento.' }),
      choices,
      remoteBox,
      progress,
      h('p', { class: 'hint welcome-note', text: 'Tinta TV solo reproduce lo que tú cargues. La demostración usa televisiones públicas y gratuitas del proyecto iptv-org.' }),
    ),
  );

  function setBusy(b: boolean): void {
    busy = b;
    choices.classList.toggle('hidden', b);
    remoteBox.classList.toggle('hidden', b);
    progress.classList.toggle('hidden', !b);
    if (b) cancelBtn.focus();
  }

  function stopTimer(): void {
    window.clearInterval(timer);
    timer = 0;
  }

  function runDemo(): void {
    if (busy || destroyed) return;
    setBusy(true);
    const ab = makeAbortable();
    abortable = ab;
    const started = Date.now();
    progressTime.textContent = '';
    timer = window.setInterval(() => {
      progressTime.textContent = 'Esperando… ' + Math.round((Date.now() - started) / 1000) + ' s';
    }, 1000);
    importDemo({ signal: ab.signal })
      .catch((e: unknown) => {
        if (isAbort(e) || (isImportError(e) && e.kind === 'limit')) throw e;
        return ensureDemoFallback().then((p) => {
          if (!p) throw e;
          return { playlist: p, report: { imported: p.channelCount, ignored: 0, duplicates: 0, issues: [] }, usedFallback: true };
        });
      })
      .then((res) =>
        importedList(res.playlist).then(() => {
          toast(
            res.usedFallback ? 'Sin conexión con iptv-org: se ha cargado la demostración básica de 10 canales' : formatReport(res.report),
            { kind: 'success', duration: 4000 },
          );
        }),
      )
      .then(
        () => {
          stopTimer();
          abortable = null;
          busy = false;
        },
        (err: unknown) => {
          stopTimer();
          abortable = null;
          if (destroyed) return;
          setBusy(false);
          demoBtn.focus();
          if (isAbort(err)) {
            toast('Cancelado', { kind: 'info' });
            return;
          }
          showImportError(err, {
            retry: runDemo,
            file: () => openImportPage(app, 'file'),
            text: () => openImportPage(app, 'text'),
            url: () => openImportPage(app, 'url'),
            xtream: () => openImportPage(app, 'xtream'),
          });
        },
      );
  }

  return {
    el,
    focus: () => {
      if (busy) return cancelBtn.focus(), true;
      demoBtn.focus();
      return document.activeElement === demoBtn;
    },
    destroy() {
      destroyed = true;
      offDevice();
      if (abortable) abortable.abort();
      stopTimer();
    },
  };
}
