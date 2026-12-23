/** Abrir un programa de la guía o un partido: si ya ha empezado, se pone; si no, se explica cuándo y dónde es. */
import { formatRange } from '../epgLogic';
import { dayLabel } from '../sports';
import { getAllChannels } from '../state';
import type { Channel } from '../types';
import { bestVersion } from '../versionStore';
import { h } from './dom';
import { openDialog } from './dialog';
import type { AppContext } from './shared';

export interface ProgrammeRef {
  title: string;
  sub?: string;
  desc?: string;
  start: number;
  stop: number;
  channel: Channel;
}

/** Descripción sin la cabecera técnica de la guía («Deportes,Fútbol | 2026 | TP · …»). */
export function cleanDesc(desc: string): string {
  const i = desc.indexOf('· ');
  return i >= 0 && i < 70 ? desc.slice(i + 2) : /^[^.]*\|/.test(desc) ? '' : desc;
}

export function watch(app: AppContext, ch: Channel): void {
  app.openChannel(bestVersion(ch), getAllChannels());
}

export function openProgramme(app: AppContext, p: ProgrammeRef): void {
  const now = Date.now();
  if (p.start <= now && now < p.stop) {
    watch(app, p.channel);
    return;
  }
  const lines = [dayLabel(p.start, now) + ' · ' + formatRange(p.start, p.stop) + ' · ' + p.channel.name];
  if (p.sub) lines.push(p.sub);
  const body = h('div', null, h('p', { class: 'dialog-text', text: lines.join('\n') }));
  const d = p.desc ? cleanDesc(p.desc) : '';
  if (d) body.appendChild(h('p', { class: 'dialog-text muted', text: d }));
  openDialog({
    title: p.title,
    body,
    buttons: [
      { label: 'Ver ese canal ahora', value: 'go' },
      { label: 'Cerrar', kind: 'primary', value: 'close' },
    ],
    onClose: (r) => {
      if (r === 'go') watch(app, p.channel);
    },
  });
}
