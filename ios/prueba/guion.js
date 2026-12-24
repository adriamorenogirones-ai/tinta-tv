/* Solo para la prueba automática: se añade a la copia del simulador, nunca a la app que se instala. */
(function () {
  var S = 'http://__IP__:8000';
  function log(t) { return fetch(S, { method: 'POST', mode: 'no-cors', body: t }).catch(function () {}); }
  function z(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function vis(e) { return e.offsetParent !== null; }
  function btn(re) { return Array.from(document.querySelectorAll('button,a,[role=button],.row,.vod-item')).filter(function (b) { return vis(b) && re.test((b.innerText + ' ' + (b.getAttribute('aria-label') || '')).trim()); })[0]; }
  async function tap(re) { for (var i = 0; i < 40; i++) { var b = btn(re); if (b) { b.click(); await z(1200); return; } await z(250); } throw new Error('no encuentro ' + re + ' en: ' + document.body.innerText.slice(0, 500)); }
  async function plays(n) { for (var i = 0; i < 60; i++) { var v = document.querySelector('video'); if (v && v.currentTime > 2 && v.videoWidth > 0) { await log(n + ' OK t=' + v.currentTime.toFixed(1) + ' ' + v.videoWidth + 'x' + v.videoHeight + ' ' + (v.currentSrc || '').slice(0, 5)); return; } await z(500); } v = document.querySelector('video'); throw new Error(n + ' no arranca: ' + (v ? 'err=' + (v.error && v.error.code) + ' rs=' + v.readyState : 'sin video') + ' ' + document.body.innerText.slice(0, 400)); }
  window.onerror = function (m) { log('error js: ' + m); };
  document.addEventListener('securitypolicyviolation', function (e) { log('csp: ' + e.violatedDirective + ' ' + e.blockedURI); });
  (async function () {
    try {
      await z(2500);
      await log('inicio ' + location.origin + ' ' + innerWidth + 'x' + innerHeight + ' arriba=' + getComputedStyle(document.documentElement).getPropertyValue('--sat'));
      await log('foto:1-bienvenida');
      if (!btn(/Canal 1/)) {
        await tap(/Añadir mi lista/); await tap(/^Xtream/i);
        var ins = Array.from(document.querySelectorAll('input')).filter(function (i) { return vis(i) && i.type !== 'checkbox' && i.type !== 'file'; });
        await log('campos: ' + ins.map(function (i) { return i.placeholder + '(' + i.type + ')'; }).join(' | '));
        var pass = ins.findIndex(function (i) { return i.type === 'password'; });
        [[pass - 2, S], [pass - 1, 'prueba'], [pass, 'prueba']].forEach(function (x) { ins[x[0]].value = x[1]; ins[x[0]].dispatchEvent(new Event('input', { bubbles: true })); });
        await log('foto:2-anadir');
        await tap(/Importar desde Xtream/); await z(3000); await log('foto:3-importada');
        await tap(/Ver canales/);
      }
      await z(1500); await log('foto:4-canales');
      await tap(/Canal 1/); await plays('directo'); await log('foto:5-directo');
      await tap(/Cerrar|Volver|Atrás/); await z(1500);
      await tap(/Películas/); await z(2500); await log('foto:6-peliculas');
      await tap(/Pelicula de prueba/); await z(1500); await log('foto:7-ficha');
      await tap(/^Ver/); await plays('pelicula'); await log('foto:8-pelicula');
      await log('fin OK');
    } catch (e) { await log('foto:9-fallo'); await log('fin MAL ' + e.message); }
  })();
})();
