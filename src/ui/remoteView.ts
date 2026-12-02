/**
 * U6 · Página "Gestión a distancia" (id 'remote') y manejo de los enlaces dirigidos (payload v2).
 *
 * - Este aparato: identificador, nombre editable, QR "de este aparato" (solo id + nombre + URL de la app).
 * - Configuración remota: URL https de un JSON del usuario, estado, "Comprobar ahora", confirmación y registro.
 * - Plantilla JSON con el id de este aparato rellenado.
 * - Generador de enlaces/QR dirigidos a otro aparato (add | update | remove).
 *
 * Todo con mando y táctil: botones y campos normales, sin gestos. Nada de innerHTML ni atributos style (CSP).
 */
import { DEFAULT_DEVICE_NAME, describeDevice, ensureDevice, getDeviceNow, normalizeTarget, regenerateDevice, renameDevice, subscribeDevice } from '../device';
import type { DeviceRecord } from '../device';
import {
  applyDirected,
  buildRemoteTemplate,
  checkRemoteNow,
  checkRemoteUrl,
  describeOps,
  formatSummary,
  getRemoteStatus,
  hasRemotePassword,
  setRemotePassword,
  planDirected,
  setRemoteHooks,
  startRemoteSync,
  subscribeRemote,
  summarizeOps,
} from '../remoteConfig';
import type { CheckMode, ConfirmAnswer, LogEntry, Plan, RemoteStatus } from '../remoteConfig';
import { WARN_TOO_BIG, buildTransferLink, hostOfUrl, validateAnyPayload } from '../qrPayload';
import type { DevicePayload, DirectedPayload, RemotePayload } from '../qrPayload';
import { buildQrMatrix, copyText, getPublicAppUrl, registerV2Handler, renderQrCanvas, showLinkDialog } from '../qr';
import { clearLanTrust, getLanState, lanSupported, startLan, stopLan, subscribeLan } from '../lanManager';
import { formatPin, formatRemaining } from '../lanLogic';
import { getSettings, subscribe as subscribeSettings, updateSettings } from '../settings';
import { getLists } from '../state';
import { stepValue } from '../settingsLogic';
import { clear, h } from './dom';
import { confirmDialog, openDialog } from './dialog';
import { registerPage } from './shared';
import type { AppContext } from './shared';
import { toast } from './toast';

/* ───────────────────────── Utilidades de UI ───────────────────────── */

function two(n: number): string {
  return (n < 10 ? '0' : '') + n;
}

function formatDate(ts: number): string {
  const d = new Date(ts);
  return two(d.getDate()) + '/' + two(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
}

function panel(title: string, ...children: Array<HTMLElement | null>): HTMLElement {
  const sec = h('section', { class: 'panel set-panel', attrs: { 'aria-label': title } }, h('h2', { class: 'panel-title', text: title }));
  for (let i = 0; i < children.length; i++) {
    const c = children[i];
    if (c) sec.appendChild(c);
  }
  return sec;
}

function textInput(placeholder: string, label: string, key: string, type: string = 'text'): HTMLInputElement {
  return h('input', {
    class: 'input',
    attrs: {
      type,
      placeholder,
      autocomplete: 'off',
      autocapitalize: 'off',
      autocorrect: 'off',
      spellcheck: 'false',
      inputmode: type === 'url' ? 'url' : null,
      'aria-label': label,
      'data-focus-key': key,
    },
  });
}

function field(label: string, input: HTMLElement, hint?: string): HTMLElement {
  const f = h('label', { class: 'field' }, h('span', { class: 'label', text: label }), input);
  if (hint) f.appendChild(h('span', { class: 'hint', text: hint }));
  return f;
}

function btn(label: string, key: string, onClick: () => void, extra?: string): HTMLButtonElement {
  return h('button', { class: 'btn' + (extra ? ' ' + extra : ''), text: label, attrs: { type: 'button', 'data-focus-key': key }, on: { click: onClick } });
}

function onEnter(input: HTMLInputElement, fn: () => void): void {
  input.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      fn();
    }
  });
}

function errText(e: unknown): string {
  return e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' && (e as Error).message ? (e as Error).message : 'error desconocido';
}

/** Selector segmentado mínimo (misma apariencia que Ajustes). */
function seg<T extends string>(label: string, key: string, options: Array<{ value: T; label: string }>, initial: T, onChange: (v: T) => void): { el: HTMLElement; get(): T } {
  let cur = initial;
  const btns: HTMLButtonElement[] = [];
  const el = h('div', { class: 'seg', attrs: { role: 'group', 'aria-label': label } });
  const paint = (): void => {
    for (let i = 0; i < btns.length; i++) {
      const on = options[i].value === cur;
      btns[i].classList.toggle('is-active', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  };
  for (let i = 0; i < options.length; i++) {
    const o = options[i];
    const b = h('button', {
      class: 'seg-btn',
      text: o.label,
      attrs: { type: 'button', 'aria-pressed': 'false', 'data-focus-key': key + ':' + o.value },
      on: {
        click: () => {
          cur = o.value;
          paint();
          onChange(cur);
        },
      },
    });
    btns.push(b);
    el.appendChild(b);
  }
  paint();
  return { el, get: () => cur };
}

/* ───────────────────────── Enlaces recibidos (v2) ───────────────────────── */

let dialogBusy = false;
const prefillListeners: Array<(id: string) => void> = [];
let pendingPrefill = '';

function setPrefill(id: string, app: AppContext): void {
  pendingPrefill = id;
  for (let i = 0; i < prefillListeners.length; i++) prefillListeners[i](id);
  if (prefillListeners.length === 0) app.openPage('remote');
}

function infoDialog(title: string, lines: string[], hint?: string): void {
  const body = h('div', null);
  for (let i = 0; i < lines.length; i++) body.appendChild(h('p', { class: 'dialog-text', text: lines[i] }));
  if (hint) body.appendChild(h('p', { class: 'hint', text: hint }));
  openDialog({ title, body, className: 'dialog-wide', buttons: [{ label: 'Cerrar', kind: 'primary' }] });
}

function handleDevicePayload(p: DevicePayload, app: AppContext): void {
  ensureDevice().then((me) => {
    const who = describeDevice({ id: p.i, name: p.n || DEFAULT_DEVICE_NAME });
    if (p.i === me.id) {
      infoDialog('Este QR es de este mismo aparato', ['Es el identificador de este aparato: «' + me.id + '».'], 'Para gestionar otro aparato, escanea o abre el QR que muestra ese aparato.');
      return;
    }
    openDialog({
      title: 'Aparato ' + p.i,
      className: 'dialog-wide',
      body: h(
        'div',
        null,
        h('p', { class: 'dialog-text', text: 'Este QR identifica a «' + who + '». No lleva contraseñas ni listas.' }),
        h('p', { class: 'hint', text: 'Puedes preparar un enlace o QR dirigido a ese aparato para añadirle, cambiarle o borrarle listas.' }),
      ),
      buttons: [
        { label: 'Cerrar', value: 'close' },
        { label: 'Preparar un enlace para él', value: 'go', kind: 'primary', autofocus: true },
      ],
      onClose: (r) => {
        if (r === 'go') setPrefill(p.i, app);
      },
    });
  });
}

function handleDirected(p: DirectedPayload, app: AppContext): void {
  if (dialogBusy) return;
  ensureDevice().then((me) => {
    const plan = planDirected(p, getLists(), me.id);
    if (plan.kind === 'mismatch') {
      infoDialog(
        'Enlace para otro aparato',
        ['Este enlace es para el aparato «' + plan.target + '»; este es «' + plan.device + '».'],
        'No se ha cambiado nada. Abre el enlace en el aparato indicado, o crea otro enlace con el identificador de este.',
      );
      return;
    }
    if (plan.kind === 'invalid') {
      infoDialog('No se puede aplicar el enlace', [plan.reason], 'No se ha cambiado nada.');
      return;
    }
    if (plan.kind === 'noop') {
      toast(plan.message, { kind: 'info', duration: 4500 });
      return;
    }
    dialogBusy = true;
    const body = h('div', null);
    for (let i = 0; i < plan.lines.length; i++) body.appendChild(h('p', { class: 'dialog-text', text: plan.lines[i] }));
    if (plan.wildcard) body.appendChild(h('p', { class: 'hint', text: 'Este enlace sirve para cualquier aparato («*»). Comprueba que quieres aplicarlo aquí.' }));
    body.appendChild(h('p', { class: 'hint', text: 'Solo se aplicará si lo confirmas. Aparato: ' + describeDevice(me) + '.' }));
    const remove = plan.op.type === 'remove';
    const confirmLabel = plan.op.type === 'add' ? 'Añadir lista' : remove ? 'Borrar lista' : 'Aplicar cambios';
    openDialog({
      title: plan.title,
      body,
      className: 'dialog-wide',
      buttons: [
        { label: 'Cancelar', value: 'cancel', autofocus: remove },
        { label: confirmLabel, value: 'ok', kind: remove ? 'danger' : 'primary' },
      ],
      onClose: (r) => {
        dialogBusy = false;
        if (r !== 'ok') return;
        toast('Aplicando…', { kind: 'info', duration: 2500 });
        applyDirected(plan).then(
          (res) => {
            if (res.failed.length) toast('No se ha podido aplicar: ' + res.failed[0], { kind: 'error', duration: 7000 });
            else toast(res.lines.length ? res.lines[0] : 'Hecho', { kind: 'success', duration: 4500 });
            app.goHome();
          },
          (e: unknown) => toast('No se ha podido aplicar: ' + errText(e), { kind: 'error', duration: 7000 }),
        );
      },
    });
  });
}

/** Enlace del panel de control: deja puesta la dirección del archivo de configuración remota, tras confirmarlo. */
function handleRemotePayload(p: RemotePayload): void {
  const chk = checkRemoteUrl(p.ru);
  if (!chk.ok || !/^https:/i.test(chk.url)) {
    infoDialog('No se puede aplicar el enlace', ['La dirección del archivo no es válida o no es https.'], 'No se ha cambiado nada.');
    return;
  }
  const current = getSettings().remoteUrl;
  if (current === chk.url) {
    if (p.rp) {
      setRemotePassword(p.rp);
      toast('Contraseña del archivo guardada en este aparato. Comprobando…', { kind: 'success', duration: 3500 });
      void checkRemoteNow('manual');
      return;
    }
    toast('Este aparato ya sigue ese archivo de configuración remota.', { kind: 'info', duration: 4500 });
    return;
  }
  if (dialogBusy) return;
  dialogBusy = true;
  const host = hostOfUrl(chk.url) || 'servidor desconocido';
  const body = h('div', null);
  body.appendChild(h('p', { class: 'dialog-text', text: 'Este enlace quiere que este aparato siga un archivo de configuración remota' + (p.n ? ' («' + p.n + '»)' : '') + '.' }));
  body.appendChild(h('p', { class: 'dialog-text', text: 'Servidor: ' + host }));
  if (current) body.appendChild(h('p', { class: 'hint', text: 'Sustituirá la dirección actual (' + (hostOfUrl(current) || 'otra') + ').' }));
  if (p.rp) body.appendChild(h('p', { class: 'hint', text: 'El enlace lleva también la contraseña del archivo: se guardará en este aparato.' }));
  body.appendChild(h('p', { class: 'hint', text: 'Después, los cambios de listas del archivo se aplicarán en este aparato (con tu confirmación, si tienes activado ese ajuste). Confirma solo si reconoces el enlace.' }));
  openDialog({
    title: 'Seguir un archivo de configuración remota',
    body,
    className: 'dialog-wide',
    buttons: [
      { label: 'Cancelar', value: 'cancel' },
      { label: 'Seguir este archivo', value: 'ok', kind: 'primary', autofocus: true },
    ],
    onClose: (r) => {
      dialogBusy = false;
      if (r !== 'ok') return;
      if (p.rp) setRemotePassword(p.rp);
      updateSettings({ remoteUrl: chk.url });
      toast('Configuración remota guardada. Comprobando…', { kind: 'success', duration: 3000 });
      void checkRemoteNow('manual');
    },
  });
}

registerV2Handler((p, app) => {
  if (p.a === 'device') handleDevicePayload(p, app);
  else if (p.a === 'remote') handleRemotePayload(p);
  else handleDirected(p, app);
});

/* ───────────────────────── Confirmación de cambios remotos ───────────────────────── */

function askConfirm(app: AppContext, plan: Plan, mode: CheckMode): Promise<ConfirmAnswer> {
  if (dialogBusy) return Promise.resolve('later');
  if (mode !== 'manual' && app.isPlayerOpen()) {
    toast('Hay cambios pendientes en tus listas (archivo remoto).', {
      kind: 'info',
      duration: 12000,
      action: { label: 'Revisar', onClick: () => void checkRemoteNow('manual') },
    });
    return Promise.resolve('later');
  }
  return new Promise<ConfirmAnswer>((resolve) => {
    dialogBusy = true;
    const body = h('div', null);
    const lines = describeOps(plan.ops);
    const ul = h('ul', { class: 'about-list' });
    for (let i = 0; i < lines.length; i++) ul.appendChild(h('li', { text: lines[i] }));
    body.appendChild(h('p', { class: 'dialog-text', text: 'El archivo de configuración remota pide estos cambios en este aparato (' + formatSummary(summarizeOps(plan.ops)) + '):' }));
    body.appendChild(ul);
    for (let i = 0; i < plan.skipped.length; i++) body.appendChild(h('p', { class: 'hint', text: plan.skipped[i] }));
    body.appendChild(h('p', { class: 'hint', text: 'Solo se tocan las listas gestionadas desde el archivo; tus listas locales no cambian. Los borrados no se pueden deshacer.' }));
    openDialog({
      title: 'Cambios en tus listas',
      body,
      className: 'dialog-wide',
      buttons: [
        { label: 'Rechazar', value: 'no' },
        { label: 'Aplicar cambios', value: 'yes', kind: 'primary', autofocus: true },
      ],
      onClose: (r) => {
        dialogBusy = false;
        resolve(r === 'yes' ? 'yes' : r === 'no' ? 'no' : 'later');
      },
    });
  });
}

/** Arranque mínimo (lo llama main.ts): carga el id del aparato, conecta el aviso/confirmación y arranca el temporizador. */
export function startRemote(app: AppContext): void {
  setRemoteHooks({
    confirm: (plan, mode) => askConfirm(app, plan, mode),
    toast: (text, kind) => toast(text, { kind, duration: kind === 'error' ? 7000 : 5000 }),
    deviceId: () => {
      const d = getDeviceNow();
      return d ? d.id : null;
    },
  });
  ensureDevice().then(
    () => startRemoteSync(),
    () => startRemoteSync(),
  );
}

/* ───────────────────────── Página ───────────────────────── */

const STATUS_LABEL: { [k: string]: string } = {
  none: 'Sin comprobar todavía',
  ok: 'Aplicado',
  nochange: 'Todo al día',
  error: 'Error',
  declined: 'Cambios rechazados',
  pending: 'Cambios pendientes de confirmar',
  nosection: 'Sin sección para este aparato',
  locked: 'Archivo protegido',
};

export function mountRemotePage(host: HTMLElement, app: AppContext): () => void {
  let destroyed = false;
  let device: DeviceRecord | null = getDeviceNow();
  let deviceLink = '';

  /* ───── Este aparato ───── */
  const idText = h('div', { class: 'rm-id', attrs: { role: 'status', 'aria-label': 'Identificador de este aparato' } });
  const nameInput = textInput(DEFAULT_DEVICE_NAME, 'Nombre del aparato', 'rm-name');
  nameInput.maxLength = 40;
  const weakNote = h('div', { class: 'notice notice-warn hidden', text: 'Este navegador no tiene generador de números aleatorios seguro: el identificador se ha creado con un método más débil. No es un secreto, pero puedes regenerarlo desde otro navegador.' });
  const qrBox = h('div', { class: 'rm-qr hidden' });
  const qrNote = h('p', { class: 'hint rm-qr-note' });
  const qrActions = h('div', { class: 'import-actions hidden' });
  const showQrBtn = btn('Mostrar QR de este aparato', 'rm-dev-qr', () => toggleDeviceQr());
  const copyIdBtn = btn('Copiar identificador', 'rm-copy-id', () => {
    if (!device) return;
    const id = device.id;
    copyText(id).then((ok) => {
      if (destroyed) return;
      if (ok) toast('Identificador copiado', { kind: 'success' });
      else showLinkDialog(id);
    });
  });
  const saveNameBtn = btn('Guardar nombre', 'rm-save-name', () => saveName(), 'btn-primary');
  const regenBtn = btn('Regenerar identificador…', 'rm-regen', () => regen(), 'btn-danger');
  onEnter(nameInput, () => saveName());

  function paintDevice(): void {
    idText.textContent = device ? device.id : 'Generando…';
    if (device && document.activeElement !== nameInput) nameInput.value = device.name === DEFAULT_DEVICE_NAME ? '' : device.name;
    weakNote.classList.toggle('hidden', !(device && device.weak));
    if (!qrBox.classList.contains('hidden')) paintDeviceQr(true);
  }

  function saveName(): void {
    renameDevice(nameInput.value).then(
      (d) => {
        if (destroyed) return;
        device = d;
        paintDevice();
        toast('Nombre guardado: ' + d.name, { kind: 'success', duration: 2200 });
      },
      (e: unknown) => toast('No se ha podido guardar el nombre: ' + errText(e), { kind: 'error' }),
    );
  }

  function regen(): void {
    confirmDialog({
      title: '¿Regenerar el identificador?',
      message:
        'Este aparato tendrá otro identificador. Los enlaces, QR y secciones del archivo JSON que usen el identificador actual (' +
        (device ? device.id : '') +
        ') dejarán de funcionar aquí hasta que los actualices. Las listas no se tocan.',
      confirmLabel: 'Regenerar',
      cancelLabel: 'Cancelar',
      danger: true,
    }).then((ok) => {
      if (!ok || destroyed) return;
      regenerateDevice().then(
        (d) => {
          device = d;
          paintDevice();
          paintTemplate();
          toast('Nuevo identificador: ' + d.id, { kind: 'success', duration: 4000 });
        },
        (e: unknown) => toast('No se ha podido regenerar: ' + errText(e), { kind: 'error' }),
      );
    });
  }

  function toggleDeviceQr(): void {
    if (!qrBox.classList.contains('hidden')) {
      clear(qrBox);
      qrBox.classList.add('hidden');
      qrActions.classList.add('hidden');
      qrNote.textContent = '';
      showQrBtn.textContent = 'Mostrar QR de este aparato';
      deviceLink = '';
      return;
    }
    paintDeviceQr(false);
  }

  function qrSize(): number {
    return app.mode() === 'tv' ? 420 : Math.max(200, Math.min(300, (window.innerWidth || 360) - 72));
  }

  function paintDeviceQr(keep: boolean): void {
    if (!device) return;
    const info = getPublicAppUrl();
    if (!info.url) {
      qrNote.textContent = 'Para el QR hace falta la dirección pública de la app: escríbela en Ajustes > Dirección pública de la app.';
      qrBox.classList.add('hidden');
      qrActions.classList.add('hidden');
      return;
    }
    const payload: DevicePayload = { v: 2, a: 'device', i: device.id };
    if (device.name !== DEFAULT_DEVICE_NAME) payload.n = device.name;
    const tl = buildTransferLink(info.url, payload);
    const matrix = buildQrMatrix(tl.link);
    const canvas = matrix ? renderQrCanvas(matrix, qrSize(), 'Código QR de este aparato') : null;
    clear(qrBox);
    if (canvas) qrBox.appendChild(canvas);
    deviceLink = tl.link;
    qrBox.classList.remove('hidden');
    qrActions.classList.remove('hidden');
    showQrBtn.textContent = 'Ocultar QR';
    qrNote.textContent =
      'Este QR solo contiene el identificador, el nombre y la dirección de la app: nunca credenciales. Escanéalo desde otro aparato con Tinta TV para preparar enlaces dirigidos a este.' +
      (info.warning ? ' ' + info.warning : '');
    if (!keep && typeof qrBox.scrollIntoView === 'function') {
      try {
        qrBox.scrollIntoView({ block: 'nearest' });
      } catch (_e) {
        /* nada */
      }
    }
  }

  const copyDevLinkBtn = btn('Copiar enlace', 'rm-copy-devlink', () => {
    const link = deviceLink;
    if (!link) return;
    copyText(link).then((ok) => {
      if (ok) toast('Enlace copiado', { kind: 'success' });
      else showLinkDialog(link);
    });
  });
  qrActions.appendChild(copyDevLinkBtn);

  const devPanel = panel(
    'Este aparato',
    h('p', { class: 'muted set-lead', text: 'Cada aparato tiene un identificador corto para poder dictarlo. Sirve para dirigirle enlaces, QR y configuración remota. No es una contraseña.' }),
    idText,
    h('div', { class: 'import-actions' }, copyIdBtn),
    field('Nombre del aparato', nameInput, 'Por ejemplo «Fire TV salón». Solo ayuda a reconocerlo.'),
    h('div', { class: 'import-actions' }, saveNameBtn, regenBtn),
    weakNote,
    h('div', { class: 'import-gap' }),
    h('div', { class: 'import-actions' }, showQrBtn),
    qrBox,
    qrNote,
    qrActions,
  );

  /* ───── Configuración remota ───── */
  const urlInput = textInput('https://gist.githubusercontent.com/usuario/…/raw/tinta-tv.json', 'Dirección del JSON de configuración remota', 'rm-url', 'url');
  const urlMsg = h('div', { class: 'msg-error set-msg', attrs: { role: 'alert' } });
  const saveUrlBtn = btn('Guardar y comprobar', 'rm-url-save', () => saveUrl(), 'btn-primary');
  const clearUrlBtn = btn('Quitar', 'rm-url-clear', () => {
    updateSettings({ remoteUrl: '' });
    urlInput.value = '';
    urlMsg.textContent = '';
    toast('Configuración remota desactivada', { kind: 'info', duration: 2200 });
    paintStatus();
  });
  onEnter(urlInput, () => saveUrl());
  urlInput.addEventListener('input', () => {
    urlMsg.textContent = '';
    urlInput.classList.remove('input-error');
  });

  function saveUrl(): void {
    const raw = urlInput.value.trim();
    if (raw === '') {
      updateSettings({ remoteUrl: '' });
      paintStatus();
      toast('Configuración remota desactivada', { kind: 'info', duration: 2200 });
      return;
    }
    const chk = checkRemoteUrl(raw);
    if (!chk.ok) {
      urlMsg.textContent = chk.reason;
      urlInput.classList.add('input-error');
      urlInput.focus();
      return;
    }
    updateSettings({ remoteUrl: chk.url });
    urlInput.value = chk.url;
    runCheck();
  }

  /* Contraseña del archivo (si está cifrado). Nunca se muestra ni se rellena el campo con la guardada. */
  const pwInput = textInput('Contraseña del archivo', 'Contraseña del archivo', 'rm-pw', 'password');
  pwInput.setAttribute('maxlength', '200');
  const pwMsg = h('div', { class: 'msg-error set-msg', attrs: { role: 'alert' } });
  const pwState = h('span', { class: 'hint rm-pw-state', attrs: { role: 'status' } });
  const pwShow = btn('Mostrar', 'rm-pw-show', () => {
    const show = pwInput.type === 'password';
    pwInput.type = show ? 'text' : 'password';
    pwShow.textContent = show ? 'Ocultar' : 'Mostrar';
    pwShow.setAttribute('aria-pressed', show ? 'true' : 'false');
  });
  pwShow.setAttribute('aria-pressed', 'false');
  const pwSave = btn('Guardar contraseña y comprobar', 'rm-pw-save', () => savePw(), 'btn-primary');
  const pwClear = btn('Quitar contraseña', 'rm-pw-clear', () => {
    setRemotePassword('');
    pwInput.value = '';
    pwMsg.textContent = '';
    toast('Contraseña olvidada en este aparato', { kind: 'info', duration: 2200 });
    paintStatus();
  });
  onEnter(pwInput, () => savePw());
  pwInput.addEventListener('input', () => (pwMsg.textContent = ''));
  function savePw(): void {
    const v = pwInput.value;
    if (v === '') {
      pwMsg.textContent = 'Escribe la contraseña del archivo.';
      pwInput.focus();
      return;
    }
    if (!getSettings().remoteUrl) {
      pwMsg.textContent = 'Primero escribe y guarda la dirección del archivo.';
      urlInput.focus();
      return;
    }
    setRemotePassword(v);
    pwInput.value = '';
    paintStatus();
    toast('Contraseña guardada en este aparato. Comprobando…', { kind: 'info', duration: 2500 });
    void checkRemoteNow('manual');
  }

  const checkBtn = btn('Comprobar ahora', 'rm-check', () => runCheck());
  function runCheck(): void {
    if (!getSettings().remoteUrl) {
      urlMsg.textContent = 'Primero escribe y guarda la dirección del archivo.';
      urlInput.focus();
      return;
    }
    toast('Comprobando…', { kind: 'info', duration: 1500 });
    void checkRemoteNow('manual');
  }

  // Interruptor de confirmación.
  const confirmState = h('span', { class: 'switch-state' });
  const confirmSwitch = h(
    'button',
    { class: 'switch', attrs: { type: 'button', role: 'switch', 'aria-checked': 'true', 'aria-labelledby': 'rm-confirm-label', 'data-focus-key': 'rm-confirm' }, on: { click: () => updateSettings({ remoteConfirm: !getSettings().remoteConfirm }) } },
    h('span', { class: 'switch-track', attrs: { 'aria-hidden': 'true' } }, h('span', { class: 'switch-knob' })),
    confirmState,
  );
  // Contador del intervalo.
  const intValue = h('span', { class: 'stepper-value', attrs: { role: 'status', 'aria-live': 'polite' } });
  const mkStep = (sign: string, aria: string, dir: number, key: string): HTMLButtonElement =>
    h('button', {
      class: 'btn stepper-btn',
      text: sign,
      attrs: { type: 'button', 'aria-label': aria + ' (intervalo de comprobación)', 'data-focus-key': 'rm-int:' + key },
      on: {
        click: () => {
          const cur = getSettings().remoteIntervalMin;
          const next = stepValue(cur, dir, 15, 360, 15);
          if (next !== cur) updateSettings({ remoteIntervalMin: next });
        },
      },
    });
  const intMinus = mkStep('−', 'Disminuir', -1, 'minus');
  const intPlus = mkStep('+', 'Aumentar', 1, 'plus');
  const intStepper = h('div', { class: 'stepper', attrs: { role: 'group', 'aria-label': 'Intervalo de comprobación' } }, intMinus, intValue, intPlus);

  function ctlRow(label: string, hint: string, ctl: HTMLElement, id?: string): HTMLElement {
    const lab = h('div', { class: 'set-label', text: label });
    if (id) lab.setAttribute('id', id);
    const text = h('div', { class: 'set-text' }, lab, h('div', { class: 'hint', text: hint }));
    return h('div', { class: 'set-row' }, text, h('div', { class: 'set-ctl' }, ctl));
  }

  const statusBox = h('div', { class: 'rm-status', attrs: { role: 'status', 'aria-live': 'polite', tabindex: 0 } });
  const logBox = h('ol', { class: 'rm-log', attrs: { 'aria-label': 'Últimos sucesos', tabindex: 0 } });

  function minutesLabel(m: number): string {
    if (m < 60) return m + ' min';
    const hh = Math.floor(m / 60);
    const mm = m % 60;
    return hh + ' h' + (mm ? ' ' + mm + ' min' : '');
  }

  function line(label: string, value: string): HTMLElement {
    return h('div', { class: 'rm-line' }, h('span', { class: 'rm-key', text: label + ': ' }), h('span', { text: value }));
  }

  function paintStatus(): void {
    const s: RemoteStatus = getRemoteStatus();
    const set = getSettings();
    if (document.activeElement !== urlInput) urlInput.value = set.remoteUrl;
    confirmSwitch.setAttribute('aria-checked', set.remoteConfirm ? 'true' : 'false');
    confirmSwitch.classList.toggle('is-on', set.remoteConfirm);
    confirmState.textContent = set.remoteConfirm ? 'Activado' : 'Desactivado (automático)';
    intValue.textContent = minutesLabel(set.remoteIntervalMin);
    intMinus.setAttribute('aria-disabled', set.remoteIntervalMin <= 15 ? 'true' : 'false');
    intPlus.setAttribute('aria-disabled', set.remoteIntervalMin >= 360 ? 'true' : 'false');
    intMinus.classList.toggle('is-limit', set.remoteIntervalMin <= 15);
    intPlus.classList.toggle('is-limit', set.remoteIntervalMin >= 360);
    checkBtn.setAttribute('aria-disabled', s.busy ? 'true' : 'false');
    checkBtn.textContent = s.busy ? 'Comprobando…' : 'Comprobar ahora';
    clearUrlBtn.classList.toggle('hidden', !set.remoteUrl);
    const hasPw = hasRemotePassword();
    pwState.textContent = hasPw ? 'Hay una contraseña guardada en este aparato (no se muestra).' : 'Sin contraseña guardada: solo hace falta si el archivo está cifrado.';
    pwInput.setAttribute('placeholder', hasPw ? 'Escribe otra para cambiarla' : 'Contraseña del archivo');
    pwClear.classList.toggle('hidden', !hasPw);

    clear(statusBox);
    if (!set.remoteUrl) {
      statusBox.appendChild(line('Estado', 'Desactivada. Pega la dirección de tu archivo JSON para activarla.'));
    } else {
      statusBox.appendChild(line('Última comprobación', s.lastCheck ? formatDate(s.lastCheck) : 'todavía ninguna'));
      statusBox.appendChild(line('Resultado', (STATUS_LABEL[s.lastKind] || '') + (s.lastMessage ? ': ' + s.lastMessage : '')));
      if (s.lastSummary) statusBox.appendChild(line('Resumen', formatSummary(s.lastSummary)));
      statusBox.appendChild(line('Próximo intento', s.nextCheck ? formatDate(s.nextCheck) : 'al guardar la dirección'));
    }
    statusBox.classList.toggle('is-error', s.lastKind === 'error' || s.lastKind === 'locked');

    clear(logBox);
    if (s.log.length === 0) logBox.appendChild(h('li', { class: 'rm-log-empty', text: 'Aún no hay sucesos.' }));
    for (let i = 0; i < s.log.length; i++) {
      const e: LogEntry = s.log[i];
      logBox.appendChild(h('li', { class: 'rm-log-' + e.kind }, h('span', { class: 'rm-log-time', text: formatDate(e.t) + '  ' }), h('span', { text: e.text })));
    }
  }

  const remotePanel = panel(
    'Configuración remota',
    h('p', { class: 'muted set-lead', text: 'Tinta TV consulta un archivo JSON tuyo (sin servidor propio) y aplica en este aparato las listas que le correspondan: añade, actualiza y borra solo las gestionadas desde el archivo. Tus listas locales no se tocan.' }),
    h('div', {
      class: 'notice notice-warn',
      text: 'Si el archivo lleva usuario y contraseña de Xtream, quien tenga su dirección verá esas contraseñas. Usa un Gist secreto (URL no listada) o un archivo privado, y no compartas la dirección.',
    }),
    field('Dirección https del archivo', urlInput, 'Vale Gist raw, GitHub raw, Dropbox (se convierte a dl=1) o cualquier https. Gist raw y GitHub raw permiten CORS, y Dropbox con dl=1 normalmente también; en la app Android la descarga no tiene CORS. GitHub puede tardar unos minutos en servir un cambio.'),
    urlMsg,
    h('div', { class: 'import-actions' }, saveUrlBtn, clearUrlBtn),
    field('Contraseña del archivo', h('span', { class: 'gp-row' }, pwInput, pwShow), 'Solo si el archivo está cifrado (lo cifra el panel de control). Se guarda en este aparato y no entra en las copias de seguridad.'),
    pwMsg,
    pwState,
    h('div', { class: 'import-actions' }, pwSave, pwClear),
    ctlRow('Pedir confirmación antes de aplicar', 'Activado: ves los cambios y decides. Desactivado: se aplican solos.', confirmSwitch, 'rm-confirm-label'),
    ctlRow('Comprobar cada', 'Entre 15 minutos y 6 horas. También al abrir la app.', intStepper),
    h('div', { class: 'import-actions' }, checkBtn),
    statusBox,
    h('h3', { class: 'label rm-log-title', text: 'Últimos 10 sucesos' }),
    logBox,
  );

  /* ───── Plantilla JSON ───── */
  // Bloque de solo lectura enfocable (un textarea atraparía las flechas del mando).
  const tplArea = h('pre', { class: 'rm-code', attrs: { tabindex: 0, 'aria-label': 'Plantilla del archivo JSON', 'data-focus-key': 'rm-tpl' } });
  function paintTemplate(): void {
    tplArea.textContent = buildRemoteTemplate(device ? device.id : 'XXXX-XXXX');
  }
  const copyTplBtn = btn('Copiar plantilla', 'rm-copy-tpl', () => {
    const t = tplArea.textContent || '';
    copyText(t).then((ok) => {
      if (ok) toast('Plantilla copiada', { kind: 'success' });
      else showLinkDialog(t);
    });
  });
  const tplPanel = panel(
    'Plantilla del archivo JSON',
    h('p', { class: 'muted set-lead', text: 'Copia esta plantilla (ya lleva el identificador de este aparato), cámbiale los datos y guárdala como archivo en tu nube. Cada lista necesita una "ref" estable: si la quitas del archivo, se borra de este aparato. La sección "*" vale para todos los aparatos.' }),
    tplArea,
    h('div', { class: 'import-actions' }, copyTplBtn),
  );

  /* ───── Generador de enlaces dirigidos ───── */
  type Act = 'add' | 'update' | 'remove';
  type Kind = 'url' | 'xtream';
  let act: Act = 'add';
  let kind: Kind = 'url';
  const gTarget = textInput('K7QD-M2XP  (o * para cualquiera)', 'Identificador del aparato destino', 'rm-g-target');
  const gName = textInput('Nombre de la lista (opcional)', 'Nombre de la lista', 'rm-g-name');
  const gUrl = textInput('https://servidor.com/lista.m3u', 'URL de la lista', 'rm-g-url', 'url');
  const gHost = textInput('servidor.com:8080', 'Servidor Xtream', 'rm-g-host');
  const gUser = textInput('usuario', 'Usuario Xtream', 'rm-g-user');
  const gPass = textInput('contraseña', 'Contraseña Xtream', 'rm-g-pass', 'password');
  const gRef = textInput('p. ej. casa-1 (opcional)', 'Referencia de la lista', 'rm-g-ref');
  const gMatchUrl = textInput('https://servidor.com/lista.m3u (opcional)', 'URL actual de la lista', 'rm-g-murl', 'url');
  const gMatchHost = textInput('servidor.com:8080 (opcional)', 'Servidor Xtream actual', 'rm-g-mhost');
  const gMatchUser = textInput('usuario actual (opcional)', 'Usuario Xtream actual', 'rm-g-muser');
  const gMsg = h('div', { class: 'msg-error set-msg', attrs: { role: 'alert' } });

  const kindSeg = seg<Kind>('Tipo de lista', 'rm-kind', [{ value: 'url', label: 'URL de lista' }, { value: 'xtream', label: 'Xtream' }], 'url', (v) => {
    kind = v;
    layout();
  });
  const actSeg = seg<Act>('Acción', 'rm-act', [{ value: 'add', label: 'Añadir' }, { value: 'update', label: 'Modificar' }, { value: 'remove', label: 'Borrar' }], 'add', (v) => {
    act = v;
    layout();
  });

  const fKind = h('div', null, kindSeg.el, h('div', { class: 'import-gap' }));
  const fName = field('Nombre de la lista', gName);
  const fUrl = field('Dirección de la lista (URL)', gUrl);
  const fXt = h('div', null, field('Servidor', gHost, 'Con el puerto si lo hay.'), field('Usuario', gUser), field('Contraseña', gPass));
  const fRef = field('Referencia (opcional)', gRef, 'Un nombre corto estable (letras, números, punto y guion) para localizar luego esta lista en un enlace de modificar o borrar.');
  const fMatch = h(
    'div',
    null,
    h('p', { class: 'hint', text: '¿Qué lista? Indica la referencia de arriba, o la URL actual, o el servidor y usuario actuales (Xtream).' }),
    field('URL actual de la lista', gMatchUrl),
    field('Servidor actual (Xtream)', gMatchHost),
    field('Usuario actual (Xtream)', gMatchUser),
  );
  const fSourceHint = h('p', { class: 'hint hidden', text: 'Para modificar: rellena solo lo que cambia. Si cambias la dirección o las credenciales, escribe todos los datos del origen.' });

  function layout(): void {
    const isAdd = act === 'add';
    const isUpd = act === 'update';
    const isRem = act === 'remove';
    fKind.classList.toggle('hidden', isRem);
    fName.classList.toggle('hidden', isRem);
    fUrl.classList.toggle('hidden', isRem || kind !== 'url');
    fXt.classList.toggle('hidden', isRem || kind !== 'xtream');
    fSourceHint.classList.toggle('hidden', !isUpd);
    fRef.classList.toggle('hidden', false);
    fMatch.classList.toggle('hidden', isAdd);
    gMsg.textContent = '';
    hideGenerated();
  }

  const genBox = h('div', { class: 'rm-gen hidden', attrs: { 'aria-live': 'polite' } });
  const genQr = h('div', { class: 'rm-qr' });
  const genWarn = h('div', { class: 'notice notice-warn hidden', attrs: { role: 'status' } });
  const genLink = h('pre', { class: 'rm-code', attrs: { tabindex: 0, 'aria-label': 'Enlace dirigido', 'data-focus-key': 'rm-g-link' } });
  let genText = '';
  const genCopy = btn('Copiar enlace', 'rm-g-copy', () => {
    const t = genText;
    if (!t) return;
    copyText(t).then((ok) => {
      if (ok) toast('Enlace copiado', { kind: 'success' });
      else showLinkDialog(t);
    });
  });
  const genHide = btn('Ocultar', 'rm-g-hide', () => {
    hideGenerated();
    genBtn.focus();
  });
  genBox.appendChild(genWarn);
  genBox.appendChild(genQr);
  genBox.appendChild(genLink);
  genBox.appendChild(h('div', { class: 'import-actions' }, genHide, genCopy));

  function hideGenerated(): void {
    genText = '';
    genLink.textContent = '';
    clear(genQr);
    genBox.classList.add('hidden');
  }

  function fail(msg: string, input?: HTMLElement): void {
    gMsg.textContent = msg;
    hideGenerated();
    if (input) input.focus();
  }

  function generate(): void {
    gMsg.textContent = '';
    const target = normalizeTarget(gTarget.value);
    if (!target) {
      fail('Escribe el identificador del aparato (por ejemplo K7QD-M2XP) o * para cualquiera.', gTarget);
      return;
    }
    const raw: { [k: string]: unknown } = { v: 2, a: act, d: target };
    const ref = gRef.value.trim();
    if (ref) raw.r = ref;
    const name = gName.value.trim();
    if (act !== 'remove') {
      if (name) raw.n = name;
      const hasUrl = gUrl.value.trim() !== '';
      const hasXt = gHost.value.trim() !== '' || gUser.value.trim() !== '' || gPass.value.trim() !== '';
      const wantsSource = act === 'add' || (kind === 'url' ? hasUrl : hasXt);
      if (wantsSource) {
        if (kind === 'url') {
          let u = gUrl.value.trim();
          if (u !== '' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = 'https://' + u;
          raw.t = 'url';
          raw.u = u;
        } else {
          raw.t = 'xtream';
          raw.h = gHost.value.trim();
          raw.u = gUser.value.trim();
          raw.p = gPass.value.trim();
        }
      }
    }
    if (act !== 'add') {
      const mu = gMatchUrl.value.trim();
      if (mu) raw.ml = /^[a-z][a-z0-9+.-]*:\/\//i.test(mu) ? mu : 'https://' + mu;
      const mh = gMatchHost.value.trim();
      const mus = gMatchUser.value.trim();
      if (mh || mus) {
        raw.mh = mh;
        raw.mu = mus;
      }
    }
    const payload = validateAnyPayload(raw);
    if (!payload || payload.v !== 2 || payload.a === 'device' || payload.a === 'remote') {
      let why = 'Revisa los datos del enlace.';
      if (act === 'add') why = kind === 'url' ? 'Escribe una dirección http:// o https:// válida para la lista.' : 'Revisa el servidor (servidor.com:8080), el usuario y la contraseña.';
      else if (!ref && !gMatchUrl.value.trim() && !(gMatchHost.value.trim() && gMatchUser.value.trim())) why = 'Indica qué lista: su referencia, su URL actual, o su servidor y usuario actuales.';
      else if (act === 'update' && !name && !raw.t) why = 'Escribe qué quieres cambiar: el nombre o los datos de origen (URL o credenciales).';
      else if (ref && !/^[A-Za-z0-9._-]{1,40}$/.test(ref)) why = 'La referencia solo admite letras, números, punto, guion y guion bajo (hasta 40).';
      else if (act === 'update') why = 'Si cambias el origen, escribe todos sus datos (URL, o servidor + usuario + contraseña).';
      fail(why);
      return;
    }
    const info = getPublicAppUrl();
    if (!info.url) {
      fail('Antes de crear el enlace escribe la dirección pública de la app en Ajustes > Dirección pública de la app.');
      return;
    }
    const tl = buildTransferLink(info.url, payload);
    const notes: string[] = [];
    if (!tl.included) {
      fail((tl.warning || WARN_TOO_BIG) + ': no cabe en un enlace. Usa la configuración remota (archivo JSON).');
      return;
    }
    if (payload.t === 'xtream' && payload.p) notes.push('Este enlace y su QR contienen la contraseña legible. Muéstralos solo a quien deba usarlos y pulsa «Ocultar» al terminar.');
    if (payload.d === '*') notes.push('Destino «*»: lo aplicará cualquier aparato que lo abra (siempre pide confirmación).');
    if (info.warning) notes.push(info.warning);
    const matrix = buildQrMatrix(tl.link);
    clear(genQr);
    if (matrix) {
      const canvas = renderQrCanvas(matrix, qrSize(), 'Código QR del enlace dirigido');
      if (canvas) genQr.appendChild(canvas);
    }
    genText = tl.link;
    genLink.textContent = tl.link;
    genWarn.textContent = notes.join(' ');
    genWarn.classList.toggle('hidden', notes.length === 0);
    genBox.classList.remove('hidden');
    genHide.focus();
    if (typeof genBox.scrollIntoView === 'function') {
      try {
        genBox.scrollIntoView({ block: 'nearest' });
      } catch (_e) {
        /* nada */
      }
    }
  }

  const genBtn = btn('Crear enlace y QR', 'rm-g-create', () => generate(), 'btn-primary');
  const genPanel = panel(
    'Enlaces y QR dirigidos a otro aparato',
    h('p', { class: 'muted set-lead', text: 'Crea un enlace o QR para añadir, modificar o borrar una lista en un aparato concreto (el Fire TV de casa, el móvil de un familiar). Al abrirlo, ese aparato muestra qué cambia y pide confirmación; en cualquier otro aparato no se aplica nada.' }),
    field('Aparato destino', gTarget, 'Escribe o pega su identificador (lo ve en esta misma página). "*" sirve para cualquiera, y pide confirmación igual.'),
    h('div', { class: 'label', text: 'Acción' }),
    actSeg.el,
    h('div', { class: 'import-gap' }),
    fKind,
    fName,
    fUrl,
    fXt,
    fSourceHint,
    fRef,
    fMatch,
    gMsg,
    h('div', { class: 'import-actions' }, genBtn),
    genBox,
  );

  /* ───── Gestionar listas desde el móvil (U7, solo APK) ───── */
  const lanOk = lanSupported();
  const lanStart = btn('Gestionar desde el móvil (misma wifi)', 'rm-lan-start', () => {
    startLan();
  }, 'btn-primary');
  const lanStop = btn('Detener', 'rm-lan-stop', () => {
    stopLan();
    lanStart.focus();
  }, 'btn-danger');
  const lanUntrust = btn('Dejar de confiar en los móviles', 'rm-lan-untrust', () => clearLanTrust());
  const lanQr = h('div', { class: 'rm-qr hidden' });
  const lanUrl = h('div', { class: 'rm-code', attrs: { role: 'status', 'aria-label': 'Dirección para el móvil' } });
  const lanPin = h('div', { class: 'rm-id', attrs: { role: 'status', 'aria-label': 'PIN' } });
  const lanTime = h('p', { class: 'hint' });
  const lanTrust = h('p', { class: 'hint hidden' });
  const lanLock = h('div', { class: 'notice notice-warn hidden', attrs: { role: 'alert' } });
  const lanMsg = h('div', { class: 'notice notice-warn hidden', attrs: { role: 'status' } });
  const lanActive = h(
    'div',
    { class: 'hidden' },
    h('p', { class: 'muted set-lead', text: '1. Conecta el móvil a la misma wifi que esta tele. 2. Escanea el QR o escribe la dirección en el navegador del móvil. 3. Escribe el PIN. Cada cambio que pida el móvil te lo preguntaremos aquí.' }),
    lanQr,
    h('div', { class: 'label', text: 'Dirección' }),
    lanUrl,
    h('div', { class: 'label', text: 'PIN' }),
    lanPin,
    lanTime,
    lanLock,
    lanTrust,
    h('div', { class: 'import-actions' }, lanStop, lanUntrust),
    h('p', { class: 'hint', text: 'Sin cifrar: la conexión es http, así que el PIN y las contraseñas que escribas en el móvil viajan sin cifrar por la wifi. Úsalo solo en tu wifi de casa y detenlo al terminar.' }),
  );
  let lanShownUrl = '';
  let lanWas = getLanState().status;

  function paintLan(): void {
    if (destroyed || !lanOk) return;
    const s = getLanState();
    const on = s.status === 'on';
    lanActive.classList.toggle('hidden', !on);
    lanStart.classList.toggle('hidden', s.status !== 'off');
    lanStart.disabled = false;
    lanMsg.textContent = s.message;
    lanMsg.classList.toggle('hidden', s.message === '');
    if (s.status === 'starting') {
      lanMsg.textContent = 'Activando…';
      lanMsg.classList.remove('hidden');
    }
    if (on) {
      if (s.url !== lanShownUrl) {
        lanShownUrl = s.url;
        clear(lanQr);
        const matrix = buildQrMatrix(s.url);
        const canvas = matrix ? renderQrCanvas(matrix, qrSize(), 'Código QR con la dirección de gestión (sin PIN)') : null;
        if (canvas) lanQr.appendChild(canvas);
        lanQr.classList.toggle('hidden', !canvas);
      }
      lanUrl.textContent = s.url;
      lanPin.textContent = formatPin(s.pin);
      lanTime.textContent = 'Se apaga solo en ' + formatRemaining(s.expiresAt - Date.now()) + '.';
      const left = s.lockedUntil - Date.now();
      lanLock.textContent = 'Demasiados intentos fallidos: este es un PIN nuevo y el móvil debe esperar ' + Math.ceil(left / 1000) + ' segundos.';
      lanLock.classList.toggle('hidden', left <= 0);
      lanTrust.textContent = s.trusted.length === 1 ? 'Confías en 1 móvil durante esta sesión: sus cambios se aplican sin preguntar.' : 'Confías en ' + s.trusted.length + ' móviles durante esta sesión: sus cambios se aplican sin preguntar.';
      lanTrust.classList.toggle('hidden', s.trusted.length === 0);
      lanUntrust.classList.toggle('hidden', s.trusted.length === 0);
    } else {
      lanShownUrl = '';
      clear(lanQr);
      lanQr.classList.add('hidden');
    }
    if (on && lanWas !== 'on') lanStop.focus();
    lanWas = s.status;
  }

  const lanPanel = panel(
    'Gestionar listas desde el móvil',
    h('p', { class: 'muted set-lead', text: 'Añade, renombra, actualiza las credenciales o borra listas desde el navegador de tu móvil, sin teclear con el mando. La tele crea una página temporal en tu red local, protegida con un PIN, y pide tu confirmación en cada cambio.' }),
    lanOk
      ? h('div', {}, lanStart, lanMsg, lanActive)
      : h('div', { class: 'notice notice-warn', text: 'Solo está disponible en la app de Android y Fire TV (el APK). En el navegador y en la PWA no es posible: una página web no puede abrir un servidor en tu red local.' }),
  );

  /* ───── Explicación ───── */
  const helpPanel = panel(
    'Cómo funciona',
    h(
      'div',
      { class: 'about-block', attrs: { tabindex: 0 } },
      h('h3', { class: 'about-h', text: 'Sin servidor propio' }),
      h('ul', { class: 'about-list' },
        h('li', { text: 'Enlace o QR dirigido: sirve para un cambio puntual. Lo abre el aparato destino y confirma con un toque.' }),
        h('li', { text: 'Configuración remota: sirve para mantener varias listas al día desde cualquier sitio. Editas tu archivo JSON y el aparato lo aplica al abrir y cada cierto tiempo.' }),
        h('li', { text: 'Los enlaces no incluyen datos privados salvo la contraseña de una lista Xtream cuando tú la escribes; trátalos como contraseñas.' }),
        h('li', { text: 'Si ves «Este enlace es para el aparato…», el identificador no coincide: no se ha cambiado nada.' }),
      ),
    ),
  );

  host.appendChild(h('div', { class: 'settings-page remote-page' }, devPanel, lanPanel, remotePanel, tplPanel, genPanel, helpPanel));

  /* ───── Vida de la página ───── */
  layout();
  paintDevice();
  paintTemplate();
  paintStatus();
  if (pendingPrefill) {
    gTarget.value = pendingPrefill;
    pendingPrefill = '';
  }
  const prefill = (id: string): void => {
    gTarget.value = id;
    pendingPrefill = '';
    toast('Destino rellenado: ' + id, { kind: 'success', duration: 2500 });
    if (typeof gTarget.scrollIntoView === 'function') {
      try {
        gTarget.scrollIntoView({ block: 'nearest' });
      } catch (_e) {
        /* nada */
      }
    }
    gTarget.focus();
  };
  prefillListeners.push(prefill);

  ensureDevice().then((d) => {
    if (destroyed) return;
    device = d;
    paintDevice();
    paintTemplate();
  });
  const offDevice = subscribeDevice((d) => {
    if (destroyed) return;
    device = d;
    paintDevice();
    paintTemplate();
  });
  const offRemote = subscribeRemote(() => {
    if (!destroyed) paintStatus();
  });
  const offSettings = subscribeSettings(() => {
    if (!destroyed) paintStatus();
  });
  const tick = window.setInterval(() => {
    if (!destroyed) paintStatus();
  }, 30000);
  paintLan();
  const offLan = subscribeLan(() => paintLan());
  const lanTick = window.setInterval(() => {
    if (getLanState().status === 'on') paintLan();
  }, 1000);

  return () => {
    destroyed = true;
    offDevice();
    offRemote();
    offSettings();
    window.clearInterval(tick);
    window.clearInterval(lanTick);
    offLan();
    stopLan(true);
    const i = prefillListeners.indexOf(prefill);
    if (i >= 0) prefillListeners.splice(i, 1);
    deviceLink = '';
    genText = '';
  };
}

registerPage({ id: 'remote', title: 'Gestión a distancia', icon: 'link', mount: mountRemotePage });
