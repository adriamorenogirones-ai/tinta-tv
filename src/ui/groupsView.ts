/**
 * U2 · Interfaz de grupos: acciones de un grupo (ocultar / mostrar / borrar), "Gestionar grupos" (lista con casillas,
 * "Mostrar todos", "Ocultar todos menos…", "Borrar grupos…") y la barra de la vista Grupos. Se usa igual en TV
 * (mando: todo son botones y diálogos con flechas) y en móvil (táctil).
 */
import { deleteMessage } from '../groups';
import type { GroupRow } from '../groups';
import {
  countGroupChannels,
  deleteGroupsWithUndo,
  getHiddenChannelCount,
  getHiddenGroups,
  getManageableGroups,
  hideGroups,
  setHiddenSet,
  showAllGroups,
  showGroups,
} from '../state';
import { h, icon } from './dom';
import { confirmDialog, openDialog } from './dialog';
import { focusToastAction, toast } from './toast';
import { channelsLabel, countLabel, groupLabel } from './shared';

function errText(e: unknown): string {
  return e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' ? (e as Error).message : 'error desconocido';
}

function short(name: string): string {
  const l = groupLabel(name);
  return l.length > 40 ? l.slice(0, 39) + '…' : l;
}

/* ───────────────────────── Borrar ───────────────────────── */

/** Confirmación (dice cuántos canales) + borrado + "Deshacer" 6 s con el foco ya en el botón. Resuelve true si se borró. */
export function deleteGroupsFlow(names: string[]): Promise<boolean> {
  if (names.length === 0) return Promise.resolve(false);
  const sum = countGroupChannels(names);
  return confirmDialog({
    title: names.length === 1 ? 'Borrar el grupo «' + short(names[0]) + '»' : 'Borrar ' + countLabel(names.length, 'grupo', 'grupos'),
    message: deleteMessage(sum),
    confirmLabel: 'Borrar ' + channelsLabel(sum.channels),
    cancelLabel: 'Cancelar',
    danger: true,
  }).then((ok) => {
    if (!ok) return false;
    return deleteGroupsWithUndo(names).then(
      () => {
        focusToastAction();
        return true;
      },
      (e: unknown) => {
        toast('No se pudo borrar: ' + errText(e), { kind: 'error' });
        return false;
      },
    );
  });
}

/* ───────────────────────── Acciones de un grupo ───────────────────────── */

export function openGroupActions(name: string, count: number, hidden: boolean, after?: () => void): void {
  const done = (): void => {
    if (after) after();
  };
  openDialog({
    title: 'Grupo «' + short(name) + '»',
    body: channelsLabel(count) + (hidden ? ' · oculto: no sale en Todos, búsqueda ni reproductor.' : '.'),
    buttons: [
      {
        label: hidden ? 'Mostrar grupo' : 'Ocultar grupo',
        kind: 'primary',
        value: 'toggle',
        onClick: () => {
          const p = hidden ? showGroups([name]) : hideGroups([name]);
          p.then(
            () => {
              toast(hidden ? 'Grupo «' + short(name) + '» visible de nuevo' : 'Grupo «' + short(name) + '» oculto (' + channelsLabel(count) + '). Se recupera en «Grupos ocultos».', { kind: 'success', duration: 3500 });
              done();
            },
            (e: unknown) => toast('No se pudo guardar: ' + errText(e), { kind: 'error' }),
          );
        },
      },
      { label: 'Borrar grupo…', kind: 'danger', value: 'delete' },
      { label: 'Cancelar', value: 'cancel' },
    ],
    onClose: (r) => {
      // Tras borrar el foco queda en "Deshacer" (lo pone deleteGroupsFlow); no se mueve a ningún otro sitio.
      if (r === 'delete') void deleteGroupsFlow([name]);
    },
  });
}

/* ───────────────────────── Lista con casillas ───────────────────────── */

interface Checklist {
  el: HTMLElement;
  /** Nombres con la casilla marcada. */
  checked(): string[];
  setAll(on: boolean): void;
  focusFirst(): void;
}

function checklist(rows: GroupRow[], initial: (r: GroupRow) => boolean, onChange: () => void): Checklist {
  const state: boolean[] = [];
  const btns: HTMLButtonElement[] = [];
  const el = h('div', { class: 'gm-list', attrs: { role: 'group', 'aria-label': 'Grupos' } });
  const paint = (i: number): void => {
    btns[i].classList.toggle('is-on', state[i]);
    btns[i].setAttribute('aria-checked', state[i] ? 'true' : 'false');
  };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    state.push(initial(r));
    const b = h(
      'button',
      {
        class: 'gm-row',
        attrs: { type: 'button', role: 'checkbox', 'aria-checked': 'false', 'aria-label': groupLabel(r.name) + ', ' + channelsLabel(r.count) },
        on: {
          click: () => {
            state[i] = !state[i];
            paint(i);
            onChange();
          },
        },
      },
      h('span', { class: 'gm-box' }, icon('check', { size: 20 })),
      h('span', { class: 'gm-name', text: groupLabel(r.name) }),
      h('span', { class: 'gm-count', text: channelsLabel(r.count) }),
    );
    btns.push(b);
    el.appendChild(b);
    paint(i);
  }
  return {
    el,
    checked(): string[] {
      const out: string[] = [];
      for (let i = 0; i < rows.length; i++) if (state[i]) out.push(rows[i].name);
      return out;
    },
    setAll(on: boolean): void {
      for (let i = 0; i < rows.length; i++) {
        state[i] = on;
        paint(i);
      }
      onChange();
    },
    focusFirst(): void {
      if (btns.length) btns[0].focus();
    },
  };
}

function sumCounts(rows: GroupRow[], names: string[]): number {
  const s: { [n: string]: true } = Object.create(null);
  for (let i = 0; i < names.length; i++) s[names[i]] = true;
  let n = 0;
  for (let i = 0; i < rows.length; i++) if (s[rows[i].name] === true) n += rows[i].count;
  return n;
}

/* ───────────────────────── Gestionar grupos ───────────────────────── */

/** Casillas = grupos VISIBLES. Los cambios se aplican de una vez con "Aplicar" (un solo recálculo). */
export function openGroupsManager(): void {
  const rows = getManageableGroups();
  if (rows.length === 0) {
    toast('Esta lista no tiene grupos que gestionar', { kind: 'info' });
    return;
  }
  const summary = h('p', { class: 'gm-summary muted', attrs: { role: 'status', 'aria-live': 'polite' } });
  const update = (): void => {
    const shown = list.checked();
    const n = sumCounts(rows, shown);
    const total = sumCounts(rows, rows.map((r) => r.name));
    summary.textContent =
      countLabel(shown.length, 'grupo visible', 'grupos visibles') + ' de ' + rows.length + ' · ' + channelsLabel(n) + ' visibles, ' + channelsLabel(total - n) + ' ocultos.';
  };
  const list = checklist(rows, (r) => !r.hidden, update);
  const mk = (label: string, onClick: () => void, extra?: string): HTMLButtonElement =>
    h('button', { class: 'btn' + (extra ? ' ' + extra : ''), text: label, attrs: { type: 'button' }, on: { click: onClick } });
  let dlg: ReturnType<typeof openDialog> | null = null;
  const tools = h(
    'div',
    { class: 'gm-tools' },
    mk('Mostrar todos', () => list.setAll(true)),
    mk('Ocultar todos menos…', () => {
      list.setAll(false);
      summary.textContent = 'Marca solo los grupos que quieres seguir viendo y pulsa Aplicar.';
      list.focusFirst();
    }),
    mk('Borrar grupos…', () => {
      if (dlg) dlg.close('delete');
    }, 'btn-danger'),
  );
  const body = h('div', { class: 'gm' }, h('p', { class: 'gm-help', text: 'Marca los grupos que quieres ver. Los desmarcados se ocultan y dejan de ocupar memoria.' }), tools, summary, list.el);
  update();
  dlg = openDialog({
    title: 'Gestionar grupos',
    body,
    className: 'gm-dialog',
    initialFocus: list.el.firstChild as HTMLElement,
    buttons: [
      {
        label: 'Aplicar',
        kind: 'primary',
        value: 'apply',
        onClick: () => {
          const hidden: string[] = [];
          const shown = list.checked();
          const s: { [n: string]: true } = Object.create(null);
          for (let i = 0; i < shown.length; i++) s[shown[i]] = true;
          for (let i = 0; i < rows.length; i++) if (s[rows[i].name] !== true) hidden.push(rows[i].name);
          if (hidden.length === rows.length) {
            toast('Deja al menos un grupo visible', { kind: 'warn' });
            return false;
          }
          setHiddenSet(hidden).then(
            () => toast(hidden.length === 0 ? 'Todos los grupos visibles' : countLabel(hidden.length, 'grupo oculto', 'grupos ocultos') + ' (' + channelsLabel(sumCounts(rows, hidden)) + ')', { kind: 'success', duration: 3000 }),
            (e: unknown) => toast('No se pudo guardar: ' + errText(e), { kind: 'error' }),
          );
          return true;
        },
      },
      { label: 'Cancelar', value: 'cancel' },
    ],
    onClose: (r) => {
      if (r === 'delete') openDeleteGroups();
    },
  });
}

function openDeleteGroups(): void {
  const rows = getManageableGroups();
  const summary = h('p', { class: 'gm-summary muted', attrs: { role: 'status', 'aria-live': 'polite' } });
  const update = (): void => {
    const sel = list.checked();
    summary.textContent = sel.length === 0 ? 'Marca los grupos que quieres borrar.' : countLabel(sel.length, 'grupo', 'grupos') + ' · ' + channelsLabel(sumCounts(rows, sel)) + ' se borrarán.';
  };
  const list = checklist(rows, () => false, update);
  update();
  openDialog({
    title: 'Borrar grupos',
    body: h('div', { class: 'gm' }, h('p', { class: 'gm-help', text: 'Se borran de verdad (también de la memoria) y no vuelven al actualizar la lista. Habrá confirmación y 6 segundos para deshacer.' }), summary, list.el),
    className: 'gm-dialog',
    initialFocus: list.el.firstChild as HTMLElement,
    buttons: [
      {
        label: 'Borrar seleccionados…',
        kind: 'danger',
        value: 'delete',
        onClick: () => {
          if (list.checked().length === 0) {
            toast('Marca primero algún grupo', { kind: 'warn' });
            return false;
          }
          return true;
        },
      },
      { label: 'Cancelar', value: 'cancel' },
    ],
    onClose: (r) => {
      if (r === 'delete') void deleteGroupsFlow(list.checked());
    },
  });
}

/* ───────────────────────── Barra de la vista Grupos ───────────────────────── */

export interface GroupToolbar {
  el: HTMLElement;
  /** `inHidden`: se está en "Grupos ocultos". */
  update(inHidden: boolean): void;
}

export function createGroupToolbar(o: { keyPrefix: string; onOpenHidden(): void; onLeaveHidden(): void; compact?: boolean }): GroupToolbar {
  const mk = (label: string, key: string, onClick: () => void): HTMLButtonElement =>
    h('button', { class: 'btn', text: label, attrs: { type: 'button', 'data-focus-key': o.keyPrefix + '-' + key }, on: { click: onClick } });
  const manage = mk(o.compact ? 'Gestionar' : 'Gestionar grupos', 'manage', () => openGroupsManager());
  const hiddenBtn = mk('Grupos ocultos', 'hidden', () => o.onOpenHidden());
  const back = mk(o.compact ? 'Volver' : 'Volver a Grupos', 'back', () => o.onLeaveHidden());
  const showAll = mk('Mostrar todos', 'showall', () => {
    showAllGroups().then(
      () => {
        toast('Todos los grupos visibles', { kind: 'success', duration: 3000 });
        o.onLeaveHidden();
      },
      (e: unknown) => toast('No se pudo guardar: ' + errText(e), { kind: 'error' }),
    );
  });
  const el = h('div', { class: 'group-tools hidden' }, manage, hiddenBtn, back, showAll);
  return {
    el,
    update(inHidden: boolean): void {
      const n = getHiddenGroups().length;
      hiddenBtn.textContent = o.compact ? 'Ocultos (' + n + ')' : 'Grupos ocultos (' + n + ' · ' + channelsLabel(getHiddenChannelCount()) + ')';
      hiddenBtn.classList.toggle('hidden', inHidden || n === 0);
      back.classList.toggle('hidden', !inHidden);
      showAll.classList.toggle('hidden', !inHidden);
      el.classList.remove('hidden');
    },
  };
}
