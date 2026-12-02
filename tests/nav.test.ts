import { describe, expect, it } from 'vitest';
import { backStackSize, caretAllowsNav, handleSystemBack, mapKey, pickNeighbor, pushBack, rankNeighbors } from '../src/nav';
import type { Dir, Rect } from '../src/nav';

const R = (left: number, top: number, w: number, h: number): Rect => ({ left, top, right: left + w, bottom: top + h });
const C = (id: string, rect: Rect): { id: string; rect: Rect } => ({ id, rect });

describe('mapKey', () => {
  it('traduce key estándar', () => {
    expect(mapKey({ key: 'ArrowUp' })).toBe('up');
    expect(mapKey({ key: 'ArrowDown' })).toBe('down');
    expect(mapKey({ key: 'ArrowLeft' })).toBe('left');
    expect(mapKey({ key: 'ArrowRight' })).toBe('right');
    expect(mapKey({ key: 'Up' })).toBe('up');
    expect(mapKey({ key: 'Enter' })).toBe('enter');
    expect(mapKey({ key: 'Escape' })).toBe('back');
    expect(mapKey({ key: 'Backspace' })).toBe('back');
    expect(mapKey({ key: 'GoBack' })).toBe('back');
    expect(mapKey({ key: 'BrowserBack' })).toBe('back');
    expect(mapKey({ key: 'MediaPlayPause' })).toBe('playpause');
    expect(mapKey({ key: 'MediaPlay' })).toBe('play');
    expect(mapKey({ key: 'MediaStop' })).toBe('stop');
    expect(mapKey({ key: 'MediaRewind' })).toBe('rewind');
    expect(mapKey({ key: 'MediaFastForward' })).toBe('ffwd');
    expect(mapKey({ key: 'ChannelUp' })).toBe('chup');
    expect(mapKey({ key: 'ChannelDown' })).toBe('chdown');
  });
  it('usa keyCode cuando key falta o no se reconoce', () => {
    expect(mapKey({ keyCode: 179 })).toBe('playpause');
    expect(mapKey({ key: 'Unidentified', keyCode: 166 })).toBe('chup');
    expect(mapKey({ key: '', keyCode: 167 })).toBe('chdown');
    expect(mapKey({ key: 'Unidentified', keyCode: 4 })).toBe('back');
    expect(mapKey({ keyCode: 37 })).toBe('left');
    expect(mapKey({ keyCode: 38 })).toBe('up');
    expect(mapKey({ keyCode: 39 })).toBe('right');
    expect(mapKey({ keyCode: 40 })).toBe('down');
    expect(mapKey({ keyCode: 13 })).toBe('enter');
    expect(mapKey({ keyCode: 27 })).toBe('back');
    expect(mapKey({ keyCode: 8 })).toBe('back');
    expect(mapKey({ keyCode: 126 })).toBe('play');
    expect(mapKey({ keyCode: 178 })).toBe('stop');
    expect(mapKey({ keyCode: 412 })).toBe('rewind');
    expect(mapKey({ keyCode: 417 })).toBe('ffwd');
    expect(mapKey({ which: 179 })).toBe('playpause');
  });
  it('las teclas imprimibles no se interpretan por keyCode', () => {
    expect(mapKey({ key: 'y', keyCode: 89 })).toBeNull();
    expect(mapKey({ key: 'z', keyCode: 90 })).toBeNull();
    expect(mapKey({ key: 'a', keyCode: 65 })).toBeNull();
    expect(mapKey({ key: ' ', keyCode: 32 })).toBeNull();
  });
  it('devuelve null para lo desconocido y no se rompe con claves de Object.prototype', () => {
    expect(mapKey({})).toBeNull();
    expect(mapKey({ key: 'F5', keyCode: 116 })).toBeNull();
    expect(mapKey({ key: 'constructor' })).toBeNull();
    expect(mapKey({ key: 'Tab', keyCode: 9 })).toBeNull();
  });
  it('key manda sobre keyCode', () => {
    expect(mapKey({ key: 'Enter', keyCode: 37 })).toBe('enter');
  });
});

describe('pickNeighbor', () => {
  // rejilla 3x3 de 100x50 con huecos de 20
  const grid: Array<{ id: string; rect: Rect }> = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) grid.push(C(r + ',' + c, R(c * 120, r * 70, 100, 50)));
  const at = (r: number, c: number) => grid[r * 3 + c];

  it('elige el vecino alineado en las cuatro direcciones', () => {
    expect(pickNeighbor(at(1, 1).rect, grid, 'up')!.id).toBe('0,1');
    expect(pickNeighbor(at(1, 1).rect, grid, 'down')!.id).toBe('2,1');
    expect(pickNeighbor(at(1, 1).rect, grid, 'left')!.id).toBe('1,0');
    expect(pickNeighbor(at(1, 1).rect, grid, 'right')!.id).toBe('1,2');
  });
  it('devuelve null en el borde', () => {
    expect(pickNeighbor(at(0, 0).rect, grid, 'up')).toBeNull();
    expect(pickNeighbor(at(0, 0).rect, grid, 'left')).toBeNull();
    expect(pickNeighbor(at(2, 2).rect, grid, 'down')).toBeNull();
    expect(pickNeighbor(at(2, 2).rect, grid, 'right')).toBeNull();
  });
  it('ignora el propio elemento y lo que queda detrás', () => {
    const self = C('self', R(0, 0, 100, 50));
    expect(pickNeighbor(self.rect, [self], 'right')).toBeNull();
    expect(pickNeighbor(R(500, 500, 10, 10), [C('a', R(0, 0, 10, 10))], 'down')).toBeNull();
  });
  it('prefiere el que solapa en el eje perpendicular aunque esté más lejos', () => {
    const cur = R(0, 0, 100, 40);
    const near = C('diag', R(110, 300, 100, 40)); // cerca en X pero no solapa en Y
    const far = C('aligned', R(600, 0, 100, 40));
    expect(pickNeighbor(cur, [near, far], 'right')!.id).toBe('aligned');
  });
  it('si ninguno solapa, usa el más cercano', () => {
    const cur = R(0, 0, 100, 40);
    const a = C('a', R(200, 300, 100, 40));
    const b = C('b', R(200, 100, 100, 40));
    expect(pickNeighbor(cur, [a, b], 'right')!.id).toBe('b');
  });
  it('entre varios alineados elige el más cercano en el eje principal', () => {
    const cur = R(0, 0, 100, 40);
    const a = C('a', R(300, 0, 100, 40));
    const b = C('b', R(150, 0, 100, 40));
    expect(pickNeighbor(cur, [a, b], 'right')!.id).toBe('b');
  });
  it('sidebar -> contenido: el elemento de la misma altura gana', () => {
    const side = [C('s0', R(0, 0, 200, 60)), C('s1', R(0, 70, 200, 60)), C('s2', R(0, 140, 200, 60))];
    const rows = [C('r0', R(240, 0, 800, 72)), C('r1', R(240, 80, 800, 72)), C('r2', R(240, 160, 800, 72))];
    expect(pickNeighbor(side[2].rect, side.concat(rows), 'right')!.id).toBe('r2');
    expect(pickNeighbor(rows[1].rect, side.concat(rows), 'left')!.id).toBe('s1');
  });
  it('rankNeighbors ordena y coincide con pickNeighbor', () => {
    const cur = R(0, 0, 100, 40);
    const cs = [C('c', R(500, 0, 100, 40)), C('a', R(120, 0, 100, 40)), C('b', R(260, 0, 100, 40))];
    const ranked = rankNeighbors(cur, cs, 'right');
    expect(ranked.map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(pickNeighbor(cur, cs, 'right')).toBe(ranked[0]);
    expect(rankNeighbors(cur, cs, 'left')).toEqual([]);
  });
});

describe('alcanzabilidad por flechas (BFS sobre un layout tipo app)', () => {
  const items: Array<{ id: string; rect: Rect }> = [];
  for (let i = 0; i < 6; i++) items.push(C('side' + i, R(0, i * 70, 220, 60)));
  for (let i = 0; i < 9; i++) items.push(C('shelf' + i, R(260 + i * 180, 0, 160, 100)));
  for (let i = 0; i < 12; i++) items.push(C('row' + i, R(260, 130 + i * 80, 900, 72)));
  items.push(C('input', R(1200, 130, 400, 56)));
  items.push(C('select', R(1200, 200, 400, 56)));
  items.push(C('range', R(1200, 270, 400, 30)));
  items.push(C('ok', R(1200, 320, 190, 56)));
  items.push(C('cancel', R(1410, 320, 190, 56)));
  items.push(C('ta', R(1200, 400, 400, 120)));
  items.push(C('lonely', R(1300, 900, 50, 50)));

  it('desde el primero se llega a todos', () => {
    const dirs: Dir[] = ['up', 'down', 'left', 'right'];
    const seen: { [id: string]: boolean } = { side0: true };
    const queue = [items[0]];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const d of dirs) {
        const n = pickNeighbor(cur.rect, items, d);
        if (n && !seen[n.id]) {
          seen[n.id] = true;
          queue.push(n);
        }
      }
    }
    const missing = items.filter((i) => !seen[i.id]).map((i) => i.id);
    expect(missing).toEqual([]);
  });
});

describe('caretAllowsNav', () => {
  it('campo vacío o sin cursor: navega siempre', () => {
    expect(caretAllowsNav('input', 'left', '', 0, 0)).toBe(true);
    expect(caretAllowsNav('input', 'right', '', 0, 0)).toBe(true);
    expect(caretAllowsNav('input', 'left', 'abc', null, null)).toBe(true);
  });
  it('input: izquierda/derecha solo en los extremos; arriba/abajo siempre', () => {
    expect(caretAllowsNav('input', 'left', 'hola', 2, 2)).toBe(false);
    expect(caretAllowsNav('input', 'left', 'hola', 0, 0)).toBe(true);
    expect(caretAllowsNav('input', 'right', 'hola', 2, 2)).toBe(false);
    expect(caretAllowsNav('input', 'right', 'hola', 4, 4)).toBe(true);
    expect(caretAllowsNav('input', 'up', 'hola', 2, 2)).toBe(true);
    expect(caretAllowsNav('input', 'down', 'hola', 2, 2)).toBe(true);
  });
  it('con selección activa la flecha la colapsa', () => {
    expect(caretAllowsNav('input', 'right', 'hola', 0, 4)).toBe(false);
    expect(caretAllowsNav('textarea', 'up', 'a\nb', 0, 3)).toBe(false);
  });
  it('textarea: arriba solo en la primera línea, abajo en la última', () => {
    const v = 'uno\ndos\ntres';
    expect(caretAllowsNav('textarea', 'up', v, 2, 2)).toBe(true);
    expect(caretAllowsNav('textarea', 'up', v, 5, 5)).toBe(false);
    expect(caretAllowsNav('textarea', 'down', v, 10, 10)).toBe(true);
    expect(caretAllowsNav('textarea', 'down', v, 5, 5)).toBe(false);
    expect(caretAllowsNav('textarea', 'up', '\nx', 0, 0)).toBe(true);
  });
});

describe('pila de atrás', () => {
  it('sin nada registrado ni startNav no consume', () => {
    expect(handleSystemBack()).toBe(false);
  });
  it('el último registrado va primero y se consume una vez', () => {
    const calls: string[] = [];
    pushBack(() => calls.push('a'));
    pushBack(() => calls.push('b'));
    expect(backStackSize()).toBe(2);
    expect(handleSystemBack()).toBe(true);
    expect(calls).toEqual(['b']);
    expect(handleSystemBack()).toBe(true);
    expect(calls).toEqual(['b', 'a']);
    expect(handleSystemBack()).toBe(false);
    expect(backStackSize()).toBe(0);
  });
  it('la función devuelta retira el handler', () => {
    const calls: string[] = [];
    const off = pushBack(() => calls.push('x'));
    off();
    expect(backStackSize()).toBe(0);
    expect(handleSystemBack()).toBe(false);
    expect(calls).toEqual([]);
  });
  it('un handler que lanza no rompe la pila', () => {
    const calls: string[] = [];
    pushBack(() => calls.push('ok'));
    pushBack(() => {
      throw new Error('x');
    });
    const orig = console.error;
    console.error = () => undefined;
    try {
      expect(handleSystemBack()).toBe(true);
    } finally {
      console.error = orig;
    }
    expect(handleSystemBack()).toBe(true);
    expect(calls).toEqual(['ok']);
  });
});
