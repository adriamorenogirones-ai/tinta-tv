/**
 * U6 · Identificador de aparato.
 *
 * Cada instalación de Tinta TV tiene un identificador corto y fácil de dictar ("K7QD-M2XP"): 8 caracteres de un alfabeto
 * sin ambigüedades (sin 0/O, 1/I/L) y un nombre editable ("Fire TV salón"). Sirve para dirigir enlaces/QR y
 * configuración remota a UN aparato concreto. No es un secreto ni una credencial: solo una dirección.
 *
 * Persistencia triple e independiente (en el APK; en web son dos): almacén nativo (SharedPreferences, compartido entre la web
 * publicada y la copia instalada del APK), localStorage e IndexedDB (base propia `canal-device`, aparte de la de listas, para
 * no tocar su esquema). Si el navegador borra una de las dos, se recupera desde la otra al arrancar. "Borrar todos los
 * datos" NO cambia el identificador (es la dirección del aparato; para cambiarla está "Regenerar").
 *
 * Aquí hay lógica pura (generar, normalizar, resolver entre almacenes) apta para vitest y los almacenes del navegador,
 * que solo se tocan al llamarlos (importar este módulo no tiene efectos).
 */

import { nativeDeviceAvailable, nativeDeviceStore } from './shell';

/** Sin 0, 1, I, L, O: 31 símbolos. Con 8 posiciones hay ~8,5 × 10^11 combinaciones. */
export const ID_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ID_LENGTH = 8;
export const WILDCARD_TARGET = '*';
export const DEFAULT_DEVICE_NAME = 'Mi aparato';
export const MAX_DEVICE_NAME = 40;

export interface DeviceRecord {
  /** Con guion: "K7QD-M2XP". */
  id: string;
  name: string;
  createdAt: number;
  /** true si se generó con Math.random porque el navegador no tiene crypto.getRandomValues. */
  weak?: boolean;
}

/* ───────────────────────── Identificador: formato y generación ───────────────────────── */

/** Texto con los 8 caracteres → "XXXX-XXXX"; null si no es un identificador válido. Tolera minúsculas, espacios y guiones. */
export function formatDeviceId(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 40) return null;
  const t = raw.toUpperCase().replace(/[\s\-_.]/g, '');
  if (t.length !== ID_LENGTH) return null;
  for (let i = 0; i < t.length; i++) if (ID_ALPHABET.indexOf(t.charAt(i)) < 0) return null;
  return t.slice(0, 4) + '-' + t.slice(4);
}

export function isDeviceId(raw: unknown): boolean {
  return formatDeviceId(raw) !== null;
}

/** Destino de un enlace: un identificador válido (formateado), "*" o null. */
export function normalizeTarget(raw: unknown): string | null {
  if (typeof raw === 'string' && raw.trim() === WILDCARD_TARGET) return WILDCARD_TARGET;
  return formatDeviceId(typeof raw === 'string' ? raw.trim() : raw);
}

/** Fuente de bytes aleatorios; null si no hay una segura. */
export type ByteSource = (n: number) => number[] | null;

export const secureBytes: ByteSource = (n) => {
  try {
    const c = (typeof crypto !== 'undefined' ? crypto : (typeof window !== 'undefined' ? (window as unknown as { msCrypto?: Crypto }).msCrypto : undefined)) as Crypto | undefined;
    if (!c || typeof c.getRandomValues !== 'function') return null;
    const buf = new Uint8Array(n);
    c.getRandomValues(buf);
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(buf[i]);
    return out;
  } catch (_e) {
    return null;
  }
};

export interface GeneratedId {
  id: string;
  /** false si se usó el respaldo Math.random (sin crypto). */
  secure: boolean;
}

/**
 * Genera un identificador. Muestreo con rechazo (sin sesgo): solo se aceptan bytes < 248 (= 31 × 8).
 * Respaldo declarado: si no hay crypto.getRandomValues se usa Math.random (peor entropía, suficiente para una
 * dirección que no es secreta; el aparato lo anota en su registro como `weak`).
 */
export function generateDeviceId(source: ByteSource = secureBytes): GeneratedId {
  const n = ID_ALPHABET.length;
  const limit = 256 - (256 % n);
  let secure = true;
  let chars = '';
  let guard = 0;
  while (chars.length < ID_LENGTH && guard++ < 50) {
    let bytes = source(16);
    if (!bytes) {
      secure = false;
      bytes = [];
      for (let i = 0; i < 16; i++) bytes.push(Math.floor(Math.random() * 256));
    }
    for (let i = 0; i < bytes.length && chars.length < ID_LENGTH; i++) {
      const b = bytes[i] & 255;
      if (b < limit) chars += ID_ALPHABET.charAt(b % n);
    }
  }
  while (chars.length < ID_LENGTH) chars += ID_ALPHABET.charAt(Math.floor(Math.random() * n));
  return { id: chars.slice(0, 4) + '-' + chars.slice(4), secure };
}

/* ───────────────────────── Nombre y registro ───────────────────────── */

// eslint-disable-next-line no-control-regex
const NAME_BAD = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** Nombre limpio: sin controles ni marcas bidireccionales, espacios colapsados, hasta 40 caracteres; vacío → por defecto. */
export function sanitizeDeviceName(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_DEVICE_NAME;
  let s = raw.replace(NAME_BAD, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > MAX_DEVICE_NAME) s = s.slice(0, MAX_DEVICE_NAME).trim();
  return s === '' ? DEFAULT_DEVICE_NAME : s;
}

/** Registro guardado → DeviceRecord válido, o null (cualquier cosa que no sea un objeto con id válido). */
export function sanitizeDeviceRecord(raw: unknown): DeviceRecord | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as { [k: string]: unknown };
  const id = formatDeviceId(r.id);
  if (!id) return null;
  const created = typeof r.createdAt === 'number' && isFinite(r.createdAt) && r.createdAt > 0 ? Math.floor(r.createdAt) : 0;
  const out: DeviceRecord = { id, name: sanitizeDeviceName(r.name), createdAt: created };
  if (r.weak === true) out.weak = true;
  return out;
}

/** Texto para mostrar: «K7QD-M2XP» o «Fire TV salón (K7QD-M2XP)». */
export function describeDevice(d: { id: string; name: string }): string {
  return d.name && d.name !== DEFAULT_DEVICE_NAME ? d.name + ' (' + d.id + ')' : d.id;
}

/* ───────────────────────── Gestor con almacenes intercambiables ───────────────────────── */

export interface DeviceStore {
  /** Valor guardado (sin validar) o null. Nunca debe rechazar: ante un fallo, null. */
  read(): Promise<unknown>;
  write(rec: DeviceRecord): Promise<void>;
}

export interface DeviceManager {
  /** Lee los almacenes, repara los que falten y, si no hay nada válido, genera el identificador. */
  load(): Promise<DeviceRecord>;
  get(): DeviceRecord | null;
  rename(name: string): Promise<DeviceRecord>;
  regenerate(): Promise<DeviceRecord>;
  subscribe(fn: (d: DeviceRecord) => void): () => void;
}

function safeRead(s: DeviceStore): Promise<unknown> {
  try {
    return s.read().then(
      (v) => v,
      () => null,
    );
  } catch (_e) {
    return Promise.resolve(null);
  }
}

function safeWrite(s: DeviceStore, rec: DeviceRecord): Promise<void> {
  try {
    return s.write(rec).then(
      () => undefined,
      () => undefined,
    );
  } catch (_e) {
    return Promise.resolve();
  }
}

/**
 * `stores[0]` manda (el nativo en el APK, localStorage en web); el resto son copias de respaldo. Si el primero está vacío o dañado se recupera
 * del primero que tenga un registro válido y se reescriben todos.
 */
export function createDeviceManager(stores: DeviceStore[], gen: () => GeneratedId = generateDeviceId, now: () => number = Date.now): DeviceManager {
  let current: DeviceRecord | null = null;
  let loading: Promise<DeviceRecord> | null = null;
  const listeners: Array<(d: DeviceRecord) => void> = [];

  const writeAll = (rec: DeviceRecord): Promise<void> => Promise.all(stores.map((s) => safeWrite(s, rec))).then(() => undefined);
  const emit = (): void => {
    const copy = listeners.slice();
    for (let i = 0; i < copy.length; i++) {
      try {
        if (current) copy[i](current);
      } catch (_e) {
        /* un suscriptor roto no afecta a los demás */
      }
    }
  };

  function fresh(): DeviceRecord {
    const g = gen();
    const rec: DeviceRecord = { id: g.id, name: DEFAULT_DEVICE_NAME, createdAt: now() };
    if (!g.secure) rec.weak = true;
    return rec;
  }

  return {
    load(): Promise<DeviceRecord> {
      if (current) return Promise.resolve(current);
      if (loading) return loading;
      loading = Promise.all(stores.map(safeRead)).then((vals) => {
        let found: DeviceRecord | null = null;
        for (let i = 0; i < vals.length && !found; i++) found = sanitizeDeviceRecord(vals[i]);
        const rec = found || fresh();
        current = rec;
        // Reescribe solo si algún almacén no coincide con el registro vigente.
        let dirty = false;
        for (let i = 0; i < vals.length; i++) {
          const v = sanitizeDeviceRecord(vals[i]);
          if (!v || v.id !== rec.id || v.name !== rec.name) dirty = true;
        }
        const done = dirty ? writeAll(rec) : Promise.resolve();
        return done.then(() => {
          loading = null;
          emit();
          return rec;
        });
      });
      return loading;
    },
    get: () => current,
    rename(name: string): Promise<DeviceRecord> {
      return this.load().then((cur) => {
        const rec: DeviceRecord = { ...cur, name: sanitizeDeviceName(name) };
        current = rec;
        return writeAll(rec).then(() => {
          emit();
          return rec;
        });
      });
    },
    regenerate(): Promise<DeviceRecord> {
      return this.load().then((cur) => {
        let rec = fresh();
        for (let i = 0; i < 5 && rec.id === cur.id; i++) rec = fresh();
        rec.name = cur.name;
        current = rec;
        return writeAll(rec).then(() => {
          emit();
          return rec;
        });
      });
    },
    subscribe(fn: (d: DeviceRecord) => void): () => void {
      listeners.push(fn);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
  };
}

/* ───────────────────────── Almacenes del navegador ───────────────────────── */

export const DEVICE_LS_KEY = 'canal.device.v1';
const IDB_NAME = 'canal-device';
const IDB_STORE = 'kv';
const IDB_KEY = 'device';

export const localStorageStore: DeviceStore = {
  read(): Promise<unknown> {
    try {
      const t = localStorage.getItem(DEVICE_LS_KEY);
      return Promise.resolve(t === null ? null : JSON.parse(t));
    } catch (_e) {
      return Promise.resolve(null);
    }
  },
  write(rec: DeviceRecord): Promise<void> {
    try {
      localStorage.setItem(DEVICE_LS_KEY, JSON.stringify(rec));
    } catch (_e) {
      /* modo privado o cuota llena: queda el otro almacén */
    }
    return Promise.resolve();
  },
};

function openIdb(): Promise<IDBDatabase | null> {
  return new Promise<IDBDatabase | null>((resolve) => {
    try {
      if (typeof indexedDB === 'undefined' || !indexedDB) {
        resolve(null);
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          req.result.createObjectStore(IDB_STORE);
        } catch (_e) {
          /* ya existe */
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch (_e) {
      resolve(null);
    }
  });
}

export const indexedDbStore: DeviceStore = {
  read(): Promise<unknown> {
    return openIdb().then((db) => {
      if (!db) return null;
      return new Promise<unknown>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const rq = tx.objectStore(IDB_STORE).get(IDB_KEY);
          rq.onsuccess = () => {
            db.close();
            resolve(rq.result === undefined ? null : rq.result);
          };
          rq.onerror = () => {
            db.close();
            resolve(null);
          };
        } catch (_e) {
          resolve(null);
        }
      });
    });
  },
  write(rec: DeviceRecord): Promise<void> {
    return openIdb().then((db) => {
      if (!db) return;
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(rec, IDB_KEY);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            resolve();
          };
        } catch (_e) {
          resolve();
        }
      });
    });
  },
};

let manager: DeviceManager | null = null;

function mgr(): DeviceManager {
  if (!manager) {
    // En el APK, el almacén nativo (SharedPreferences) va primero y manda: es el mismo para la web publicada y para la
    // copia instalada (orígenes distintos, cada uno con su localStorage/IndexedDB). Ver shell.ts.
    manager = createDeviceManager(nativeDeviceAvailable() ? [nativeDeviceStore, localStorageStore, indexedDbStore] : [localStorageStore, indexedDbStore]);
  }
  return manager;
}

/** Carga (y si hace falta crea) el identificador de este aparato. Llamar al arrancar. */
export function ensureDevice(): Promise<DeviceRecord> {
  return mgr().load();
}

/** Registro ya cargado, o null si `ensureDevice` aún no ha terminado. */
export function getDeviceNow(): DeviceRecord | null {
  return mgr().get();
}

export function renameDevice(name: string): Promise<DeviceRecord> {
  return mgr().rename(name);
}

export function regenerateDevice(): Promise<DeviceRecord> {
  return mgr().regenerate();
}

export function subscribeDevice(fn: (d: DeviceRecord) => void): () => void {
  return mgr().subscribe(fn);
}
