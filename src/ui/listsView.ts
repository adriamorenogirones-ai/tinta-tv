/**
 * Gestión de listas: activa, conmutar, renombrar, actualizar (si tiene origen) y borrar con confirmación y
 * "Deshacer" durante 6 s. La lista de demostración lleva la marca "Demo".
 */
import { refreshList } from '../importers';
import { listProblem, shortDate } from '../listAuto';
import { createBackupRow } from '../backup';
import type { Playlist } from '../types';
import { formatReport } from '../parser';
import { deleteListWithUndo, getActiveId, getLists, refreshedList, renameList, setActiveList, subscribeState } from '../state';
import { clear, h, icon } from './dom';
import { confirmDialog, openDialog } from './dialog';
import { focusToastAction, toast } from './toast';
import { channelsLabel, hasPage } from './shared';
import type { AppContext } from './shared';
import { isAbort, openImportPage, showImportError } from './importView';
import { getGroupPrefs } from '../groups';
import { openGroupsManager } from './groupsView';

function hostOf(url: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^\/?#@]*@)?([^\/?#:]+)/i.exec(url);
  return m ? m[1] : '';
}

/** Descripción del origen SIN usuario, contraseña ni parámetros de la URL. */
function originOf(p: Playlist): string {
  switch (p.kind) {
    case 'demo':
      return 'Demostración de iptv-org';
    case 'url':
      return 'Descargada de ' + (hostOf(p.sourceUrl || '') || 'una URL');
    case 'xtream':
      return 'Xtream: ' + (p.xtream ? hostOf('http://' + p.xtream.host.replace(/^https?:\/\//i, '')) || p.xtream.host : 'servidor');
    case 'file':
      return 'Importada de un archivo';
    default:
      return 'Texto pegado';
  }
}

/** U2: " · 3 grupos ocultos · 2 grupos borrados (no vuelven al actualizar)". */
function groupPrefsLabel(p: Playlist): string {
  const g = getGroupPrefs(p);
  let out = '';
  if (g.hidden.length) out += ' · ' + g.hidden.length + (g.hidden.length === 1 ? ' grupo oculto' : ' grupos ocultos');
  if (g.excluded.length) out += ' · ' + g.excluded.length + (g.excluded.length === 1 ? ' grupo borrado' : ' grupos borrados') + ' (no vuelven al actualizar)';
  return out;
}

function canRefresh(p: Playlist): boolean {
  return p.isDemo || p.kind === 'demo' || (p.kind === 'url' && !!p.sourceUrl) || (p.kind === 'xtream' && !!p.xtream);
}

function formatDate(ts: number): string {
  const d = new Date(ts);
  const two = (n: number): string => (n < 10 ? '0' : '') + n;
  return two(d.getDate()) + '/' + two(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
}

export function mountListsPage(host: HTMLElement, app: AppContext): () => void {
  let destroyed = false;
  const refreshing: { [id: string]: { abort(): void; kill(): void } } = {};

  const addBtn = h('button', {
    class: 'btn btn-primary',
    attrs: { type: 'button', 'data-autofocus': '', 'data-focus-key': 'lists-add' },
    on: { click: () => openImportPage(app) },
  }, icon('plus', { size: 24 }), 'Añadir lista');
  const box = h('div', { class: 'lists' });
  /** Lista que se está activando ahora mismo (null si no hay cambio en curso). */
  let switchingTo: string | null = null;
  const actionsRow = h('div', { class: 'import-actions' }, addBtn);
  // T12: acceso a la guía EPG (solo si la página está registrada).
  if (hasPage('epg')) {
    actionsRow.appendChild(h('button', { class: 'btn', text: 'Ajustes de la guía', attrs: { type: 'button', 'data-focus-key': 'lists-epg' }, on: { click: () => app.openPage('epg') } }));
  }
  // U6: gestión a distancia (enlaces dirigidos y configuración remota).
  if (hasPage('remote')) {
    actionsRow.appendChild(h('button', { class: 'btn', text: 'Gestión a distancia', attrs: { type: 'button', 'data-focus-key': 'lists-remote' }, on: { click: () => app.openPage('remote') } }));
  }
  host.appendChild(h('div', { class: 'lists-page' }, actionsRow, createBackupRow(), box));

  function btn(label: string, key: string, onClick: () => void, extra?: string): HTMLButtonElement {
    return h('button', { class: 'btn' + (extra ? ' ' + extra : ''), text: label, attrs: { type: 'button', 'data-focus-key': key }, on: { click: onClick } });
  }

  function card(p: Playlist, active: boolean): HTMLElement {
    const busy = !!refreshing[p.id];
    const switching = switchingTo === p.id;
    const badges = h('span', { class: 'list-badges' });
    if (active) badges.appendChild(h('span', { class: 'badge', text: 'Activa' }));
    if (switching) badges.appendChild(h('span', { class: 'badge', text: 'Activando…' }));
    if (p.isDemo || p.kind === 'demo') badges.appendChild(h('span', { class: 'badge badge-demo', text: 'Demo' }));
    const actions = h('div', { class: 'list-actions' });
    if (!active && !switching) actions.appendChild(btn('Usar esta lista', 'list:' + p.id + ':use', () => useList(p), 'btn-primary'));
    actions.appendChild(btn('Renombrar', 'list:' + p.id + ':rename', () => rename(p)));
    if (active) actions.appendChild(btn('Gestionar grupos', 'list:' + p.id + ':groups', () => openGroupsManager()));
    if (canRefresh(p)) actions.appendChild(btn(busy ? 'Cancelar actualización' : 'Actualizar', 'list:' + p.id + ':refresh', () => refresh(p)));
    actions.appendChild(btn('Borrar', 'list:' + p.id + ':delete', () => remove(p), 'btn-danger'));
    return h(
      'section',
      { class: 'panel list-card' + (active ? ' is-active' : ''), attrs: { 'data-focus-key': 'list-card-' + p.id, 'aria-label': 'Lista ' + p.name } },
      h('div', { class: 'list-head' }, h('h2', { class: 'list-name', text: p.name }), badges),
      h(
        'div',
        { class: 'list-sub muted' },
        channelsLabel(p.channelCount) + groupPrefsLabel(p) + ' · ' + originOf(p) + ' · ' + (busy ? 'actualizando…' : 'actualizada ' + formatDate(p.updatedAt)),
      ),
      p.account && p.account.expiresAt > 0 ? h('div', { class: 'list-sub muted', text: 'La suscripción caduca el ' + shortDate(p.account.expiresAt) }) : null,
      listProblem(p.id) ? h('div', { class: 'list-sub', text: 'No se ha podido actualizar sola: ' + listProblem(p.id) }) : null,
      actions,
    );
  }

  function render(): void {
    if (destroyed) return;
    const ae = document.activeElement as HTMLElement | null;
    const key = ae && box.contains(ae) ? ae.getAttribute('data-focus-key') : null;
    const lists = getLists();
    // Mientras se cargan los canales de la lista elegida (en la Fire TV puede tardar con listas grandes), ninguna se
    // muestra como activa y la elegida dice «Activando…»; al terminar (o fallar) se redibuja con el estado real.
    const activeId = switchingTo ? null : getActiveId();
    clear(box);
    for (let i = 0; i < lists.length; i++) box.appendChild(card(lists[i], lists[i].id === activeId));
    if (key) restoreFocusKey(key, lists);
  }

  function restoreFocusKey(key: string, before: Playlist[]): void {
    const el = host.querySelector('[data-focus-key="' + key + '"]') as HTMLElement | null;
    if (el) {
      el.focus();
      return;
    }
    // la acción ya no existe (p. ej. "Usar" tras activarla): primer botón de la misma tarjeta, o el de una vecina
    const m = /^list:([^:]+):/.exec(key);
    if (m) {
      const sameCard = host.querySelector('[data-focus-key^="list:' + m[1] + ':"]') as HTMLElement | null;
      if (sameCard) {
        sameCard.focus();
        return;
      }
    }
    const any = (box.querySelector('.list-actions .btn') as HTMLElement | null) || addBtn;
    if (before.length === 0) addBtn.focus();
    else any.focus();
  }

  function useList(p: Playlist): void {
    if (switchingTo) return;
    switchingTo = p.id;
    render();
    setActiveList(p.id).then(
      () => {
        switchingTo = null;
        render();
        toast('Lista activa: ' + p.name, { kind: 'success', duration: 2500 });
      },
      (e: unknown) => {
        switchingTo = null;
        render();
        toast('No se pudo cambiar de lista: ' + (e && (e as Error).message ? (e as Error).message : 'error'), { kind: 'error' });
      },
    );
  }

  function rename(p: Playlist): void {
    const input = h('input', { class: 'input', attrs: { type: 'text', value: p.name, maxlength: 60, 'aria-label': 'Nombre de la lista', autocomplete: 'off' } });
    input.value = p.name;
    const msg = h('div', { class: 'msg-error', attrs: { role: 'alert' } });
    const body = h('div', null, input, msg);
    const save = (): boolean => {
      const name = input.value.trim();
      if (!name) {
        msg.textContent = 'El nombre no puede estar vacío.';
        input.focus();
        return false;
      }
      renameList(p.id, name).then(
        () => toast('Lista renombrada: ' + name, { kind: 'success', duration: 2500 }),
        (e: unknown) => toast('No se pudo renombrar: ' + (e && (e as Error).message ? (e as Error).message : 'error'), { kind: 'error' }),
      );
      return true;
    };
    const dlg = openDialog({
      title: 'Renombrar lista',
      body,
      initialFocus: input,
      buttons: [
        { label: 'Cancelar', value: 'cancel' },
        { label: 'Guardar', value: 'save', kind: 'primary', onClick: save },
      ],
    });
    input.addEventListener('keydown', (ev: KeyboardEvent) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        if (save()) dlg.close('save');
      }
    });
    try {
      input.select();
    } catch (_e) {
      /* sin selección */
    }
  }

  function refresh(p: Playlist): void {
    const running = refreshing[p.id];
    if (running) {
      running.abort();
      return;
    }
    let aborted = false;
    let ctrl: AbortController | null = null;
    try {
      ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    } catch (_e) {
      ctrl = null;
    }
    refreshing[p.id] = {
      abort: () => {
        aborted = true;
        if (ctrl) ctrl.abort();
        delete refreshing[p.id];
        render();
        toast('Actualización cancelada', { kind: 'info' });
      },
      kill: () => {
        aborted = true;
        if (ctrl) ctrl.abort();
      },
    };
    render();
    toast('Actualizando «' + p.name + '»…', { kind: 'info', duration: 2000 });
    refreshList(p, { signal: ctrl ? ctrl.signal : undefined }).then(
      (res) => {
        if (aborted) return;
        delete refreshing[p.id];
        return refreshedList(res.playlist).then(() => {
          toast(res.usedFallback ? 'Sin conexión con iptv-org: se mantiene la demostración básica (' + formatReport(res.report) + ')' : '«' + res.playlist.name + '»: ' + formatReport(res.report), {
            kind: 'success',
            duration: 4500,
          });
          render();
        });
      },
      (err: unknown) => {
        if (aborted) return;
        delete refreshing[p.id];
        render();
        if (isAbort(err)) return;
        showImportError(
          err,
          {
            retry: () => refresh(p),
            file: () => openImportPage(app, 'file'),
            text: () => openImportPage(app, 'text'),
            url: () => openImportPage(app, 'url'),
            xtream: () => openImportPage(app, 'xtream'),
          },
          'No se pudo actualizar «' + p.name + '»',
        );
      },
    );
  }

  function remove(p: Playlist): void {
    confirmDialog({
      title: 'Borrar «' + p.name + '»',
      message: 'Se borrarán sus ' + channelsLabel(p.channelCount) + ', favoritos y recientes. Tendrás 6 segundos para deshacerlo.',
      confirmLabel: 'Borrar lista',
      cancelLabel: 'Cancelar',
      danger: true,
    }).then((ok) => {
      if (!ok || destroyed) return;
      const idx = getLists().map((x) => x.id).indexOf(p.id);
      deleteListWithUndo(p.id).then(
        () => {
          if (!destroyed) {
            // el foco pasa a la tarjeta vecina (o a "Añadir lista")...
            const cards = box.querySelectorAll('.list-card');
            const target = cards.length ? (cards[Math.min(idx, cards.length - 1)].querySelector('.btn') as HTMLElement | null) : null;
            (target || addBtn).focus();
          }
          // ...y de ahí directamente a "Deshacer": el aviso no caduca mientras tenga el foco y, al expirar o cerrarlo,
          // el foco vuelve al elemento válido de arriba.
          focusToastAction();
        },
        (e: unknown) => toast('No se pudo borrar: ' + (e && (e as Error).message ? (e as Error).message : 'error'), { kind: 'error' }),
      );
    });
  }

  const unsub = subscribeState((ev) => {
    if (ev === 'lists' || ev === 'active') render();
  });
  render();

  return () => {
    destroyed = true;
    unsub();
    for (const id in refreshing) refreshing[id].kill();
  };
}
