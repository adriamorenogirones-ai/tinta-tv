/**
 * Cifrado del archivo de configuración remota (el del Gist) con una contraseña.
 *
 * Sobre JSON (versión "enc1"):
 *   { "tinta": "enc1", "kdf": "PBKDF2-SHA256", "iter": 120000, "salt": b64(16), "iv": b64(12), "data": b64(AES-GCM) }
 * - Clave: PBKDF2-SHA256 (contraseña UTF-8, sal aleatoria de 16 bytes, `iter` vueltas) → AES-GCM de 256 bits.
 * - Cada guardado usa sal e IV nuevos (el IV nunca se reutiliza con una misma clave: la sal cambia siempre).
 * - Los parámetros del sobre van como datos autenticados (AAD): si alguien cambia `iter` o `kdf`, GCM falla.
 * - WebCrypto (`crypto.subtle`): Chrome 49 (Fire OS 5) solo lo ofrece en contexto seguro (https o http://localhost, que
 *   es el origen de la app Android). Sin él, error claro.
 *
 * Los mensajes de error nunca incluyen la contraseña ni texto descifrado. Sin dependencias.
 */

export const ENC_FORMAT = 'enc1';
export const ENC_KDF = 'PBKDF2-SHA256';
/** Vueltas de PBKDF2 al cifrar: ~0,1 s en un ordenador; en una Fire TV Stick de primera generación, del orden de 1 s. */
export const PBKDF2_ITER = 120000;
export const MIN_ITER = 10000;
export const MAX_ITER = 600000;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 200;
/** Tamaño máximo del sobre en texto (el archivo remoto completo no puede pasar de 256 KB; ver remoteConfig.ts). */
export const MAX_ENVELOPE_CHARS = 262144;

export type CryptoErrorCode = 'unsupported' | 'format' | 'password' | 'size' | 'args';

export class CryptoBoxError extends Error {
  readonly code: CryptoErrorCode;
  constructor(code: CryptoErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'CryptoBoxError';
  }
}

export const MSG_NO_CRYPTO = 'Este navegador no permite cifrar aquí (hace falta una página https o la app instalada).';
export const MSG_BAD_PASSWORD = 'La contraseña no es correcta, o el archivo está dañado.';
export const MSG_BAD_FORMAT = 'El archivo cifrado no tiene un formato que esta versión entienda.';

export interface Envelope {
  tinta: typeof ENC_FORMAT;
  kdf: typeof ENC_KDF;
  iter: number;
  salt: string;
  iv: string;
  data: string;
}

/* ───────────────────────── UTF-8 y base64 sin depender de TextEncoder/btoa ───────────────────────── */

function utf8Encode(s: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d < 0xe000) {
        c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
        i++;
      }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}

function utf8Decode(b: Uint8Array): string {
  let s = '';
  let i = 0;
  while (i < b.length) {
    const c = b[i++];
    let cp: number;
    if (c < 0x80) cp = c;
    else if (c >= 0xc2 && c < 0xe0 && i < b.length) cp = ((c & 31) << 6) | (b[i++] & 63);
    else if (c >= 0xe0 && c < 0xf0 && i + 1 < b.length) {
      cp = ((c & 15) << 12) | ((b[i] & 63) << 6) | (b[i + 1] & 63);
      i += 2;
    } else if (c >= 0xf0 && c < 0xf5 && i + 2 < b.length) {
      cp = ((c & 7) << 18) | ((b[i] & 63) << 12) | ((b[i + 1] & 63) << 6) | (b[i + 2] & 63);
      i += 3;
    } else cp = 0xfffd;
    if (cp > 0xffff) {
      cp -= 0x10000;
      s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023));
    } else s += String.fromCharCode(cp);
  }
  return s;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToB64(b: Uint8Array): string {
  let out = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((i + 1 < b.length ? b[i + 1] : 0) << 8) | (i + 2 < b.length ? b[i + 2] : 0);
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63) + (i + 1 < b.length ? B64.charAt((n >> 6) & 63) : '=') + (i + 2 < b.length ? B64.charAt(n & 63) : '=');
  }
  return out;
}

/** null si no es base64 estándar válido. */
export function b64ToBytes(s: string): Uint8Array | null {
  if (typeof s !== 'string' || s.length === 0 || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  const pad = s.charAt(s.length - 1) === '=' ? (s.charAt(s.length - 2) === '=' ? 2 : 1) : 0;
  const out = new Uint8Array((s.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const a = B64.indexOf(s.charAt(i));
    const b = B64.indexOf(s.charAt(i + 1));
    const c = s.charAt(i + 2) === '=' ? 0 : B64.indexOf(s.charAt(i + 2));
    const d = s.charAt(i + 3) === '=' ? 0 : B64.indexOf(s.charAt(i + 3));
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/* ───────────────────────── WebCrypto ───────────────────────── */

interface CryptoLike {
  subtle?: SubtleCrypto;
  webkitSubtle?: SubtleCrypto;
  getRandomValues<T extends ArrayBufferView | null>(a: T): T;
}

function getCrypto(): { c: CryptoLike; s: SubtleCrypto } {
  const g = (typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : {}) as { crypto?: CryptoLike; msCrypto?: CryptoLike };
  const c = g.crypto || g.msCrypto;
  const s = c ? c.subtle || c.webkitSubtle : undefined;
  if (!c || !s || typeof c.getRandomValues !== 'function') throw new CryptoBoxError('unsupported', MSG_NO_CRYPTO);
  return { c, s };
}

/** true si este navegador puede cifrar y descifrar. */
export function cryptoAvailable(): boolean {
  try {
    getCrypto();
    return true;
  } catch (_e) {
    return false;
  }
}

function bs(u: Uint8Array): BufferSource {
  return u as unknown as BufferSource;
}

function aadFor(iter: number): Uint8Array {
  return utf8Encode(ENC_FORMAT + '|' + ENC_KDF + '|' + iter);
}

/* Caché de UNA clave derivada por sesión (solo memoria): reintentar o comprobar de nuevo no repite las vueltas. */
let cache: { password: string; salt: string; iter: number; key: CryptoKey } | null = null;

export function clearKeyCache(): void {
  cache = null;
}

function deriveKey(s: SubtleCrypto, password: string, salt: Uint8Array, saltB64: string, iter: number): Promise<CryptoKey> {
  if (cache && cache.password === password && cache.salt === saltB64 && cache.iter === iter) return Promise.resolve(cache.key);
  return s
    .importKey('raw', bs(utf8Encode(password)), { name: 'PBKDF2' }, false, ['deriveKey'])
    .then((base) => s.deriveKey({ name: 'PBKDF2', salt: bs(salt), iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']))
    .then((key) => {
      cache = { password, salt: saltB64, iter, key };
      return key;
    });
}

function checkPassword(password: string): void {
  if (typeof password !== 'string' || password.length === 0) throw new CryptoBoxError('args', 'Escribe la contraseña del archivo.');
  if (password.length > MAX_PASSWORD_LENGTH) throw new CryptoBoxError('args', 'La contraseña es demasiado larga (máximo ' + MAX_PASSWORD_LENGTH + ' caracteres).');
}

/** Cifra el texto y devuelve el sobre JSON (texto). `iter` solo se cambia en pruebas. */
export function encryptText(plain: string, password: string, iter: number = PBKDF2_ITER): Promise<string> {
  try {
    checkPassword(password);
    if (typeof plain !== 'string') throw new CryptoBoxError('args', 'No hay nada que cifrar.');
    if (!(iter >= MIN_ITER && iter <= MAX_ITER && Math.floor(iter) === iter)) throw new CryptoBoxError('args', 'Número de vueltas no válido.');
    const { c, s } = getCrypto();
    const salt = new Uint8Array(SALT_BYTES);
    const iv = new Uint8Array(IV_BYTES);
    c.getRandomValues(salt);
    c.getRandomValues(iv);
    const saltB64 = bytesToB64(salt);
    return deriveKey(s, password, salt, saltB64, iter)
      .then((key) => s.encrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(aadFor(iter)), tagLength: 128 }, key, bs(utf8Encode(plain))))
      .then((buf) => {
        const env: Envelope = { tinta: ENC_FORMAT, kdf: ENC_KDF, iter, salt: saltB64, iv: bytesToB64(iv), data: bytesToB64(new Uint8Array(buf)) };
        const text = JSON.stringify(env, null, 2) + '\n';
        if (text.length > MAX_ENVELOPE_CHARS) throw new CryptoBoxError('size', 'El archivo cifrado es demasiado grande (máximo ' + Math.round(MAX_ENVELOPE_CHARS / 1024) + ' KB).');
        return text;
      })
      .then(undefined, (e: unknown) => {
        if (e instanceof CryptoBoxError) throw e;
        throw new CryptoBoxError('unsupported', 'No se ha podido cifrar el archivo en este navegador.');
      });
  } catch (e) {
    return Promise.reject(e);
  }
}

function own(o: { [k: string]: unknown }, k: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
}

/** true si el texto parece un sobre cifrado (barato: no valida el contenido). */
export function isEncryptedText(text: string): boolean {
  if (typeof text !== 'string' || text.length > MAX_ENVELOPE_CHARS * 2) return false;
  const t = text.replace(/^﻿/, '').trim();
  if (t.charAt(0) !== '{' || t.indexOf('"tinta"') < 0) return false;
  try {
    const o = JSON.parse(t) as unknown;
    return typeof o === 'object' && o !== null && !Array.isArray(o) && typeof own(o as { [k: string]: unknown }, 'tinta') === 'string';
  } catch (_e) {
    return false;
  }
}

export interface ParsedEnvelope {
  iter: number;
  salt: Uint8Array;
  saltB64: string;
  iv: Uint8Array;
  data: Uint8Array;
}

/** Valida estrictamente el sobre. Lanza CryptoBoxError('format'|'size'). */
export function parseEnvelope(text: string): ParsedEnvelope {
  if (typeof text !== 'string' || text.length === 0) throw new CryptoBoxError('format', MSG_BAD_FORMAT);
  if (text.length > MAX_ENVELOPE_CHARS) throw new CryptoBoxError('size', 'El archivo cifrado es demasiado grande.');
  let o: unknown;
  try {
    o = JSON.parse(text.replace(/^﻿/, '').trim());
  } catch (_e) {
    throw new CryptoBoxError('format', MSG_BAD_FORMAT);
  }
  if (typeof o !== 'object' || o === null || Array.isArray(o)) throw new CryptoBoxError('format', MSG_BAD_FORMAT);
  const r = o as { [k: string]: unknown };
  if (own(r, 'tinta') !== ENC_FORMAT || own(r, 'kdf') !== ENC_KDF) throw new CryptoBoxError('format', MSG_BAD_FORMAT);
  const iter = own(r, 'iter');
  if (typeof iter !== 'number' || Math.floor(iter) !== iter || iter < MIN_ITER || iter > MAX_ITER) throw new CryptoBoxError('format', MSG_BAD_FORMAT);
  const saltB64 = own(r, 'salt');
  const salt = typeof saltB64 === 'string' ? b64ToBytes(saltB64) : null;
  const ivB = own(r, 'iv');
  const iv = typeof ivB === 'string' ? b64ToBytes(ivB) : null;
  const dataB = own(r, 'data');
  const data = typeof dataB === 'string' ? b64ToBytes(dataB) : null;
  if (!salt || salt.length !== SALT_BYTES || !iv || iv.length !== IV_BYTES || !data || data.length < 16) throw new CryptoBoxError('format', MSG_BAD_FORMAT);
  return { iter, salt, saltB64: saltB64 as string, iv, data };
}

/** Descifra el sobre. Contraseña incorrecta o datos manipulados → CryptoBoxError('password'). */
export function decryptText(text: string, password: string): Promise<string> {
  try {
    checkPassword(password);
    const env = parseEnvelope(text);
    const { s } = getCrypto();
    return deriveKey(s, password, env.salt, env.saltB64, env.iter)
      .then((key) => s.decrypt({ name: 'AES-GCM', iv: bs(env.iv), additionalData: bs(aadFor(env.iter)), tagLength: 128 }, key, bs(env.data)))
      .then(
        (buf) => utf8Decode(new Uint8Array(buf)),
        () => {
          throw new CryptoBoxError('password', MSG_BAD_PASSWORD);
        },
      );
  } catch (e) {
    return Promise.reject(e);
  }
}
