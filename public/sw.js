/*
 * Service worker de Tinta TV (hecho a mano, sin librerías).
 *
 * Qué cachea: SOLO el shell estático de la propia app (index.html, JS/CSS con hash, manifest e iconos), del mismo origen
 * y dentro de su scope. La lista exacta de ficheros y la versión las escribe el build (plugin `canal-sw` de
 * vite.config.ts) en los dos marcadores de abajo; sin build (copia de public/) quedan vacíos y el SW no precachea nada.
 *
 * Qué NO cachea jamás: peticiones de otro origen (streams, listas M3U, XMLTV, logos, proveedores), peticiones con
 * cabecera Range, métodos distintos de GET, ni nada con pinta de lista/stream/guía (por extensión, destino o Content-Type).
 *
 * Estrategias:
 *  - Navegación: index.html precacheado (cache-first, así el shell abre sin red); si no está, red.
 *  - Ficheros precacheados con hash (assets/*): cache-first (son inmutables).
 *  - Resto del propio origen y scope (manifest, iconos, etc.): stale-while-revalidate.
 *  - Actualización: un SW nuevo se instala en segundo plano y queda en espera; solo toma el control cuando la página
 *    se lo pide (SKIP_WAITING, ver src/sw-register.ts) o cuando se cierran todas las pestañas. Nunca recarga la página.
 */
'use strict';

var PRECACHE = /*__PRECACHE__*/[];
var VERSION = /*__VERSION__*/'sin-build';
var CACHE_PREFIX = 'canal-shell-';
var CACHE = CACHE_PREFIX + VERSION;
var SCOPE = self.registration.scope;
var INDEX_URL = new URL('index.html', SCOPE).href;

/** Extensiones que nunca se guardan (listas, streams, guías, descargas). */
var NEVER_EXT = /\.(m3u8?|ts|m4s|mp4|m4v|mkv|webm|aac|mp3|ogg|flv|mpd|xml|xmltv|gz|zip|txt|json|pls)$/i;
var NEVER_TYPE = /mpegurl|video\/|audio\/|octet-stream|xml|text\/plain|json|gzip|zip/i;
var OK_DEST = { document: 1, script: 1, style: 1, image: 1, font: 1, manifest: 1 };

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return Promise.all(
        PRECACHE.map(function (path) {
          var url = new URL(path, SCOPE).href;
          return fetch(new Request(url, { cache: 'reload' })).then(function (res) {
            if (!res.ok) throw new Error('precache ' + path + ' -> ' + res.status);
            return cache.put(url, res);
          });
        }),
      );
    }),
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches
      .keys()
      .then(function (keys) {
        return Promise.all(
          keys
            .filter(function (k) {
              return k.indexOf(CACHE_PREFIX) === 0 && k !== CACHE;
            })
            .map(function (k) {
              return caches.delete(k);
            }),
        );
      })
      .then(function () {
        return self.clients.claim();
      }),
  );
});

self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function cacheable(req, url) {
  if (req.method !== 'GET') return false;
  if (req.headers.has('range')) return false;
  if (url.origin !== self.location.origin) return false;
  if (url.href.indexOf(SCOPE) !== 0) return false;
  if (NEVER_EXT.test(url.pathname)) return false;
  if (!OK_DEST[req.destination || '']) return false;
  return true;
}

function storable(res) {
  if (!res || res.status !== 200 || res.type !== 'basic') return false;
  if (res.headers.has('content-range')) return false;
  var ct = res.headers.get('content-type') || '';
  return !NEVER_TYPE.test(ct) || /manifest\+json|application\/manifest/i.test(ct);
}

function inPrecache(url) {
  for (var i = 0; i < PRECACHE.length; i++) {
    if (new URL(PRECACHE[i], SCOPE).href === url.href) return true;
  }
  return false;
}

function staleWhileRevalidate(req) {
  return caches.open(CACHE).then(function (cache) {
    return cache.match(req).then(function (hit) {
      var net = fetch(req)
        .then(function (res) {
          if (storable(res)) cache.put(req, res.clone());
          return res;
        })
        .catch(function () {
          return hit || Response.error();
        });
      return hit || net;
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  var url = new URL(req.url);

  if (req.mode === 'navigate') {
    if (req.method !== 'GET' || url.origin !== self.location.origin || url.href.indexOf(SCOPE) !== 0) return;
    if (NEVER_EXT.test(url.pathname)) return;
    event.respondWith(
      caches.open(CACHE).then(function (cache) {
        return cache.match(INDEX_URL).then(function (hit) {
          return hit || fetch(req);
        });
      }),
    );
    return;
  }

  if (!cacheable(req, url)) return;

  if (inPrecache(url) && url.pathname.indexOf('/assets/') >= 0) {
    event.respondWith(
      caches.open(CACHE).then(function (cache) {
        return cache.match(req).then(function (hit) {
          if (hit) return hit;
          return fetch(req).then(function (res) {
            if (storable(res)) cache.put(req, res.clone());
            return res;
          });
        });
      }),
    );
    return;
  }

  event.respondWith(staleWhileRevalidate(req));
});
