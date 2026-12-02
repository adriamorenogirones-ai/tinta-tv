import { describe, expect, it } from 'vitest';
import { appendDigit, channelIndexForNumber, describeNowNext, digitOfKey, filterCategories, formatHomeDate, nowLineText, updatedAgoText } from '../src/tvLogic';
import type { EpgProgramme } from '../src/types';

function prog(title: string, start: number, stop: number): EpgProgramme {
  return { channelId: 'x', title, desc: '', start, stop };
}

describe('formatHomeDate', () => {
  it('hora, día de la semana, día y mes abreviado', () => {
    expect(formatHomeDate(new Date(2026, 11, 2, 14, 5))).toBe('14:05 · miércoles 2 dic');
    expect(formatHomeDate(new Date(2026, 0, 31, 0, 9))).toBe('00:09 · sábado 31 ene');
  });
});

describe('updatedAgoText', () => {
  const now = 1_000_000_000_000;
  it('escala de unidades', () => {
    expect(updatedAgoText(now - 20000, now)).toBe('Actualizada hace un momento');
    expect(updatedAgoText(now - 5 * 60000, now)).toBe('Actualizada hace 5 min');
    expect(updatedAgoText(now - 60 * 60000, now)).toBe('Actualizada hace 1 hora');
    expect(updatedAgoText(now - 3 * 3600000, now)).toBe('Actualizada hace 3 horas');
    expect(updatedAgoText(now - 24 * 3600000, now)).toBe('Actualizada hace 1 día');
    expect(updatedAgoText(now - 5 * 86400000, now)).toBe('Actualizada hace 5 días');
  });
  it('sin dato fiable devuelve vacío', () => {
    expect(updatedAgoText(0, now)).toBe('');
    expect(updatedAgoText(NaN, now)).toBe('');
    expect(updatedAgoText(now + 10 * 60000, now)).toBe('');
  });
});

describe('filterCategories', () => {
  const items = [{ label: 'Todos' }, { label: 'Favoritos' }, { label: 'Películas de acción' }, { label: 'Música' }, { label: 'Sin grupo' }];
  it('consulta vacía devuelve todo (misma referencia)', () => {
    expect(filterCategories(items, '')).toBe(items);
    expect(filterCategories(items, '   ')).toBe(items);
  });
  it('sin acentos ni mayúsculas', () => {
    expect(filterCategories(items, 'PELICULAS').map((x) => x.label)).toEqual(['Películas de acción']);
    expect(filterCategories(items, 'musica').map((x) => x.label)).toEqual(['Música']);
  });
  it('todos los términos y sin coincidencias', () => {
    expect(filterCategories(items, 'de accion').map((x) => x.label)).toEqual(['Películas de acción']);
    expect(filterCategories(items, 'zzz')).toEqual([]);
  });
});

describe('ahora / siguiente', () => {
  const t0 = new Date(2026, 11, 2, 21, 0).getTime();
  const nn = { now: prog('Telediario', t0, t0 + 60 * 60000), next: prog('El tiempo', t0 + 60 * 60000, t0 + 75 * 60000) };
  it('línea de fila', () => {
    expect(nowLineText(nn)).toBe('Ahora: Telediario');
    expect(nowLineText({ now: null, next: nn.next })).toBeNull();
  });
  it('progreso, horas y siguiente', () => {
    const info = describeNowNext(nn, t0 + 15 * 60000);
    expect(info.hasGuide).toBe(true);
    expect(info.pct).toBe(25);
    expect(info.nowRange).toBe('21:00–22:00');
    expect(info.nextTitle).toBe('El tiempo');
    expect(info.nextRange).toBe('22:00–22:15');
  });
  it('sin guía', () => {
    const info = describeNowNext({ now: null, next: null }, t0);
    expect(info.hasGuide).toBe(false);
    expect(info.pct).toBe(0);
    expect(info.nowTitle).toBe('');
  });
  it('el progreso se acota a 0-100', () => {
    expect(describeNowNext(nn, t0 - 10 * 60000).pct).toBe(0);
    expect(describeNowNext({ now: nn.now, next: null }, t0 + 200 * 60000).pct).toBe(100);
  });
});

describe('salto por número de canal', () => {
  it('appendDigit acumula, ignora lo no numérico y el cero inicial', () => {
    expect(appendDigit('', '1')).toBe('1');
    expect(appendDigit('1', '2')).toBe('12');
    expect(appendDigit('', '0')).toBe('');
    expect(appendDigit('10', '0')).toBe('100');
    expect(appendDigit('12', 'a')).toBe('12');
    expect(appendDigit('12', '')).toBe('12');
    expect(appendDigit('12', '34')).toBe('12');
  });
  it('máximo de 4 cifras', () => {
    expect(appendDigit('1234', '5')).toBe('1234');
  });
  it('channelIndexForNumber', () => {
    expect(channelIndexForNumber('1', 10)).toBe(0);
    expect(channelIndexForNumber('10', 10)).toBe(9);
    expect(channelIndexForNumber('11', 10)).toBe(-1);
    expect(channelIndexForNumber('', 10)).toBe(-1);
    expect(channelIndexForNumber('0', 10)).toBe(-1);
    expect(channelIndexForNumber('5', 0)).toBe(-1);
  });
  it('digitOfKey: tecla, keyCode y bloque numérico', () => {
    expect(digitOfKey({ key: '7' })).toBe('7');
    expect(digitOfKey({ key: 'a' })).toBeNull();
    expect(digitOfKey({ key: 'Unidentified', keyCode: 51 })).toBe('3');
    expect(digitOfKey({ keyCode: 100 })).toBe('4');
    expect(digitOfKey({ key: 'Enter', keyCode: 13 })).toBeNull();
  });
});
