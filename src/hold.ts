/**
 * Pulsación corta o mantenida de OK. En la tele, mantener OK marca el favorito; por eso la pulsación corta actúa al
 * soltar la tecla y no al apretarla.
 */
export const HOLD_MS = 600;

export interface Hold<T> {
  /** Tecla apretada. Las repeticiones automáticas del mando se ignoran. */
  down(target: T, repeat: boolean): void;
  /** Tecla soltada: si no se llegó a mantener, es una pulsación corta. */
  up(): void;
  cancel(): void;
}

export function createHold<T>(onTap: (target: T) => void, onHold: (target: T) => void): Hold<T> {
  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  let target: T | null = null;
  const cancel = (): void => {
    if (timer) clearTimeout(timer);
    timer = 0;
    target = null;
  };
  return {
    down(t, repeat) {
      if (repeat) return;
      cancel();
      target = t;
      timer = setTimeout(() => {
        cancel();
        onHold(t);
      }, HOLD_MS);
    },
    up() {
      if (!timer) return;
      const t = target as T;
      cancel();
      onTap(t);
    },
    cancel,
  };
}
