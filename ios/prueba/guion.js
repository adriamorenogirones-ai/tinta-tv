/* Solo para la prueba automática: se añade a la copia del simulador, nunca a la app que se instala. */
(function () {
  var S = 'http://__IP__:8000';
  function log(t) { return fetch(S, { method: 'POST', mode: 'no-cors', body: t }).catch(function () {}); }
  function z(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function vis(e) { return e.offsetParent !== null; }
  function btn(re) { return Array.from(document.querySelectorAll('button,a,[role=button],.row,.vod-item')).filter(function (b) { return vis(b) && re.test((b.innerText + ' ' + (b.getAttribute('aria-label') || '')).trim()); })[0]; }
  async function tap(re) { for (var i = 0; i < 40; i++) { var b = btn(re); if (b) { b.click(); await z(1200); return; } await z(250); } throw new Error('no encuentro ' + re + ' en: ' + document.body.innerText.slice(0, 500)); }
  async function giro(n, ancho) { for (var i = 0; i < 20; i++) { if ((innerWidth > innerHeight) === ancho) { await z(900); var v = document.querySelector('video'), r = v && v.getBoundingClientRect(); await log(n + ' OK ' + innerWidth + 'x' + innerHeight + (r ? ' video ' + Math.round(r.width) + 'x' + Math.round(r.height) : '')); return; } await z(250); } throw new Error(n + ' no gira: ' + innerWidth + 'x' + innerHeight); }
  async function plays(n) { for (var i = 0; i < 60; i++) { var v = document.querySelector('video'); if (v && v.currentTime > 2 && v.videoWidth > 0) { await log(n + ' OK t=' + v.currentTime.toFixed(1) + ' ' + v.videoWidth + 'x' + v.videoHeight + ' ' + (v.currentSrc || '').slice(0, 5)); return; } await z(500); } v = document.querySelector('video'); throw new Error(n + ' no arranca: ' + (v ? 'err=' + (v.error && v.error.code) + ' rs=' + v.readyState : 'sin video') + ' ' + document.body.innerText.slice(0, 400)); }
  // Guía de mentira: una carrera en directo (portada) y un partido, para ver los logos en el inicio.
  function guia() {
    return new Promise(function (ok, mal) {
      indexedDB.open('canal').onsuccess = function (e) {
        var t = e.target.result.transaction(['channels', 'epg', 'epgMeta'], 'readwrite'), cs = t.objectStore('channels'), m = 60000, now = Date.now();
        cs.getAll().onsuccess = function (r) { r.target.result.slice(0, 3).forEach(function (c, i) { c.tvgId = 'p' + (i + 1); cs.put(c); }); };
        t.objectStore('epg').clear();
        [['p1', 'DIRECTO Carrera: GP de España · Fórmula 1', 'Automovilismo', -30], ['p2', 'DIRECTO Jornada 17: FC Barcelona - Real Sociedad · LaLiga EA Sports', 'Fútbol', 90], ['p3', 'DIRECTO Clasificación: GP de Italia · Fórmula 1', 'Automovilismo', 100], ['p3', 'DIRECTO Jornada 17: Girona - Valencia · LaLiga EA Sports', 'Fútbol', -300], ['p2', 'DIRECTO Jornada 17: Sevilla - Getafe · LaLiga EA Sports', 'Fútbol', 1440]].forEach(function (p) {
          t.objectStore('epg').add({ channelId: p[0], title: p[1], desc: 'Deportes,' + p[2], start: now + p[3] * m, stop: now + (p[3] + 120) * m });
        });
        t.objectStore('epgMeta').put({ updatedAt: now, source: 'prueba', channels: 3, programmes: 3, ids: ['p1', 'p2', 'p3'], auto: false }, 'meta');
        t.oncomplete = function () { var k = 'canal.settings.v1', s = JSON.parse(localStorage.getItem(k) || '{}'); s.sports = ['f1', 'laliga']; localStorage.setItem(k, JSON.stringify(s)); ok(); };
        t.onerror = mal;
      };
    });
  }
  window.onerror = function (m) { log('error js: ' + m); };
  document.addEventListener('securitypolicyviolation', function (e) { log('csp: ' + e.violatedDirective + ' ' + e.blockedURI); });
  (async function () {
    try {
      await z(2500);
      if (sessionStorage.fase2) {
        await z(2000); await log('portada: ' + (document.querySelector('.ev-hero') || document.body).innerText.replace(/\n/g, ' / ').slice(0, 200) + ' || ' + (document.querySelector('.home-lines') || document.body).innerText.replace(/\n/g, ' / ')); await log('foto:95-portada-claro'); await log('aspecto:dark'); await z(1500); await log('foto:96-portada-oscuro'); await log('aspecto:light'); await tap(/^Ver deportes$/); await log('deportes: ' + document.querySelector('.sp-days').innerText.replace(/\n/g, ' / ')); await log('foto:97-deportes');
        await log('fin OK'); return;
      }
      await log('inicio ' + location.origin + ' ' + innerWidth + 'x' + innerHeight + ' arriba=' + getComputedStyle(document.documentElement).getPropertyValue('--sat'));
      await log('foto:1-bienvenida');
      if (btn(/Añadir mi lista/)) {
        await tap(/Añadir mi lista/); await tap(/^Xtream/i);
        var ins = Array.from(document.querySelectorAll('input')).filter(function (i) { return vis(i) && i.type !== 'checkbox' && i.type !== 'file'; });
        await log('campos: ' + ins.map(function (i) { return i.placeholder + '(' + i.type + ')'; }).join(' | '));
        var pass = ins.findIndex(function (i) { return i.type === 'password'; });
        [[pass - 2, S], [pass - 1, 'prueba'], [pass, 'prueba']].forEach(function (x) { ins[x[0]].value = x[1]; ins[x[0]].dispatchEvent(new Event('input', { bubbles: true })); });
        await log('foto:2-anadir');
        await tap(/Importar desde Xtream/); await z(3000); await log('foto:3-importada');
        await tap(/Ver canales/);
      }
      if ('__SOLO__' === 'portada') { await guia(); sessionStorage.fase2 = 1; location.reload(); return; }
      await z(1500); await log('foto:4-inicio'); 
      if ('__SOLO__' !== 'serie') {
      await tap(/^En directo$/); await log('foto:4b-canales');
      await tap(/Canal 1/); await plays('directo'); await giro('directo horizontal', true); await log('foto:5-directo');
      await tap(/^(Cerrar reproductor|Cerrar)$/); await giro('vuelta vertical', false);
      await tap(/^Películas$/); await z(2500); await log('foto:6-peliculas');
      await tap(/Pelicula de prueba/); await z(1500); await log('foto:7-ficha');
      await tap(/^Ver/); await plays('pelicula'); await giro('pelicula horizontal', true); await log('foto:8-pelicula');
      await tap(/^Cerrar/); await giro('vuelta de pelicula', false); await log('foto:9-final'); await tap(/^(Volver|Atrás)$/);
      }
      await tap(/^Series$/); await z(1500);
      await tap(/Serie de prueba/); await z(1500); await log('foto:91-serie'); if (btn(/Quitar de/)) await tap(/Quitar de/); await tap(/Uno/); await plays('serie'); await giro('serie horizontal', true);
      var q = function (s) { return document.querySelector(s); }, v = q('video'), r = q('.vod-seek');
      var tr = window.tr = [], t0 = Date.now(), n = function (e) { tr.push(Math.round((Date.now() - t0) / 100) / 10 + 's ' + e.type + ' ' + v.currentTime.toFixed(1) + ' x' + v.playbackRate); };
      ['click', 'keydown'].forEach(function (e) { document.addEventListener(e, function (ev) { tr.push(e + ':' + (ev.target.getAttribute && ev.target.getAttribute('aria-label') || ev.target.className || ev.target.tagName)); }, true); });
      ['loadstart', 'loadedmetadata', 'seeking', 'seeked', 'playing', 'pause', 'waiting', 'timeupdate', 'ended', 'ratechange', 'error'].forEach(function (e) { v.addEventListener(e, n); });
      await tap(/Adelante 10/); await log('salto 10 s: t=' + Math.round(v.currentTime));
      r.value = 100; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); await z(900); await log('arrastrar al 10%: t=' + Math.round(v.currentTime));
      await tap(/Formato de imagen/); await log('foto:52-formato'); await tap(/^Llenar/); await log('llenar: ' + getComputedStyle(v).objectFit); await log('foto:53-llenar');
      await tap(/Capítulo siguiente/); await plays('capitulo 2'); await log('titulo: ' + q('.band-t').textContent); await log('foto:51-serie');
      await z(4500); await log('barra escondida sola: ' + q('.webvod').classList.contains('hide-ui')); v.click(); await z(300); await log('toque la enseña: ' + !q('.webvod').classList.contains('hide-ui'));
      await tap(/Formato de imagen/); await tap(/^Ajustar/);
      await tap(/^Cerrar$/); await giro('vuelta de serie', false); await tap(/^(Volver|Atrás)$/); await tap(/^Ajustes$/); await tap(/^Sistema$/); var de = document.documentElement; await log('tema: ' + de.className); await log('foto:92-claro'); await log('aspecto:dark'); await z(1500); await log('tema: ' + de.className); await log('foto:92-oscuro');
      await tap(/^Inicio$/); await log('foto:93-inicio'); await tap(/Elegir deportes/); await z(1500); await log('foto:94-deportes'); await log('aspecto:light'); await z(1000); await log('tema: ' + de.className);
      await log('traza ' + (window.tr || []).join(' | ')); await guia(); sessionStorage.fase2 = 1; location.reload();
    } catch (e) { await log('traza ' + (window.tr || []).join(' | ')); await log('foto:fallo'); await log('fin MAL ' + e.message); }
  })();
})();
