/**
 * Copia de seguridad (T10): exportar/importar .json (listas + canales + favoritos + recientes + ajustes) y exportar la
 * lista activa como .m3u limpio. La lógica de validación y de nombres está en library.ts (pura y con tests).
 *
 * Cómo se entrega el fichero (`saveTextFile`), por este orden según el entorno:
 *  1. App Android (APK Capacitor): el WebView NO descarga `<a download>`. Se usa la hoja de compartir del sistema con un
 *     File (Web Share API) si existe; si no, un diálogo con el contenido y "Copiar todo" (al portapapeles).
 *  2. iPhone con la PWA instalada (modo standalone): `<a download>` con blob es poco fiable ahí; se prefiere la hoja de
 *     compartir ("Guardar en Archivos") y, si falla, `<a download>`.
 *  3. Resto (Safari, Silk del Fire TV, Chrome, escritorio): Blob + `<a download>`. Safari en iPhone lo guarda en
 *     Archivos > Descargas; Silk en la carpeta Download del Fire TV.
 */
import { clear, h } from './ui/dom';
import { confirmDialog, openDialog } from './ui/dialog';
import { toast } from './ui/toast';
import { getSettings } from './settings';
import { isIOS, isNativeApp, isStandalone } from './platform';
import * as db from './db';
import { BACKUP_VERSION } from './types';
import { getActiveList, getLists, getListOrderChannels, reloadAll } from './state';
import {
  MAX_BACKUP_BYTES,
  backupFilename,
  backupHasCredentials,
  buildBackup,
  exportM3U,
  m3uFilename,
  redactBackup,
  summarizeBackup,
  validateBackup,
} from './library';
import type { BackupSummary } from './library';
import { channelsLabel, countLabel, formatInt } from './ui/shared';

export type SaveResult = 'download' | 'share' | 'dialog' | 'cancelled';

function errText(e: unknown): string {
  return e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' ? (e as Error).message : 'error desconocido';
}

/* ───────────────────────── Entrega del fichero ───────────────────────── */

interface ShareNav {
  canShare?: (data: { files?: File[] }) => boolean;
  share?: (data: { files?: File[]; title?: string }) => Promise<void>;
}

function makeFile(name: string, text: string, mime: string): File | null {
  try {
    return new File([text], name, { type: mime });
  } catch (_e) {
    return null;
  }
}

/** Hoja de compartir con el fichero adjunto. 'cancelled' si el usuario la cierra; null si no se puede usar. */
function tryShare(name: string, text: string, mime: string): Promise<SaveResult | null> {
  const nav = navigator as unknown as ShareNav;
  if (typeof nav.share !== 'function' || typeof nav.canShare !== 'function') return Promise.resolve(null);
  const file = makeFile(name, text, mime);
  if (!file) return Promise.resolve(null);
  try {
    if (!nav.canShare({ files: [file] })) return Promise.resolve(null);
    return nav.share({ files: [file], title: name }).then(
      () => 'share' as SaveResult,
      (e: unknown) => (e && (e as { name?: string }).name === 'AbortError' ? ('cancelled' as SaveResult) : null),
    );
  } catch (_e) {
    return Promise.resolve(null);
  }
}

function tryDownload(name: string, text: string, mime: string): boolean {
  try {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = h('a', { attrs: { href: url, download: name, rel: 'noopener' } });
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 15000);
    return true;
  } catch (_e) {
    return false;
  }
}

/** Copia texto al portapapeles (API moderna y, si no, textarea + execCommand). */
export function copyText(text: string): Promise<boolean> {
  const legacy = (): boolean => {
    try {
      const ta = h('textarea', { attrs: { readonly: '', 'aria-hidden': 'true', tabindex: -1 } });
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (_e) {
      return false;
    }
  };
  try {
    const cb = navigator.clipboard;
    if (cb && typeof cb.writeText === 'function') {
      return cb.writeText(text).then(
        () => true,
        () => legacy(),
      );
    }
  } catch (_e) {
    /* se prueba el método antiguo */
  }
  return Promise.resolve(legacy());
}

const PREVIEW_CHARS = 3000;

/** Último recurso: muestra el contenido y permite copiarlo entero. */
function showTextDialog(name: string, text: string): Promise<SaveResult> {
  return new Promise<SaveResult>((resolve) => {
    const ta = h('textarea', { class: 'input backup-text', attrs: { readonly: '', rows: 8, 'aria-label': 'Contenido de ' + name } });
    ta.value = text.length > PREVIEW_CHARS ? text.slice(0, PREVIEW_CHARS) + '\n…' : text;
    const msg = h('p', { class: 'muted backup-note', attrs: { role: 'status' } });
    const body = h(
      'div',
      null,
      h('p', {
        text:
          'Este dispositivo no permite guardar el archivo «' +
          name +
          '». Pulsa «Copiar todo» y pégalo en una nota o en un mensaje; para recuperarlo, usa «Pegar copia» en Listas.',
      }),
      ta,
      msg,
    );
    let done = false;
    openDialog({
      title: 'Copiar el contenido',
      body,
      buttons: [
        {
          label: 'Copiar todo',
          kind: 'primary',
          value: 'copy',
          onClick: () => {
            copyText(text).then((ok) => {
              msg.textContent = ok ? 'Copiado (' + formatInt(Math.round(text.length / 1024)) + ' KB). Ya puedes pegarlo donde quieras.' : 'No se pudo copiar automáticamente: selecciona el texto de arriba.';
              if (ok) done = true;
            });
            return false;
          },
        },
        { label: 'Cerrar', value: 'close' },
      ],
      onClose: () => resolve(done ? 'dialog' : 'cancelled'),
    });
  });
}

/**
 * Entrega un fichero de texto al usuario por la mejor vía disponible (ver cabecera). Resuelve con la vía usada.
 */
export function saveTextFile(name: string, text: string, mime: string): Promise<SaveResult> {
  const native = isNativeApp();
  const preferShare = native || (isIOS() && isStandalone());
  const afterShare = (r: SaveResult | null): SaveResult | Promise<SaveResult> => {
    if (r) return r;
    if (native) return showTextDialog(name, text);
    if (tryDownload(name, text, mime)) return 'download';
    return showTextDialog(name, text);
  };
  if (preferShare) return tryShare(name, text, mime).then(afterShare);
  if (tryDownload(name, text, mime)) return Promise.resolve('download' as SaveResult);
  return tryShare(name, text, mime).then(afterShare);
}

function savedToast(name: string, how: SaveResult, detail: string): void {
  if (how === 'cancelled') {
    toast('Exportación cancelada', { kind: 'info' });
    return;
  }
  const where =
    how === 'download' ? ' Búscalo en Descargas (iPhone: app Archivos; Fire TV: carpeta Download).' : how === 'share' ? ' Elige dónde guardarlo en la hoja de compartir.' : '';
  toast('«' + name + '» listo' + (detail ? ' · ' + detail : '') + '.' + where, { kind: 'success', duration: 6000 });
}

/* ───────────────────────── Exportar ───────────────────────── */

function summaryText(s: BackupSummary): string {
  return (
    countLabel(s.lists, 'lista', 'listas') +
    ', ' +
    channelsLabel(s.channels) +
    ', ' +
    countLabel(s.favorites, 'favorito', 'favoritos') +
    ' y ' +
    countLabel(s.recents, 'reciente', 'recientes')
  );
}

let busy = false;

/** Exporta la copia .json. Si hay credenciales Xtream avisa antes en pantalla. */
export function exportBackupFlow(): Promise<void> {
  if (busy) return Promise.resolve();
  if (getLists().length === 0) {
    toast('No hay listas que exportar', { kind: 'info' });
    return Promise.resolve();
  }
  busy = true;
  type Choice = 'full' | 'safe' | 'cancel';
  const hasRemote = getSettings().remoteUrl !== '';
  const ask: Promise<Choice> = backupHasCredentials(getLists()) || hasRemote
    ? new Promise<Choice>((resolve) => {
        openDialog({
          title: 'La copia incluye datos privados',
          body:
            (backupHasCredentials(getLists())
              ? 'Alguna de tus listas usa usuario y contraseña (Xtream o en la URL). La copia completa las guarda en texto legible: quien tenga el archivo podrá usarlas. '
              : '') +
            (hasRemote ? 'También incluye la dirección de tu configuración remota, que puede ser secreta (quien la tenga ve el archivo y sus contraseñas). ' : '') +
            '«Sin contraseñas» omite las listas Xtream (sus enlaces de canal llevan la contraseña incrustada), limpia usuario, clave y token de las direcciones de las demás y vacía la dirección de configuración remota.',
          buttons: [
            { label: 'Exportar sin contraseñas', kind: 'primary', value: 'safe' },
            { label: 'Exportar con contraseñas', kind: 'danger', value: 'full' },
            { label: 'Cancelar', value: 'cancel' },
          ],
          onClose: (r) => resolve(r === 'safe' || r === 'full' ? r : 'cancel'),
        });
      })
    : Promise.resolve<Choice>('full');
  return ask
    .then((choice) => {
      if (choice === 'cancel') return;
      return db.exportAll().then((all) => {
        let parts = all;
        let note = '';
        if (choice === 'safe') {
          const r = redactBackup(all);
          parts = r.backup;
          if (r.omittedLists > 0) note = ' Sin ' + countLabel(r.omittedLists, 'lista Xtream', 'listas Xtream') + '.';
        }
        const backup = buildBackup(parts);
        const name = backupFilename(new Date());
        return saveTextFile(name, JSON.stringify(backup), 'application/json').then((how) => savedToast(name, how, summaryText(summarizeBackup(backup)) + note));
      });
    })
    .then(
      () => {
        busy = false;
      },
      (e: unknown) => {
        busy = false;
        toast('No se pudo exportar la copia: ' + errText(e), { kind: 'error' });
      },
    );
}

/** Exporta la lista activa como .m3u limpio (orden original de la lista). */
export function exportActiveM3UFlow(): Promise<void> {
  const l = getActiveList();
  const chs = getListOrderChannels();
  if (!l || chs.length === 0) {
    toast('La lista activa no tiene canales que exportar', { kind: 'info' });
    return Promise.resolve();
  }
  if (busy) return Promise.resolve();
  busy = true;
  const name = m3uFilename(l.name, new Date());
  return saveTextFile(name, exportM3U(chs), 'application/octet-stream').then(
    (how) => {
      busy = false;
      savedToast(name, how, channelsLabel(chs.length));
    },
    (e: unknown) => {
      busy = false;
      toast('No se pudo exportar la lista: ' + errText(e), { kind: 'error' });
    },
  );
}

/* ───────────────────────── Importar ───────────────────────── */

function showError(title: string, message: string): void {
  openDialog({ title, body: message, buttons: [{ label: 'Entendido', kind: 'primary', value: 'ok' }] });
}

function formatDay(ts: number): string {
  if (!ts) return 'fecha desconocida';
  const d = new Date(ts);
  const two = (n: number): string => (n < 10 ? '0' : '') + n;
  return two(d.getDate()) + '/' + two(d.getMonth() + 1) + '/' + d.getFullYear();
}

/** Valida el texto de una copia, pide confirmación (reemplaza TODO) y la importa. */
export function importBackupText(text: string): Promise<void> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (_e) {
    showError('Copia no válida', 'El archivo no contiene una copia de seguridad de Tinta TV (no es un JSON legible).');
    return Promise.resolve();
  }
  const check = validateBackup(raw);
  if (!check.ok) {
    showError('Copia no válida', check.error);
    return Promise.resolve();
  }
  const backup = check.backup;
  const mine = getLists();
  const now = mine.length ? ' Se borrará lo que tienes ahora (' + countLabel(mine.length, 'lista', 'listas') + ').' : '';
  const creds = backupHasCredentials(backup.playlists) ? ' Incluye credenciales de listas Xtream.' : '';
  return confirmDialog({
    title: 'Importar copia de seguridad',
    message:
      'La copia del ' + formatDay(backup.exportedAt) + ' trae ' + summaryText(check.summary) + '.' + creds + ' Al importarla se REEMPLAZA todo: listas, canales, favoritos, recientes y ajustes.' + now,
    confirmLabel: 'Reemplazar todo',
    cancelLabel: 'Cancelar',
    danger: true,
  }).then((ok) => {
    if (!ok) return;
    return db.importBackup(backup).then(() =>
      reloadAll().then(() => {
        const dropped = check.dropped > 0 ? ' Se ignoraron ' + countLabel(check.dropped, 'elemento', 'elementos') + ' de listas que no estaban en la copia.' : '';
        openDialog({
          title: 'Copia importada',
          body: 'Se han restaurado ' + summaryText(check.summary) + '.' + dropped,
          buttons: [{ label: 'Listo', kind: 'primary', value: 'ok' }],
        });
      }),
    );
  });
}

function readFileText(file: File): Promise<string> {
  const anyFile = file as unknown as { text?: () => Promise<string> };
  if (typeof anyFile.text === 'function') return anyFile.text();
  return new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('No se pudo leer el archivo.'));
    fr.readAsText(file);
  });
}

/** Abre el selector de archivos y importa la copia elegida. */
export function importBackupFileFlow(): void {
  if (busy) return;
  const input = h('input', { attrs: { type: 'file', accept: '.json,application/json,text/plain', 'aria-hidden': 'true', tabindex: -1 } });
  input.style.display = 'none';
  document.body.appendChild(input);
  const cleanup = (): void => {
    if (input.parentNode) input.parentNode.removeChild(input);
  };
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    cleanup();
    if (!file) return;
    if (file.size > MAX_BACKUP_BYTES) {
      showError('Archivo demasiado grande', 'Una copia de Tinta TV no ocupa más de ' + Math.round(MAX_BACKUP_BYTES / 1048576) + ' MB.');
      return;
    }
    busy = true;
    readFileText(file)
      .then((t) => importBackupText(t))
      .then(
        () => {
          busy = false;
        },
        (e: unknown) => {
          busy = false;
          showError('No se pudo importar la copia', errText(e));
        },
      );
  });
  input.addEventListener('cancel', cleanup);
  input.click();
}

/** Importar pegando el texto de la copia (alternativa universal: APK, Fire TV sin explorador de archivos). */
export function importBackupPasteFlow(): void {
  if (busy) return;
  const ta = h('textarea', {
    class: 'input backup-text',
    attrs: { rows: 8, placeholder: 'Pega aquí el contenido de la copia (.json)…', 'aria-label': 'Contenido de la copia', spellcheck: 'false', autocomplete: 'off' },
  });
  const msg = h('p', { class: 'msg-error', attrs: { role: 'alert' } });
  openDialog({
    title: 'Pegar copia de seguridad',
    body: h('div', null, h('p', { class: 'muted', text: 'Pega el texto completo de una copia exportada con Tinta TV.' }), ta, msg),
    initialFocus: ta,
    buttons: [
      { label: 'Cancelar', value: 'cancel' },
      {
        label: 'Continuar',
        kind: 'primary',
        value: 'go',
        onClick: () => {
          const t = ta.value.trim();
          if (!t) {
            clear(msg);
            msg.textContent = 'Pega primero el contenido de la copia.';
            ta.focus();
            return false;
          }
          if (t.length > MAX_BACKUP_BYTES) {
            msg.textContent = 'El texto es demasiado grande.';
            return false;
          }
          busy = true;
          window.setTimeout(() => {
            importBackupText(t).then(
              () => {
                busy = false;
              },
              (e: unknown) => {
                busy = false;
                showError('No se pudo importar la copia', errText(e));
              },
            );
          }, 0);
          return true;
        },
      },
    ],
  });
}

/* ───────────────────────── Panel para Listas ───────────────────────── */

/** Fila de botones de copia (TV y móvil). Se monta debajo de "Añadir lista" en la página Listas. */
export function createBackupRow(): HTMLElement {
  const mk = (label: string, key: string, onClick: () => void): HTMLButtonElement =>
    h('button', { class: 'btn', text: label, attrs: { type: 'button', 'data-focus-key': key }, on: { click: onClick } });
  return h(
    'section',
    { class: 'backup-row', attrs: { 'aria-label': 'Copia de seguridad' } },
    h('div', { class: 'import-actions' },
      mk('Exportar copia', 'backup-export', () => void exportBackupFlow()),
      mk('Importar copia', 'backup-import', () => importBackupFileFlow()),
      mk('Pegar copia', 'backup-paste', () => importBackupPasteFlow()),
      mk('Exportar lista activa (.m3u)', 'backup-m3u', () => void exportActiveM3UFlow()),
    ),
    h('p', {
      class: 'muted backup-note',
      text: 'La copia (.json, versión ' + BACKUP_VERSION + ') incluye listas, canales, favoritos, recientes y ajustes, y las credenciales Xtream si las hay. Importarla reemplaza todo lo que tienes.',
    }),
  );
}
