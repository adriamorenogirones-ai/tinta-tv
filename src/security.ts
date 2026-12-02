/**
 * Utilidades de seguridad (U1). Lo puro (sin DOM) está cubierto por tests/security.test.ts.
 *
 * - hasXmlEntityDecl: rechaza XML con `<!ENTITY` antes de DOMParser (defensa frente a "billion laughs"/XXE;
 *   XMLTV legítimo solo lleva `<!DOCTYPE tv SYSTEM "xmltv.dtd">`, sin declarar entidades).
 * - redactUrl / redactUrlsInText: quitan usuario, contraseña y tokens de una URL antes de mostrarla en mensajes.
 * - guardAgainstFraming: la CSP por <meta> no admite frame-ancestors; esto evita que otra web incruste Tinta TV (clickjacking).
 */

const SECRET_KEYS = /^(?:username|user|password|pass|pwd|token|key|apikey|api_key|auth|secret|sig|signature|access_token)$/i;

/** true si el XML declara entidades (`<!ENTITY`), también con mayúsculas/minúsculas raras o dentro de un DOCTYPE interno. */
export function hasXmlEntityDecl(xml: string): boolean {
  return /<!\s*ENTITY/i.test(xml);
}

/**
 * URL http(s) sin credenciales: elimina `usuario:clave@`, enmascara los valores de parámetros sensibles
 * (username, password, token…) y las dos partes de una ruta Xtream `/live/usuario/clave/id`.
 * Si no es una URL http(s) reconocible la devuelve igual.
 */
export function redactUrl(url: string): string {
  const m = /^(https?:\/\/)([^\/?#\s]*)([^?#\s]*)(\?[^#\s]*)?(#\S*)?$/i.exec(url);
  if (!m) return url;
  let host = m[2];
  const at = host.lastIndexOf('@');
  if (at >= 0) host = host.slice(at + 1);
  let path = m[3] || '';
  path = path.replace(/^(\/(?:live|movie|series)?\/?)([^\/]+)\/([^\/]+)\/(\d+(?:\.[A-Za-z0-9]{1,5})?)$/i, (_all, pre: string, _u: string, _p: string, id: string) => pre + '***/***/' + id);
  let query = '';
  if (m[4]) {
    const parts = m[4].slice(1).split('&');
    for (let i = 0; i < parts.length; i++) {
      const eq = parts[i].indexOf('=');
      if (eq > 0 && SECRET_KEYS.test(parts[i].slice(0, eq))) parts[i] = parts[i].slice(0, eq) + '=***';
    }
    query = '?' + parts.join('&');
  }
  return m[1] + host + path + query + (m[5] || '');
}

/** Aplica redactUrl a cada URL http(s) que aparezca dentro de un texto libre (toasts, errores). */
export function redactUrlsInText(text: string): string {
  if (typeof text !== 'string' || text.indexOf('://') < 0) return text;
  return text.replace(/https?:\/\/[^\s"'<>]+/gi, (u) => redactUrl(u));
}

/** Enmascara un secreto para mostrarlo: "••••" (nunca revela longitud real). */
export function maskSecret(s: string): string {
  return s ? '••••••' : '';
}

/** true si la página está dentro de un iframe (de otro origen o no). */
export function isFramed(): boolean {
  try {
    return typeof window !== 'undefined' && window.top !== window.self;
  } catch (_e) {
    return true;
  }
}

/**
 * Anti-clickjacking sin cabeceras: si la app se carga en un iframe, intenta salir a la ventana superior y, si el
 * navegador no lo permite (sandbox), oculta la interfaz para que nada pueda pulsarse a ciegas.
 */
export function guardAgainstFraming(): void {
  if (!isFramed()) return;
  try {
    (window.top as Window).location.href = window.self.location.href;
  } catch (_e) {
    /* bloqueado: se oculta */
  }
  try {
    document.documentElement.style.display = 'none';
  } catch (_e) {
    /* sin DOM */
  }
}
