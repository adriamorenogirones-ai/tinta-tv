/** Temporizador de apagado: al cumplirse para la emisión y vuelve al inicio (la tele entra luego en su propio reposo). */
import { openDialog } from './dialog';
import type { DialogHandle } from './dialog';
import { toast } from './toast';

const WARN_MS = 60000;
let endAt = 0;
let timer = 0;
let ask: DialogHandle | null = null;
const stops: Array<() => void> = [];
const changes: Array<() => void> = [];

function sub(list: Array<() => void>, fn: () => void): () => void {
  list.push(fn);
  return () => {
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  };
}
/** Se llama al cumplirse el tiempo. */
export function onSleep(fn: () => void): () => void {
  return sub(stops, fn);
}
/** Se llama al poner, quitar o cumplirse el temporizador. */
export function onSleepChange(fn: () => void): () => void {
  return sub(changes, fn);
}

/** «Apagado: 45 min» o «Temporizador». */
export function sleepLabel(): string {
  if (endAt === 0) return 'Temporizador';
  return 'Apagado: ' + Math.max(1, Math.ceil((endAt - Date.now()) / 60000)) + ' min';
}

function changed(): void {
  changes.slice().forEach((f) => f());
}

function playing(): boolean {
  const vs = document.getElementsByTagName('video');
  for (let i = 0; i < vs.length; i++) if (!vs[i].paused && !vs[i].ended) return true;
  return false;
}

function tick(): void {
  const left = endAt - Date.now();
  if (left <= 0) {
    const open = ask;
    ask = null;
    endAt = 0;
    if (open) open.close('time');
    stops.slice().forEach((f) => f());
    changed();
    toast('Temporizador: la emisión se ha parado.', { kind: 'info', duration: 0 });
    return;
  }
  if (left <= WARN_MS && !ask && !playing()) {
    // Ya no se está viendo nada: no hay nada que parar.
    setSleep(0);
    return;
  }
  if (left <= WARN_MS && !ask) {
    ask = openDialog({
      title: '¿Sigues viendo la tele?',
      body: 'El temporizador parará la emisión en un minuto.',
      buttons: [
        { label: 'Parar ya', value: 'stop' },
        { label: 'Seguir viendo', value: 'keep', kind: 'primary' },
      ],
      onClose: (r) => {
        if (r === 'time') return;
        ask = null;
        if (r === 'stop') {
          endAt = Date.now();
          tick();
        } else setSleep(0);
      },
    });
  }
  timer = window.setTimeout(tick, Math.max(250, left > WARN_MS ? left - WARN_MS : left));
}

/** Minutos hasta parar (0 = quitar el temporizador). */
export function setSleep(minutes: number): void {
  window.clearTimeout(timer);
  endAt = minutes > 0 ? Date.now() + minutes * 60000 : 0;
  if (endAt > 0) tick();
  changed();
}

/** Elegir el tiempo. `programmeEnd`: fin del programa en curso, si se sabe. */
export function openSleepMenu(programmeEnd: number): void {
  const opts: Array<{ label: string; min: number }> = [
    { label: '30 minutos', min: 30 },
    { label: '1 hora', min: 60 },
    { label: '1 hora y media', min: 90 },
    { label: '2 horas', min: 120 },
  ];
  const left = Math.round((programmeEnd - Date.now()) / 60000);
  if (left >= 3) opts.unshift({ label: 'Al acabar el programa (' + left + ' min)', min: left });
  if (endAt > 0) opts.push({ label: 'Quitar el temporizador', min: 0 });
  openDialog({
    title: 'Parar la emisión dentro de…',
    className: 'dialog-menu',
    buttons: opts.map((o, i) => ({ label: o.label, value: String(o.min), autofocus: i === 0 })),
    onClose: (r) => {
      if (r === undefined) return;
      const min = Number(r);
      setSleep(min);
      toast(min > 0 ? 'La emisión se parará en ' + min + ' minutos' : 'Temporizador quitado', { kind: 'success', duration: 2500 });
    },
  });
}
