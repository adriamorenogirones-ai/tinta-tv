/**
 * Página "Guía": interruptor de la guía automática, estado, importar otra por URL / archivo / texto, borrar con confirmación, progreso
 * con cancelación y errores con las alternativas visibles (Importar archivo / Pegar texto / Reintentar).
 */
import { alternativesFor, errorHint } from '../importers';
import type { Alternative } from '../importers';
import {
  cancelAutoGuide,
  getAutoGuideState,
  getEpgIndicator,
  getEpgInfo,
  importEpgFromFile,
  importEpgFromText,
  importEpgFromUrl,
  isEpgBusy,
  loadEpg,
  refreshAutoGuide,
  removeEpg,
  subscribeEpg,
} from '../epg';
import type { EpgImportResult, EpgProgress } from '../epg';
import { getSettings, subscribe as subscribeSettings, updateSettings } from '../settings';
import { isImportError } from '../types';
import { clear, h, icon } from './dom';
import { confirmDialog, openDialog } from './dialog';
import type { DialogButton } from './dialog';
import { toast } from './toast';
import { formatInt, registerPage } from './shared';
import type { AppContext } from './shared';

function two(n: number): string {
  return (n < 10 ? '0' : '') + n;
}

function formatDate(ts: number): string {
  const d = new Date(ts);
  return two(d.getDate()) + '/' + two(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
}

function isAbort(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError';
}

function errText(e: unknown): string {
  return e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' && (e as Error).message ? (e as Error).message : 'Error desconocido.';
}

const PHASE_TEXT: { [k: string]: string } = {
  reading: 'Descargando la guía…',
  decompressing: 'Descomprimiendo…',
  parsing: 'Analizando el XML (puede tardar un poco en guías grandes)…',
  scanning: 'Seleccionando los programas de ayer, hoy y mañana…',
  saving: 'Guardando la guía…',
};

function hintFor(e: unknown): string {
  if (!isImportError(e)) return '';
  switch (e.kind) {
    case 'cors':
      return 'Descarga el archivo XMLTV en otro dispositivo e impórtalo como archivo, o copia su contenido y pégalo.';
    case 'not-m3u':
      return 'Hace falta un archivo XMLTV (.xml o .xml.gz) completo y válido.';
    case 'empty':
      return 'Prueba con otro archivo o con una guía más reciente.';
    case 'limit':
      return 'Importa un archivo .xml ya descomprimido o una guía más pequeña.';
    default:
      return errorHint(e.kind);
  }
}

export function mountEpgPage(host: HTMLElement, _app: AppContext): () => void {
  let destroyed = false;
  let busy = false;
  let abort: AbortController | null = null;
  let lastJob: ((signal: AbortSignal | undefined, onProgress: (p: EpgProgress) => void) => Promise<EpgImportResult>) | null = null;

  /* --- estado --- */
  const indicator = h('h2', { class: 'panel-title', attrs: { 'data-autofocus': '', tabindex: 0 } });
  const detail = h('p', { class: 'muted' });
  const autoLabel = h('span', { class: 'label', text: 'Guía automática', attrs: { id: 'epg-auto-label' } });
  const autoState = h('span', { class: 'switch-state' });
  const autoSwitch = h(
    'button',
    { class: 'switch', attrs: { type: 'button', role: 'switch', 'aria-checked': 'true', 'aria-labelledby': 'epg-auto-label' }, on: { click: () => updateSettings({ autoGuide: !getSettings().autoGuide }) } },
    h('span', { class: 'switch-track', attrs: { 'aria-hidden': 'true' } }, h('span', { class: 'switch-knob' })),
    autoState,
  );
  const help = h('p', {
    class: 'hint',
    text: 'Se descarga y se renueva sola desde una guía pública de televisión española (dobleM, en GitHub), buscando tus canales por su nombre. No se envía ningún dato de tus listas. Los canales que no estén en esa guía salen como «Sin guía».',
  });
  const updateBtn = h('button', { class: 'btn', text: 'Actualizar ahora', attrs: { type: 'button' }, on: { click: () => updateNow() } });
  const removeBtn = h('button', { class: 'btn btn-danger', text: 'Borrar guía', attrs: { type: 'button' }, on: { click: () => doRemove() } });
  const status = h('section', { class: 'panel', attrs: { 'aria-label': 'Estado de la guía' } }, indicator, detail, h('div', { class: 'field' }, autoLabel, autoSwitch), help, h('div', { class: 'import-actions' }, updateBtn, removeBtn));

  /* --- progreso --- */
  const progressText = h('div', { class: 'import-progress-text' });
  const cancelBtn = h('button', { class: 'btn', text: 'Cancelar', attrs: { type: 'button' }, on: { click: () => (abort ? abort.abort() : undefined) } });
  const progress = h(
    'div',
    { class: 'panel import-progress hidden', attrs: { role: 'status', 'aria-live': 'polite' } },
    h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }),
    progressText,
    h('div', { class: 'import-actions' }, cancelBtn),
  );

  /* --- formulario --- */
  const urlInput = h('input', { class: 'input', attrs: { type: 'url', placeholder: 'https://servidor.com/guia.xml', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', inputmode: 'url' } });
  const urlMsg = h('div', { class: 'msg-error import-msg', attrs: { role: 'alert' } });
  const urlBtn = h('button', { class: 'btn btn-primary', text: 'Importar desde la URL', attrs: { type: 'button' }, on: { click: () => submitUrl() } });
  urlInput.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      submitUrl();
    }
  });
  const fileInput = h('input', { class: 'sr-only', attrs: { type: 'file', tabindex: -1, 'aria-hidden': 'true', 'data-nav-skip': '', accept: '.xml,.gz,.xmltv,application/xml,text/xml,application/gzip' } });
  const fileBtn = h('button', { class: 'btn', attrs: { type: 'button' }, on: { click: () => fileInput.click() } }, icon('upload', { size: 24 }), 'Importar archivo…');
  fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0];
    if (!f) return;
    fileInput.value = '';
    start((signal, onProgress) => importEpgFromFile(f, { signal, onProgress }));
  });
  const textArea = h('textarea', { class: 'textarea', attrs: { placeholder: '<?xml version="1.0"?>\n<tv>\n  <programme start="…" stop="…" channel="…">…', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' } });
  const textMsg = h('div', { class: 'msg-error import-msg', attrs: { role: 'alert' } });
  const textBtn = h('button', { class: 'btn', text: 'Importar texto', attrs: { type: 'button' }, on: { click: () => submitText() } });

  const form = h(
    'section',
    { class: 'panel', attrs: { 'aria-label': 'Importar guía' } },
    h('h2', { class: 'panel-title', text: 'Usar otra guía' }),
    h('p', { class: 'hint', text: 'Solo si tienes una propia (archivo XMLTV). Se empareja por el identificador de cada canal (tvg-id) y sustituye a la automática hasta que se quede sin programas, en unos dos días.' }),
    h('label', { class: 'field' }, h('span', { class: 'label', text: 'Dirección de la guía (URL)' }), urlInput, h('span', { class: 'hint', text: 'Si tu proveedor bloquea la descarga desde el navegador, importa el archivo o pega el texto.' })),
    urlMsg,
    h('div', { class: 'import-actions' }, urlBtn, fileBtn, fileInput),
    h('div', { class: 'import-gap' }),
    h('label', { class: 'field' }, h('span', { class: 'label', text: 'O pega el contenido XMLTV' }), textArea),
    textMsg,
    h('div', { class: 'import-actions' }, textBtn),
  );

  const resultBox = h('div', { attrs: { role: 'status', 'aria-live': 'polite' } });
  host.appendChild(h('div', { class: 'lists-page epg-page' }, status, progress, resultBox, form));

  /* --- estado visible --- */
  function render(): void {
    if (destroyed) return;
    const info = getEpgInfo();
    indicator.textContent = getEpgIndicator();
    const auto = getAutoGuideState();
    const on = getSettings().autoGuide;
    autoSwitch.setAttribute('aria-checked', on ? 'true' : 'false');
    autoSwitch.classList.toggle('is-on', on);
    autoState.textContent = on ? 'Activada' : 'Desactivada';
    updateBtn.textContent = auto.running ? 'Cancelar' : 'Actualizar ahora';
    updateBtn.classList.toggle('hidden', !on || busy);
    if (auto.running) {
      detail.textContent = 'Actualizando la guía… Puedes seguir usando la app mientras tanto.';
    } else if (auto.error && on) {
      detail.textContent = 'No se ha podido actualizar: ' + auto.error + ' Se volverá a intentar solo.';
    } else if (info.auto) {
      detail.textContent = 'Última actualización: ' + formatDate(info.updatedAt) + '.';
    } else if (info.loaded) {
      detail.textContent =
        'Última actualización: ' + formatDate(info.updatedAt) + (info.source ? ' · origen: ' + info.source : '') + ' · ' + formatInt(info.programmes) + ' programas de ' + formatInt(info.channels) + ' ' + (info.channels === 1 ? 'canal' : 'canales') + ' en total.';
    } else {
      detail.textContent = on ? 'Se descargará sola en unos segundos, en cuanto haya una lista de canales.' : 'La guía automática está desactivada.';
    }
    // La automática se quita con su interruptor (si no, volvería a descargarse).
    removeBtn.classList.toggle('hidden', !info.loaded || info.auto);
    removeBtn.disabled = busy;
  }

  function updateNow(): void {
    if (getAutoGuideState().running) {
      cancelAutoGuide();
      return;
    }
    refreshAutoGuide().then(
      (ok) => {
        if (ok && !destroyed) toast('Guía actualizada', { kind: 'success' });
      },
      () => undefined,
    );
  }

  function setBusy(b: boolean, label?: string): void {
    busy = b;
    form.classList.toggle('hidden', b);
    progress.classList.toggle('hidden', !b);
    if (b) progressText.textContent = label || PHASE_TEXT.reading;
    render();
  }

  /* --- importación --- */
  function start(job: (signal: AbortSignal | undefined, onProgress: (p: EpgProgress) => void) => Promise<EpgImportResult>): void {
    if (busy || destroyed) return;
    if (isEpgBusy()) {
      toast('La guía se está actualizando. Espera a que termine o cancélala.', { kind: 'info' });
      return;
    }
    lastJob = job;
    abort = typeof AbortController !== 'undefined' ? new AbortController() : null;
    cancelBtn.classList.toggle('hidden', !abort);
    clear(resultBox);
    setBusy(true);
    cancelBtn.focus();
    let p: Promise<EpgImportResult>;
    try {
      p = job(abort ? abort.signal : undefined, (pr) => {
        if (destroyed) return;
        let t = PHASE_TEXT[pr.phase] || PHASE_TEXT.reading;
        if (pr.phase === 'scanning' && pr.total) t += ' ' + Math.round(((pr.done || 0) / pr.total) * 100) + ' %';
        progressText.textContent = t;
      });
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(
      (res) => {
        abort = null;
        if (destroyed) return;
        setBusy(false);
        showResult(res);
        urlBtn.focus();
      },
      (err: unknown) => {
        abort = null;
        if (destroyed) return;
        setBusy(false);
        if (isAbort(err)) {
          toast('Importación cancelada. La guía anterior no se ha tocado.', { kind: 'info' });
          urlBtn.focus();
          return;
        }
        showError(err);
      },
    );
  }

  function showResult(res: EpgImportResult): void {
    clear(resultBox);
    const lines = [
      'Guía importada: ' + formatInt(res.programmes) + ' programas de ' + formatInt(res.channels) + ' ' + (res.channels === 1 ? 'canal' : 'canales') + ' (de ' + formatInt(res.total) + ' en el archivo).',
      res.matched + ' ' + (res.matched === 1 ? 'canal de tu lista activa tiene' : 'canales de tu lista activa tienen') + ' guía.',
    ];
    if (res.matched === 0) lines.push('Ningún canal de la lista activa coincide por tvg-id: no se mostrará nada en el reproductor hasta que haya coincidencias.');
    if (res.truncated) lines.push('La guía era enorme y se ha recortado; faltan programas de algunos canales.');
    const box = h('div', { class: 'panel' }, h('h2', { class: 'panel-title import-ok' }, icon('check', { size: 28 }), 'Guía actualizada'));
    for (let i = 0; i < lines.length; i++) box.appendChild(h('p', { class: i === 0 ? 'msg-ok' : 'muted', text: lines[i] }));
    resultBox.appendChild(box);
    toast('Guía importada', { kind: 'success' });
  }

  function showError(err: unknown): void {
    const body = h('div', null, h('p', { class: 'dialog-text', text: errText(err) }));
    const hint = hintFor(err);
    if (hint) body.appendChild(h('p', { class: 'hint', text: hint }));
    body.appendChild(h('p', { class: 'hint', text: 'La guía anterior se conserva sin cambios.' }));
    const alts: Alternative[] = isImportError(err) ? alternativesFor(err.kind) : ['retry', 'file', 'text'];
    const labels: { [k: string]: string } = { retry: 'Reintentar', file: 'Importar archivo', text: 'Pegar texto', url: 'Probar otra dirección' };
    const buttons: DialogButton[] = [];
    for (let i = 0; i < alts.length; i++) {
      const a = alts[i];
      if (a === 'xtream') continue;
      if (a === 'retry' && !lastJob) continue;
      buttons.push({ label: labels[a], value: a, kind: buttons.length === 0 ? 'primary' : 'default' });
    }
    buttons.push({ label: 'Cerrar', value: 'close' });
    openDialog({
      title: 'No se pudo importar la guía',
      body,
      buttons,
      className: 'dialog-wide',
      onClose: (r) => {
        if (destroyed) return;
        if (r === 'retry' && lastJob) start(lastJob);
        else if (r === 'file') fileInput.click();
        else if (r === 'text') textArea.focus();
        else if (r === 'url') urlInput.focus();
        else urlBtn.focus();
      },
    });
  }

  function submitUrl(): void {
    const v = urlInput.value.trim();
    if (!v) {
      urlMsg.textContent = 'Escribe la dirección de la guía.';
      urlInput.classList.add('input-error');
      urlInput.focus();
      return;
    }
    urlMsg.textContent = '';
    urlInput.classList.remove('input-error');
    start((signal, onProgress) => importEpgFromUrl(v, { signal, onProgress }));
  }

  function submitText(): void {
    const v = textArea.value;
    if (!v.trim()) {
      textMsg.textContent = 'Pega primero el contenido de la guía.';
      textArea.classList.add('input-error');
      textArea.focus();
      return;
    }
    textMsg.textContent = '';
    textArea.classList.remove('input-error');
    start((signal, onProgress) => importEpgFromText(v, { signal, onProgress }));
  }

  function doRemove(): void {
    if (busy) return;
    confirmDialog({
      title: '¿Borrar la guía?',
      message: 'Se borrarán todos los programas guardados. Podrás importar otra guía cuando quieras.',
      confirmLabel: 'Borrar guía',
      danger: true,
    }).then((ok) => {
      if (!ok || destroyed) return;
      removeEpg().then(
        () => {
          if (destroyed) return;
          clear(resultBox);
          toast('Guía borrada', { kind: 'success' });
          urlBtn.focus();
        },
        (e: unknown) => toast('No se pudo borrar la guía: ' + errText(e), { kind: 'error' }),
      );
    });
  }

  const off = subscribeEpg(render);
  const offSettings = subscribeSettings(render);
  loadEpg().then(render);
  render();

  return () => {
    destroyed = true;
    off();
    offSettings();
    if (abort) abort.abort();
  };
}

registerPage({ id: 'epg', title: 'Ajustes de la guía', icon: 'calendar', mount: mountEpgPage });
