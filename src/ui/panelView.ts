/**
 * Panel de control (#panel): gestiona desde el ordenador las listas de todos los aparatos editando el JSON de
 * configuración remota que guarda un Gist secreto de GitHub (lógica pura y API en gistPanel.ts).
 *
 * El token y el id del Gist viven solo en el localStorage de este navegador y el token solo viaja a api.github.com.
 * Todo el DOM se crea con h() (textContent): nada de innerHTML con datos externos ni atributos style (CSP estricta).
 */
import { MAX_DEVICE_NAME, WILDCARD_TARGET, formatDeviceId } from '../device';
import { MAX_REMOTE_LISTS } from '../remoteConfig';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, cryptoAvailable } from '../cryptoBox';
import {
  GIST_FILE,
  MSG_SAVED,
  allRefs,
  blankList,
  buildConfigText,
  checkNewPassword,
  cleanToken,
  deviceSetupLink,
  fetchTransport,
  forgetCredentials,
  generateRef,
  hasConflict,
  isPlausibleToken,
  loadCredentials,
  loadGist,
  openFileText,
  parseConfigText,
  parseGistId,
  rawGistUrl,
  saveCredentials,
  saveGist,
  sealConfigText,
} from '../gistPanel';
import type { Credentials, DraftConfig, DraftDevice, DraftList, GistInfo } from '../gistPanel';
import { buildQrMatrix, copyText, renderQrCanvas, showLinkDialog } from '../qr';
import { brandWordmark } from './brand';
import { clear, h } from './dom';
import { confirmDialog, openDialog } from './dialog';
import { toast } from './toast';

const GH_TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=gist&description=Tinta%20TV%20panel';
const GH_GIST_URL = 'https://gist.github.com/';

/* ───────────────────────── Utilidades de UI ───────────────────────── */

function ext(href: string, text: string): HTMLAnchorElement {
  return h('a', { text, attrs: { href, target: '_blank', rel: 'noopener noreferrer' } });
}

function btn(label: string, onClick: () => void, extra?: string): HTMLButtonElement {
  return h('button', { class: 'btn' + (extra ? ' ' + extra : ''), text: label, attrs: { type: 'button' }, on: { click: onClick } });
}

function input(label: string, placeholder: string, type: string = 'text'): HTMLInputElement {
  return h('input', {
    class: 'input',
    attrs: { type, placeholder, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-label': label },
  });
}

function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
  const f = h('label', { class: 'field' }, h('span', { class: 'label', text: label }), control);
  if (hint) f.appendChild(h('span', { class: 'hint', text: hint }));
  return f;
}

function card(title: string, ...children: Array<HTMLElement | null>): HTMLElement {
  const sec = h('section', { class: 'panel gp-card', attrs: { 'aria-label': title } }, h('h2', { class: 'panel-title', text: title }));
  for (let i = 0; i < children.length; i++) if (children[i]) sec.appendChild(children[i] as HTMLElement);
  return sec;
}

function para(text: string, cls?: string): HTMLElement {
  return h('p', { class: cls || 'gp-p', text });
}

/** Campo de contraseña con botón Mostrar/Ocultar. */
function secretField(label: string, placeholder: string): { el: HTMLElement; input: HTMLInputElement } {
  const inp = input(label, placeholder, 'password');
  const toggle = h('button', { class: 'btn gp-reveal', text: 'Mostrar', attrs: { type: 'button', 'aria-pressed': 'false', 'aria-label': 'Mostrar u ocultar: ' + label } });
  toggle.addEventListener('click', () => {
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    toggle.textContent = show ? 'Ocultar' : 'Mostrar';
    toggle.setAttribute('aria-pressed', show ? 'true' : 'false');
  });
  const el = h('label', { class: 'field' }, h('span', { class: 'label', text: label }), h('span', { class: 'gp-row' }, inp, toggle));
  return { el, input: inp };
}

function linesToGroups(text: string): string[] {
  const out: string[] = [];
  const parts = text.split(/\r?\n/);
  for (let i = 0; i < parts.length; i++) {
    const t = parts[i].trim().slice(0, 100);
    if (t !== '' && out.indexOf(t) < 0) out.push(t);
  }
  return out;
}

/* ───────────────────────── Ayuda (siempre visible) ───────────────────────── */

function helpCard(): HTMLElement {
  const ol1 = h(
    'ol',
    { class: 'gp-steps' },
    h('li', null, 'Abre ', ext(GH_TOKEN_URL, 'github.com/settings/tokens/new'), ' (inicia sesión en GitHub si te lo pide).'),
    h('li', { text: 'En «Note» escribe, por ejemplo, «Tinta TV panel». En «Expiration» elige la caducidad que prefieras.' }),
    h('li', { text: 'Marca solo el permiso «gist» y ningún otro. Es un token clásico («Tokens (classic)»).' }),
    h('li', { text: 'Pulsa «Generate token» y copia el texto que empieza por «ghp_». GitHub solo lo enseña una vez.' }),
  );
  const ol2 = h(
    'ol',
    { class: 'gp-steps' },
    h('li', null, 'Entra en ', ext(GH_GIST_URL, 'gist.github.com'), '.'),
    h('li', { text: 'Pon el nombre de archivo «' + GIST_FILE + '» y este contenido: {"canal":1,"devices":{}}' }),
    h('li', { text: 'Pulsa «Create secret gist» (no «public»). Copia la dirección de la barra del navegador (acaba en un id largo).' }),
  );
  const ol3 = h(
    'ol',
    { class: 'gp-steps' },
    h('li', { text: 'En el panel, elige el aparato y mira «Conectar este aparato».' }),
    h('li', { text: 'Abre el enlace en el aparato (o escanea el QR con él): te pedirá confirmación y dejará puesta la dirección del archivo.' }),
    h('li', { text: 'En una tele sin teclado: Ajustes, Gestión a distancia, «Configuración remota» y escribe a mano la dirección grande que muestra el panel.' }),
    h('li', { text: 'El código de cada aparato está en su pantalla de Gestión a distancia («Este aparato»).' }),
  );
  return card(
    'Ayuda',
    h('h3', { class: 'gp-h3', text: '1. Crear el token de GitHub' }),
    ol1,
    h('h3', { class: 'gp-h3', text: '2. Crear el Gist secreto (solo la primera vez)' }),
    ol2,
    h('h3', { class: 'gp-h3', text: '3. Conectar un aparato' }),
    ol3,
  );
}

function warningNotice(): HTMLElement {
  return h(
    'div',
    { class: 'notice notice-warn gp-notice', attrs: { role: 'note' } },
    h('strong', { text: 'Ojo con el enlace. ' }),
    'Un Gist «secreto» no está listado, pero cualquiera que tenga su dirección puede descargarlo. Por eso el archivo se guarda CIFRADO con la contraseña que eliges aquí (AES-256): sin ella, el contenido y las claves de tus listas Xtream no se pueden leer. Aun así, no compartas el enlace. Si olvidas la contraseña no hay forma de recuperarla: tendrás que crear otra y escribirla de nuevo en cada aparato. El token da acceso a tus Gists: se guarda solo en este navegador y puedes borrarlo con «Olvidar este ordenador».',
  );
}

/* ───────────────────────── Panel ───────────────────────── */

export function mountPanel(host: HTMLElement): void {
  clear(host);
  const body = h('div', { class: 'page-body gp-body' });
  const header = h(
    'header',
    { class: 'page-header gp-header' },
    brandWordmark(24),
    h('h1', { class: 'page-title gp-title', text: 'Panel de control' }),
    h('a', { class: 'btn gp-back', text: 'Ir a la app', attrs: { href: location.pathname + location.search.replace(/^\?panel&?|[?&]panel(?=&|$)/g, '') } }),
  );
  host.appendChild(h('div', { class: 'app-frame' }, h('div', { class: 'screen gp-screen' }, header, body)));

  let creds: Credentials | null = null;
  let info: GistInfo | null = null;
  let draft: DraftConfig | null = null;
  let loadedText: string | null = null;
  let snapshot = '';
  let selected = '';
  let busy = false;
  let autoRef: DraftList[] = [];
  /** Contraseña del archivo (solo en memoria; en el navegador solo si «Recordar»). */
  let password = '';
  let rememberPw = false;
  /** La contraseña ha cambiado (o el archivo estaba en claro): hay que guardar para cifrar con ella. */
  let pwChanged = false;
  let includePw = false;

  /* Elementos de la vista conectada que hay que repintar. */
  let saveBtn: HTMLButtonElement | null = null;
  let dirtyEl: HTMLElement | null = null;
  let statusEl: HTMLElement | null = null;
  let sideEl: HTMLElement | null = null;
  let editHost: HTMLElement | null = null;
  let connectHost: HTMLElement | null = null;

  const serialize = (): string => (draft ? JSON.stringify(draft) : '');
  const isDirty = (): boolean => draft !== null && (pwChanged || serialize() !== snapshot);

  window.addEventListener('beforeunload', (ev: BeforeUnloadEvent) => {
    if (!isDirty()) return undefined;
    ev.preventDefault();
    ev.returnValue = '';
    return '';
  });

  function setStatus(kind: 'ok' | 'error' | 'info', lines: string[]): void {
    if (!statusEl) return;
    clear(statusEl);
    statusEl.className = 'gp-status' + (kind === 'error' ? ' msg-error' : kind === 'ok' ? ' msg-ok' : '');
    if (lines.length === 1) statusEl.appendChild(h('span', { text: lines[0] }));
    else if (lines.length > 1) {
      const ul = h('ul', { class: 'gp-errors' });
      for (let i = 0; i < lines.length; i++) ul.appendChild(h('li', { text: lines[i] }));
      statusEl.appendChild(ul);
    }
  }

  function touch(): void {
    if (dirtyEl) dirtyEl.textContent = isDirty() ? 'Hay cambios sin guardar.' : 'Sin cambios pendientes.';
    if (saveBtn) saveBtn.disabled = busy || !isDirty();
  }

  function setBusy(b: boolean): void {
    busy = b;
    touch();
    host.classList.toggle('gp-busy', b);
  }

  /* ───── Conexión ───── */

  function renderConnect(message?: string, retry?: Credentials, prefill?: Credentials): void {
    creds = null;
    info = null;
    draft = null;
    saveBtn = dirtyEl = statusEl = sideEl = editHost = connectHost = null;
    clear(body);
    const tokenField = secretField('Token de GitHub (permiso «gist»)', 'ghp_…');
    const gistInput = input('Id o enlace del Gist', 'Ejemplo: https://gist.github.com/tu-usuario/0123456789abcdef0123456789abcdef');
    const pwField = secretField('Contraseña del archivo', 'Mínimo ' + MIN_PASSWORD_LENGTH + ' caracteres');
    const pwConfirm = secretField('Repite la contraseña (solo si todavía no hay una)', 'Repite la contraseña');
    pwField.input.maxLength = MAX_PASSWORD_LENGTH;
    pwConfirm.input.maxLength = MAX_PASSWORD_LENGTH;
    const rememberBox = h('input', { attrs: { type: 'checkbox', id: 'gp-remember-pw' } });
    rememberBox.checked = rememberPw;
    const rememberRow = h('label', { class: 'gp-check', attrs: { for: 'gp-remember-pw' } }, rememberBox, h('span', { text: 'Recordar la contraseña en este ordenador' }));
    if (prefill) {
      tokenField.input.value = prefill.token;
      gistInput.value = prefill.gistId;
      if (prefill.password) pwField.input.value = prefill.password;
    }
    const msg = h('div', { class: 'msg-error gp-msg', attrs: { role: 'alert' } });
    if (message) msg.textContent = message;
    const go = btn('Conectar', () => doConnect(), 'btn-primary');
    const onEnter = (ev: KeyboardEvent): void => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        doConnect();
      }
    };
    tokenField.input.addEventListener('keydown', onEnter);
    gistInput.addEventListener('keydown', onEnter);
    pwField.input.addEventListener('keydown', onEnter);
    pwConfirm.input.addEventListener('keydown', onEnter);

    function doConnect(): void {
      if (busy) return;
      const token = cleanToken(tokenField.input.value);
      const ref = parseGistId(gistInput.value);
      if (!isPlausibleToken(token)) {
        msg.textContent = 'Pega el token de GitHub completo (empieza por «ghp_» o «github_pat_»). Mira la ayuda para crearlo.';
        tokenField.input.focus();
        return;
      }
      if (!ref) {
        msg.textContent = 'No reconozco ese Gist. Pega su id o su enlace (https://gist.github.com/usuario/id).';
        gistInput.focus();
        return;
      }
      const pw = pwField.input.value;
      if (pw === '') {
        msg.textContent = 'Escribe la contraseña del archivo (si es la primera vez, elige una y repítela).';
        pwField.input.focus();
        return;
      }
      msg.textContent = '';
      rememberPw = rememberBox.checked;
      connect({ token, gistId: ref.id, password: pw }, true, (e) => (msg.textContent = e), pwConfirm.input.value);
    }

    const actions = h('div', { class: 'import-actions' }, go);
    if (retry) {
      actions.appendChild(
        btn('Reintentar con los datos guardados', () => {
          msg.textContent = '';
          connect(retry, false, (e) => (msg.textContent = e));
        }),
      );
      actions.appendChild(
        btn('Olvidar este ordenador', () => {
          forgetCredentials();
          renderConnect();
        }),
      );
    }
    body.appendChild(
      h(
        'div',
        { class: 'gp-wrap' },
        card(
          'Conecta tu Gist',
          para('Este panel edita, desde el ordenador, las listas de todos tus aparatos. Guarda los cambios en un Gist secreto de tu cuenta de GitHub y los aparatos lo siguen con la «configuración remota». No hay servidor propio.'),
          tokenField.el,
          para('Se guarda solo en este navegador y solo se envía a api.github.com.', 'hint gp-hint-gap'),
          field('Gist', gistInput, 'Vale el id o el enlace del Gist.'),
          pwField.el,
          pwConfirm.el,
          para('El archivo del Gist se guarda cifrado con esta contraseña: sin ella nadie puede leerlo. Si el archivo ya está cifrado, basta con la contraseña; si aún está en claro, escríbela dos veces para crearla y se cifrará al guardar. No se puede recuperar si se olvida.', 'hint gp-hint-gap'),
          rememberRow,
          msg,
          actions,
        ),
        warningNotice(),
        helpCard(),
      ),
    );
    if (!message) tokenField.input.focus();
    else if (prefill) pwField.input.focus();
  }

  function connect(c: Credentials, remember: boolean, onError: (e: string) => void, confirm?: string): void {
    if (busy) return;
    setBusy(true);
    clear(body);
    body.appendChild(h('div', { class: 'gp-wrap' }, h('div', { class: 'splash', attrs: { role: 'status' }, text: 'Conectando con GitHub…' })));
    loadGist(fetchTransport, c.token, c.gistId).then((res) => {
      setBusy(false);
      if (!res.ok) {
        renderConnect(res.error, res.kind === 'network' || res.kind === 'rate' ? c : undefined, c);
        onError(res.error);
        return;
      }
      const fileText = res.value.fileText;
      if (!cryptoAvailable()) {
        renderConnect('Este navegador no permite cifrar aquí: abre el panel desde una página https o desde un navegador actual.', undefined, c);
        return;
      }
      openFileText(fileText, c.password || null).then((opened) => {
        if (!opened.ok) {
          renderConnect(opened.error, undefined, c);
          return;
        }
        // Archivo en claro (o nuevo): hay que crear la contraseña (dos veces) y se cifrará al guardar.
        if (!opened.encrypted) {
          const pwOk = checkNewPassword(c.password || '', confirm === undefined ? '' : confirm);
          if (!pwOk.ok) {
            renderConnect((fileText && fileText.trim() !== '' ? 'El archivo aún no está cifrado. ' : 'El archivo está vacío: crea su contraseña. ') + (confirm === undefined ? 'Escribe la contraseña dos veces para crearla.' : pwOk.error), undefined, c);
            return;
          }
        }
        const parsed = parseConfigText(opened.plain);
        if (!parsed.ok) {
          renderConnect(parsed.error, undefined, c);
          return;
        }
        creds = c;
        password = c.password || '';
        pwChanged = !opened.encrypted;
        info = res.value;
        draft = parsed.draft;
        loadedText = fileText;
        snapshot = serialize();
        autoRef = [];
        selected = draft.devices.length ? draft.devices[0].id : '';
        if (remember) {
          const toStore: Credentials = { token: c.token, gistId: c.gistId };
          if (rememberPw) toStore.password = password;
          if (!saveCredentials(toStore)) toast('Este navegador no permite guardar el token: tendrás que pegarlo cada vez.', { kind: 'warn', duration: 6000 });
        }
        renderMain();
        if (pwChanged) setStatus('info', ['El archivo del Gist estaba en claro. Pulsa «Guardar cambios» para cifrarlo con tu contraseña.']);
      });
    });
  }

  /* ───── Vista conectada ───── */

  function rawUrl(): string {
    return info ? rawGistUrl(info.owner, info.id) : '';
  }

  function renderMain(): void {
    if (!draft || !info) return;
    clear(body);
    saveBtn = btn('Guardar cambios', () => doSave(), 'btn-primary') as HTMLButtonElement;
    dirtyEl = h('span', { class: 'gp-dirty', attrs: { role: 'status' } });
    statusEl = h('div', { class: 'gp-status', attrs: { role: 'status', 'aria-live': 'polite' } });
    const reload = btn('Recargar de GitHub', () => doReload());
    const forget = btn('Olvidar este ordenador', () => doForget());
    const bar = h(
      'div',
      { class: 'gp-bar' },
      h('div', { class: 'gp-conn' }, h('span', { class: 'gp-conn-dot', attrs: { 'aria-hidden': 'true' } }), 'Conectado: Gist ' + info.id.slice(0, 8) + '… de ' + info.owner),
      h('div', { class: 'gp-bar-actions' }, reload, forget),
    );
    const saveRow = h('div', { class: 'gp-saverow' }, saveBtn, dirtyEl);
    const raw = rawUrl();
    const rawBox = card(
      'Dirección que siguen los aparatos',
      h('div', { class: 'gp-raw', text: raw, attrs: { 'aria-label': 'Dirección raw del Gist' } }),
      h('div', { class: 'import-actions' }, btn('Copiar dirección', () => copy(raw, 'Dirección copiada'))),
      para('Es la misma para todos los aparatos: cada uno aplica su sección y la de «Todos los aparatos». No la compartas.', 'hint'),
    );
    sideEl = h('div', { class: 'gp-side' });
    editHost = h('div', { class: 'gp-edit' });
    body.appendChild(h('div', { class: 'gp-wrap' }, bar, rawBox, warningNotice(), passwordCard(), saveRow, statusEl, h('div', { class: 'gp-cols' }, sideEl, editHost), helpCard()));
    renderSide();
    renderEditor();
    touch();
  }

  /** Cambiar la contraseña del archivo y decidir si este ordenador la recuerda. */
  function passwordCard(): HTMLElement {
    const np = secretField('Contraseña nueva', 'Mínimo ' + MIN_PASSWORD_LENGTH + ' caracteres');
    const nc = secretField('Repite la contraseña nueva', 'Repite la contraseña');
    np.input.maxLength = MAX_PASSWORD_LENGTH;
    nc.input.maxLength = MAX_PASSWORD_LENGTH;
    const msg = h('div', { class: 'msg-error gp-msg', attrs: { role: 'alert' } });
    const change = btn('Cambiar contraseña', () => {
      const ok = checkNewPassword(np.input.value, nc.input.value);
      if (!ok.ok) {
        msg.textContent = ok.error;
        np.input.focus();
        return;
      }
      password = np.input.value;
      pwChanged = true;
      np.input.value = '';
      nc.input.value = '';
      msg.textContent = '';
      touch();
      setStatus('info', ['Contraseña nueva lista. Pulsa «Guardar cambios» para cifrar el archivo con ella. Después tendrás que escribirla de nuevo en cada aparato.']);
    });
    const remember = h('input', { attrs: { type: 'checkbox', id: 'gp-remember-pw2' } });
    remember.checked = rememberPw;
    remember.addEventListener('change', () => {
      rememberPw = remember.checked;
      if (creds) {
        const toStore: Credentials = { token: creds.token, gistId: creds.gistId };
        if (rememberPw && !pwChanged) toStore.password = password;
        saveCredentials(toStore);
      }
      toast(rememberPw ? 'Este ordenador recordará la contraseña' : 'Este ordenador ya no recuerda la contraseña', { kind: 'info', duration: 2500 });
    });
    return card(
      'Contraseña del archivo',
      para('El archivo se guarda cifrado (AES-256). Los aparatos necesitan la misma contraseña para leerlo: escríbela en su pantalla de Gestión a distancia, o incluye la contraseña en el enlace de conexión.', 'hint'),
      h('label', { class: 'gp-check', attrs: { for: 'gp-remember-pw2' } }, remember, h('span', { text: 'Recordar la contraseña en este ordenador' })),
      np.el,
      nc.el,
      msg,
      h('div', { class: 'import-actions' }, change),
    );
  }

  function findDevice(id: string): DraftDevice | null {
    if (!draft) return null;
    for (let i = 0; i < draft.devices.length; i++) if (draft.devices[i].id === id) return draft.devices[i];
    return null;
  }

  function select(id: string): void {
    selected = id;
    renderSide();
    renderEditor();
  }

  function renderSide(): void {
    if (!draft || !sideEl) return;
    clear(sideEl);
    sideEl.appendChild(h('h2', { class: 'gp-side-title', text: 'Aparatos' }));
    const list = h('div', { class: 'gp-devs', attrs: { role: 'list' } });
    // «Todos los aparatos» primero.
    const sorted = draft.devices.filter((d) => d.id === WILDCARD_TARGET).concat(draft.devices.filter((d) => d.id !== WILDCARD_TARGET));
    for (let i = 0; i < sorted.length; i++) {
      const d = sorted[i];
      const on = d.id === selected;
      list.appendChild(
        h(
          'button',
          {
            class: 'gp-dev' + (on ? ' is-active' : ''),
            attrs: { type: 'button', role: 'listitem', 'aria-pressed': on ? 'true' : 'false' },
            on: { click: () => select(d.id) },
          },
          h('span', { class: 'gp-dev-name', text: d.id === WILDCARD_TARGET ? 'Todos los aparatos' : d.label || 'Sin nombre' }),
          h('span', { class: 'gp-dev-meta', text: (d.id === WILDCARD_TARGET ? '*' : d.id) + ' · ' + d.lists.length + (d.lists.length === 1 ? ' lista' : ' listas') }),
        ),
      );
    }
    if (sorted.length === 0) list.appendChild(h('p', { class: 'hint', text: 'Todavía no hay ningún aparato. Añade el primero con su código.' }));
    sideEl.appendChild(list);

    const code = input('Código del aparato', 'K7QD-M2XP');
    code.maxLength = 12;
    const label = input('Nombre del aparato', 'Tele del salón');
    label.maxLength = MAX_DEVICE_NAME;
    const msg = h('div', { class: 'msg-error gp-msg', attrs: { role: 'alert' } });
    const add = (): void => {
      if (!draft) return;
      const fmt = formatDeviceId(code.value.trim());
      if (!fmt) {
        msg.textContent = 'El código no es válido: son 8 letras y números, como K7QD-M2XP (lo ves en Gestión a distancia del aparato).';
        code.focus();
        return;
      }
      if (findDevice(fmt)) {
        msg.textContent = 'Ese aparato ya está en la lista.';
        select(fmt);
        return;
      }
      draft.devices.push({ id: fmt, label: label.value.trim().slice(0, MAX_DEVICE_NAME), lists: [], extra: Object.create(null) as { [k: string]: unknown } });
      select(fmt);
      touch();
      setStatus('info', []);
    };
    code.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        add();
      }
    });
    code.addEventListener('input', () => (msg.textContent = ''));
    const addBox = h(
      'div',
      { class: 'gp-add' },
      h('h3', { class: 'gp-h3', text: 'Añadir aparato' }),
      field('Código', code),
      field('Nombre (opcional)', label),
      msg,
      h('div', { class: 'import-actions' }, btn('Añadir aparato', add)),
    );
    if (!findDevice(WILDCARD_TARGET)) {
      addBox.appendChild(
        h(
          'div',
          { class: 'import-actions' },
          btn('Añadir «Todos los aparatos»', () => {
            if (!draft) return;
            draft.devices.unshift({ id: WILDCARD_TARGET, label: '', lists: [], extra: Object.create(null) as { [k: string]: unknown } });
            select(WILDCARD_TARGET);
            touch();
          }),
        ),
      );
      addBox.appendChild(para('«Todos los aparatos» da las mismas listas a cualquier aparato que siga este archivo.', 'hint'));
    }
    sideEl.appendChild(addBox);
  }

  function renderEditor(): void {
    if (!draft || !editHost) return;
    clear(editHost);
    connectHost = null;
    const dev = findDevice(selected);
    if (!dev) {
      editHost.appendChild(card('Listas', para('Elige un aparato de la izquierda o añade uno nuevo para editar sus listas.')));
      return;
    }
    const isAll = dev.id === WILDCARD_TARGET;
    const head = h('section', { class: 'panel gp-card', attrs: { 'aria-label': 'Aparato' } });
    head.appendChild(h('h2', { class: 'panel-title', text: isAll ? 'Todos los aparatos' : 'Aparato ' + dev.id }));
    if (isAll) {
      head.appendChild(para('Estas listas se aplican a cualquier aparato que siga el archivo. Si un aparato tiene una lista con la misma referencia, gana la del aparato.', 'hint'));
    } else {
      const name = input('Nombre del aparato', 'Tele del salón');
      name.maxLength = MAX_DEVICE_NAME;
      name.value = dev.label;
      name.addEventListener('input', () => {
        dev.label = name.value;
        touch();
        renderSide();
        renderConnect2(dev);
      });
      head.appendChild(field('Nombre (solo para ti)', name, 'Se guarda en el archivo como «label»; los aparatos lo ignoran.'));
    }
    const rm = btn(isAll ? 'Quitar «Todos los aparatos»' : 'Quitar este aparato', () => {
      confirmDialog({
        title: isAll ? 'Quitar «Todos los aparatos»' : 'Quitar el aparato ' + dev.id,
        message: 'Se quitará su sección del archivo al guardar. Ese aparato dejará de recibir listas desde aquí, pero no se borra nada de su almacenamiento hasta que se guarde.' + (isAll ? '' : ' Para borrar sus listas desde aquí, deja el aparato sin listas en vez de quitarlo.'),
        confirmLabel: 'Quitar',
        danger: true,
      }).then((ok) => {
        if (!ok || !draft) return;
        draft.devices = draft.devices.filter((d) => d !== dev);
        selected = draft.devices.length ? draft.devices[0].id : '';
        renderSide();
        renderEditor();
        touch();
      });
    }, 'btn-danger');
    head.appendChild(h('div', { class: 'import-actions' }, rm));
    editHost.appendChild(head);

    const listsCard = h('section', { class: 'panel gp-card', attrs: { 'aria-label': 'Listas' } }, h('h2', { class: 'panel-title', text: 'Listas (' + dev.lists.length + ' de ' + MAX_REMOTE_LISTS + ')' }));
    if (dev.lists.length === 0) {
      listsCard.appendChild(
        para(isAll ? 'Sin listas.' : 'Sin listas: al guardar, este aparato borrará las listas que se le gestionan desde aquí (las que añadió él a mano no se tocan).', 'hint'),
      );
    }
    for (let i = 0; i < dev.lists.length; i++) listsCard.appendChild(listEditor(dev, dev.lists[i]));
    const full = dev.lists.length >= MAX_REMOTE_LISTS;
    const addM3u = btn('Añadir lista M3U', () => addList(dev, 'url'));
    const addX = btn('Añadir lista Xtream', () => addList(dev, 'xtream'));
    addM3u.disabled = full;
    addX.disabled = full;
    listsCard.appendChild(h('div', { class: 'import-actions' }, addM3u, addX));
    editHost.appendChild(listsCard);

    connectHost = h('div', null);
    editHost.appendChild(connectHost);
    renderConnect2(dev);
  }

  function addList(dev: DraftDevice, type: 'url' | 'xtream'): void {
    if (!draft) return;
    const l = blankList(type, generateRef('lista', allRefs(draft)));
    autoRef.push(l);
    dev.lists.push(l);
    touch();
    renderEditor();
    const nodes = editHost ? editHost.querySelectorAll('.gp-list') : null;
    if (nodes && nodes.length) {
      const first = (nodes[nodes.length - 1] as HTMLElement).querySelector('input') as HTMLInputElement | null;
      if (first) first.focus();
    }
  }

  function listEditor(dev: DraftDevice, l: DraftList): HTMLElement {
    const box = h('div', { class: 'gp-list' });
    const title = h('h3', { class: 'gp-list-title', text: l.name || 'Lista nueva' });
    const kind = h('span', { class: 'badge gp-kind', text: l.type === 'xtream' ? 'Xtream' : 'M3U' });
    const del = btn('Quitar lista', () => {
      dev.lists = dev.lists.filter((x) => x !== l);
      autoRef = autoRef.filter((x) => x !== l);
      renderSide();
      renderEditor();
      touch();
    });
    box.appendChild(h('div', { class: 'gp-list-head' }, title, kind, del));

    const name = input('Nombre visible', 'Mi lista');
    name.maxLength = 60;
    name.value = l.name;
    const ref = input('Referencia', 'mi-lista');
    ref.maxLength = 40;
    ref.value = l.ref;
    name.addEventListener('input', () => {
      l.name = name.value;
      title.textContent = l.name || 'Lista nueva';
      if (autoRef.indexOf(l) >= 0 && draft) {
        const taken = allRefs(draft).filter((r) => r !== l.ref);
        l.ref = generateRef(l.name, taken);
        ref.value = l.ref;
      }
      touch();
    });
    box.appendChild(field('Nombre visible', name));

    if (l.type === 'url') {
      const url = input('Dirección de la lista M3U', 'https://servidor.com/lista.m3u', 'url');
      url.value = l.url;
      url.addEventListener('input', () => {
        l.url = url.value;
        touch();
      });
      box.appendChild(field('Dirección (URL)', url, 'Empieza por http:// o https://.'));
    } else {
      const host = input('Servidor Xtream', 'http://servidor.com:8080');
      host.value = l.host;
      host.addEventListener('input', () => {
        l.host = host.value;
        touch();
      });
      const user = input('Usuario', 'usuario');
      user.value = l.username;
      user.addEventListener('input', () => {
        l.username = user.value;
        touch();
      });
      const pass = secretField('Contraseña', 'contraseña');
      pass.input.value = l.password;
      pass.input.addEventListener('input', () => {
        l.password = pass.input.value;
        touch();
      });
      box.appendChild(field('Servidor', host, 'Con http:// o https:// y puerto si lo tiene. Ejemplo: http://servidor.com:8080'));
      box.appendChild(field('Usuario', user));
      box.appendChild(pass.el);
    }

    ref.addEventListener('input', () => {
      l.ref = ref.value.trim();
      autoRef = autoRef.filter((x) => x !== l);
      touch();
    });
    const groups = h('textarea', { class: 'textarea gp-groups', attrs: { 'aria-label': 'Grupos ocultos, uno por línea', rows: 3, spellcheck: 'false' } });
    groups.value = l.groupsHidden.join('\n');
    groups.addEventListener('input', () => {
      l.groupsHidden = linesToGroups(groups.value);
      touch();
    });
    box.appendChild(
      h(
        'details',
        { class: 'gp-adv' },
        h('summary', { text: 'Opciones avanzadas' }),
        field('Grupos ocultos (uno por línea)', groups, 'Esos grupos no aparecerán en el aparato.'),
        field('Referencia estable', ref, 'Identifica la lista entre guardados. No la cambies si la lista ya está en un aparato: se crearía otra y se borraría la antigua.'),
      ),
    );
    return box;
  }

  /** «Conectar este aparato»: QR y enlace que dejan puesta la dirección del Gist en su configuración remota. */
  function renderConnect2(dev: DraftDevice): void {
    if (!connectHost || !info) return;
    clear(connectHost);
    const raw = rawUrl();
    const appUrl = location.origin + location.pathname;
    const link = deviceSetupLink(appUrl, raw, dev.id === WILDCARD_TARGET ? '' : dev.label, includePw && password ? password : undefined);
    const sec = h('section', { class: 'panel gp-card', attrs: { 'aria-label': 'Conectar este aparato' } }, h('h2', { class: 'panel-title', text: 'Conectar este aparato' }));
    sec.appendChild(para('Abre este enlace en el aparato (o escanea el QR con él) y, tras confirmarlo, el aparato seguirá el archivo.'));
    const incl = h('input', { attrs: { type: 'checkbox', id: 'gp-include-pw' } });
    incl.checked = includePw;
    incl.addEventListener('change', () => {
      includePw = incl.checked;
      renderConnect2(dev);
    });
    sec.appendChild(h('label', { class: 'gp-check', attrs: { for: 'gp-include-pw' } }, incl, h('span', { text: 'Incluir la contraseña del archivo en el enlace y el QR' })));
    sec.appendChild(
      para(
        includePw
          ? 'Atención: quien vea este enlace o este QR podrá leer el archivo. Úsalo solo para configurar el aparato y no lo compartas ni lo guardes.'
          : 'Sin marcar, tendrás que escribir la contraseña en el aparato (Gestión a distancia, «Contraseña del archivo»).',
        includePw ? 'msg-error' : 'hint',
      ),
    );
    if (link) {
      const qrBox = h('div', { class: 'rm-qr gp-qr' });
      const m = buildQrMatrix(link);
      const canvas = m ? renderQrCanvas(m, 240, 'Código QR para conectar el aparato') : null;
      if (canvas) qrBox.appendChild(canvas);
      else qrBox.classList.add('hidden');
      sec.appendChild(qrBox);
      sec.appendChild(
        h('div', { class: 'import-actions' }, btn('Copiar enlace', () => copy(link, 'Enlace copiado', link))),
      );
    } else {
      sec.appendChild(para('No se ha podido preparar el enlace. Usa la dirección de abajo.', 'msg-error'));
    }
    sec.appendChild(h('h3', { class: 'gp-h3', text: 'O escribe esta dirección en el aparato' }));
    sec.appendChild(para('Ajustes, Gestión a distancia, «Configuración remota».', 'hint'));
    sec.appendChild(h('div', { class: 'gp-raw gp-raw-big', text: raw }));
    sec.appendChild(para('Un aparato nuevo aparece aquí cuando añades su código; lo ves en su pantalla de Gestión a distancia («Este aparato»).', 'hint'));
    connectHost.appendChild(sec);
  }

  function copy(text: string, okMsg: string, fallbackLink?: string): void {
    copyText(text).then((ok) => {
      if (ok) toast(okMsg, { kind: 'success', duration: 2500 });
      else if (fallbackLink) showLinkDialog(fallbackLink);
      else showLinkDialog(text);
    });
  }

  /* ───── Acciones ───── */

  function doForget(): void {
    confirmDialog({
      title: 'Olvidar este ordenador',
      message: 'Se borrarán de este navegador el token, el id del Gist y la contraseña del archivo (si la recordaba). Los aparatos y el Gist no cambian. Para volver a editar tendrás que pegar el token otra vez.' + (isDirty() ? ' Hay cambios sin guardar: se perderán.' : ''),
      confirmLabel: 'Olvidar',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      forgetCredentials();
      password = '';
      rememberPw = false;
      renderConnect();
      toast('Este ordenador ya no recuerda el token', { kind: 'info', duration: 3500 });
    });
  }

  function doReload(): void {
    if (!creds || busy) return;
    const c = creds;
    const go = (): void => connect(c, false, (e) => toast(e, { kind: 'error', duration: 7000 }));
    if (!isDirty()) {
      go();
      return;
    }
    confirmDialog({ title: 'Recargar de GitHub', message: 'Hay cambios sin guardar. Si recargas, se pierden.', confirmLabel: 'Recargar', danger: true }).then((ok) => {
      if (ok) go();
    });
  }

  function doSave(): void {
    if (!draft || !creds || busy) return;
    const c = creds;
    const built = buildConfigText(draft);
    if (!built.ok) {
      setStatus('error', ['No se puede guardar todavía:'].concat(built.errors));
      return;
    }
    setStatus('info', ['Comprobando que nadie más ha cambiado el archivo…']);
    setBusy(true);
    loadGist(fetchTransport, c.token, c.gistId).then((fresh) => {
      if (!fresh.ok) {
        setBusy(false);
        setStatus('error', [fresh.error]);
        return;
      }
      if (hasConflict(loadedText, fresh.value.fileText)) {
        setBusy(false);
        setStatus('error', ['El archivo ha cambiado en GitHub desde que lo cargaste. No se ha guardado nada.']);
        openDialog({
          title: 'El archivo ha cambiado',
          body: h(
            'div',
            null,
            para('Alguien (o tú desde otro ordenador) ha modificado «' + GIST_FILE + '» en GitHub después de que lo cargaras aquí. Si guardas ahora, pisarías esos cambios.', 'dialog-text'),
            para('Recarga el archivo de GitHub para ver lo último y vuelve a hacer tus cambios. Se perderán los que tienes sin guardar.', 'hint'),
          ),
          className: 'dialog-wide',
          buttons: [
            { label: 'Seguir editando', value: 'keep', autofocus: true },
            { label: 'Recargar y descartar mis cambios', value: 'reload', kind: 'danger' },
          ],
          onClose: (r) => {
            if (r === 'reload') connect(c, false, (e) => toast(e, { kind: 'error', duration: 7000 }));
          },
        });
        return;
      }
      setStatus('info', ['Cifrando y guardando…']);
      sealConfigText(built.text, password).then(
        (sealed) =>
          saveGist(fetchTransport, c.token, c.gistId, sealed).then((res) => {
            setBusy(false);
            if (!res.ok) {
              setStatus('error', [res.error]);
              return;
            }
            loadedText = sealed;
            snapshot = serialize();
            autoRef = [];
            creds = { token: c.token, gistId: c.gistId, password };
            if (pwChanged) {
              pwChanged = false;
              if (rememberPw) saveCredentials({ token: c.token, gistId: c.gistId, password });
            }
            touch();
            setStatus('ok', [MSG_SAVED]);
            toast('Guardado', { kind: 'success', duration: 2500 });
            // Los nombres de ref ya no se regeneran.
            renderEditor();
          }),
        (e: unknown) => {
          setBusy(false);
          setStatus('error', ['No se ha podido cifrar el archivo: ' + (e && typeof (e as Error).message === 'string' ? (e as Error).message : 'error')]);
        },
      );
    });
  }

  /* ───── Arranque ───── */

  const stored = loadCredentials();
  if (stored) {
    rememberPw = !!stored.password;
    connect(stored, false, () => undefined);
  }
  else renderConnect();
}
