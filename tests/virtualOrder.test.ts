import { describe, expect, it } from 'vitest';
import { syncChildOrder } from '../src/ui/virtualList';
import type { OrderNode, OrderParent } from '../src/ui/virtualList';

/** DOM mínimo: lista doblemente enlazada con insertBefore; cuenta cuántas veces se mueve cada nodo. */
class FakeNode implements OrderNode {
  parentNode: FakeParent | null = null;
  nextSibling: FakeNode | null = null;
  previousSibling: FakeNode | null = null;
  moved = 0;
  constructor(public id: number) {}
}
class FakeParent implements OrderParent {
  children: FakeNode[] = [];
  get firstChild(): FakeNode | null {
    return this.children[0] || null;
  }
  insertBefore(n: OrderNode, ref: OrderNode | null): OrderNode {
    const node = n as FakeNode;
    if (node.parentNode) node.parentNode.children.splice(node.parentNode.children.indexOf(node), 1);
    const at = ref ? this.children.indexOf(ref as FakeNode) : this.children.length;
    this.children.splice(at, 0, node);
    node.parentNode = this;
    node.moved++;
    this.relink();
    return node;
  }
  relink(): void {
    for (let i = 0; i < this.children.length; i++) {
      this.children[i].previousSibling = this.children[i - 1] || null;
      this.children[i].nextSibling = this.children[i + 1] || null;
    }
  }
}

function setup(domOrder: number[]): { parent: FakeParent; nodes: { [id: number]: FakeNode } } {
  const parent = new FakeParent();
  const nodes: { [id: number]: FakeNode } = {};
  for (const id of domOrder) {
    nodes[id] = new FakeNode(id);
    parent.children.push(nodes[id]);
    nodes[id].parentNode = parent;
  }
  parent.relink();
  return { parent, nodes };
}

describe('F7 · syncChildOrder deja el DOM en el orden visual', () => {
  it('slots reciclados fuera de orden (scroll hacia abajo) quedan ordenados con pocos movimientos', () => {
    // El nodo 0 se recicló como índice 5: está primero en el DOM pero es el último visualmente.
    const { parent, nodes } = setup([0, 1, 2, 3, 4]);
    const order = [nodes[1], nodes[2], nodes[3], nodes[4], nodes[0]];
    const moves = syncChildOrder(parent, order, -1);
    expect(parent.children.map((n) => n.id)).toEqual([1, 2, 3, 4, 0]);
    expect(moves).toBe(1);
  });
  it('scroll hacia arriba: el reciclado pasa al principio', () => {
    const { parent, nodes } = setup([0, 1, 2, 3]);
    const order = [nodes[3], nodes[0], nodes[1], nodes[2]];
    expect(syncChildOrder(parent, order, -1)).toBe(1);
    expect(parent.children.map((n) => n.id)).toEqual([3, 0, 1, 2]);
  });
  it('sin cambios: cero movimientos', () => {
    const { parent, nodes } = setup([0, 1, 2]);
    expect(syncChildOrder(parent, [nodes[0], nodes[1], nodes[2]], -1)).toBe(0);
  });
  it('nodos nuevos (recién sacados del pozo) se insertan en su sitio', () => {
    const { parent, nodes } = setup([0, 2]);
    const fresh = new FakeNode(1);
    syncChildOrder(parent, [nodes[0], fresh, nodes[2]], -1);
    expect(parent.children.map((n) => n.id)).toEqual([0, 1, 2]);
    expect(fresh.parentNode).toBe(parent);
  });
  it('el nodo con el foco (pivote) NO se mueve nunca: se recolocan los demás a su alrededor', () => {
    const { parent, nodes } = setup([0, 1, 2, 3, 4]);
    // Visualmente: 3 4 0 [1] 2 ; el pivote es el nodo 1.
    const order = [nodes[3], nodes[4], nodes[0], nodes[1], nodes[2]];
    syncChildOrder(parent, order, 3);
    expect(parent.children.map((n) => n.id)).toEqual([3, 4, 0, 1, 2]);
    expect(nodes[1].moved).toBe(0);
  });
  it('pivote fuera de la ventana (foco anclado a un índice lejano) también queda en su sitio', () => {
    const { parent, nodes } = setup([9, 1, 2, 3]);
    const order = [nodes[1], nodes[2], nodes[3], nodes[9]];
    syncChildOrder(parent, order, 3);
    expect(parent.children.map((n) => n.id)).toEqual([1, 2, 3, 9]);
    expect(nodes[9].moved).toBe(0);
  });
  it('permutaciones aleatorias con y sin pivote: siempre queda ordenado', () => {
    let seed = 12345;
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let t = 0; t < 200; t++) {
      const n = 1 + rnd(12);
      const ids: number[] = [];
      for (let i = 0; i < n; i++) ids.push(i);
      const dom = ids.slice();
      for (let i = dom.length - 1; i > 0; i--) {
        const j = rnd(i + 1);
        const x = dom[i];
        dom[i] = dom[j];
        dom[j] = x;
      }
      const { parent, nodes } = setup(dom);
      const pivot = rnd(3) === 0 ? -1 : rnd(n);
      syncChildOrder(parent, ids.map((i) => nodes[i]), pivot);
      expect(parent.children.map((x) => x.id)).toEqual(ids);
      if (pivot >= 0) expect(nodes[pivot].moved).toBe(0);
    }
  });
});
