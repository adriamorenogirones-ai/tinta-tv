/* Página de gestión de listas de Tinta TV (la sirve la propia tele en la red local).
   Sin dependencias ni scripts de terceros. Todo lo que viene del servidor se pinta con textContent. */
(function () {
  'use strict';

  var KIND = { url: 'URL', xtream: 'Xtream', file: 'Archivo', text: 'Texto pegado', demo: 'Demostración' };
  var working = false;
  var editing = null; // { mode: 'rename' | 'credentials', list: {...} }

  function $(id) {
    return document.getElementById(id);
  }

  function show(el, on) {
    if (on) el.removeAttribute('hidden');
    else el.setAttribute('hidden', '');
  }

  function msg(text, kind) {
    var el = $('msg');
    el.textContent = text || '';
    el.className = 'msg' + (kind ? ' ' + kind : '');
    show(el, !!text);
    if (text && el.scrollIntoView) {
      try {
        el.scrollIntoView({ block: 'nearest' });
      } catch (e) {
        /* nada */
      }
    }
  }

  function setBusy(on) {
    working = on;
    var btns = document.getElementsByTagName('button');
    for (var i = 0; i < btns.length; i++) btns[i].disabled = on;
  }

  function api(method, path, body) {
    var opts = { method: method, credentials: 'same-origin', cache: 'no-store', headers: { 'X-Canal': '1' } };
    if (method === 'POST') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body || {});
    }
    return fetch(path, opts).then(function (r) {
      return r.text().then(function (t) {
        var j = null;
        try {
          j = JSON.parse(t);
        } catch (e) {
          j = null;
        }
        return { status: r.status, json: j && typeof j === 'object' ? j : null };
      });
    });
  }

  function netError() {
    setBusy(false);
    msg('No se puede contactar con la tele. Comprueba que la gestión sigue activa y que el móvil está en la misma wifi.', 'err');
  }

  function showLogin(text) {
    show($('main'), false);
    show($('login'), true);
    $('pin').value = '';
    setBusy(false);
    msg(text || '', text ? 'err' : '');
    $('pin').focus();
  }

  function showMain() {
    show($('login'), false);
    show($('main'), true);
  }

  /* ───── Listas ───── */

  function button(label, cls, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (cls) b.className = cls;
    b.addEventListener('click', onClick);
    return b;
  }

  function renderLists(lists) {
    var ul = $('lists');
    while (ul.firstChild) ul.removeChild(ul.firstChild);
    var n = 0;
    if (Array.isArray(lists)) {
      for (var i = 0; i < lists.length; i++) {
        var l = lists[i];
        if (!l || typeof l.id !== 'string') continue;
        n++;
        ul.appendChild(renderRow(l));
      }
    }
    show($('empty'), n === 0);
    $('count').textContent = n === 1 ? '1 lista (máximo 10).' : n + ' listas (máximo 10).';
  }

  function renderRow(l) {
    var li = document.createElement('li');
    var name = document.createElement('div');
    name.className = 'lname';
    name.textContent = String(l.name);
    var meta = document.createElement('div');
    meta.className = 'lmeta';
    var kind = KIND[l.kind] || 'Lista';
    var ch = typeof l.channels === 'number' ? l.channels : 0;
    meta.textContent = kind + ' · ' + ch + (ch === 1 ? ' canal' : ' canales');
    var btns = document.createElement('div');
    btns.className = 'lbtns';
    btns.appendChild(button('Renombrar', '', function () { openEditor('rename', l); }));
    if (l.kind === 'xtream') btns.appendChild(button('Cambiar credenciales', '', function () { openEditor('credentials', l); }));
    btns.appendChild(button('Borrar', 'danger', function () { removeList(l); }));
    li.appendChild(name);
    li.appendChild(meta);
    li.appendChild(btns);
    return li;
  }

  function loadLists() {
    setBusy(true);
    msg('Cargando listas…', 'wait');
    return api('GET', '/api/lists').then(function (res) {
      setBusy(false);
      if (res.status === 401) return showLogin('');
      if (res.json && res.json.ok) {
        renderLists(res.json.lists);
        msg('', '');
      } else {
        msg((res.json && res.json.error) || 'No se han podido leer las listas.', 'err');
      }
    }, netError);
  }

  /* Respuesta de una operación que cambia algo */
  function afterChange(res, okText) {
    setBusy(false);
    if (res.status === 401) {
      showLogin('La sesión ha terminado. Escribe el PIN de nuevo.');
      return false;
    }
    if (res.json && res.json.ok) {
      if (res.json.lists) renderLists(res.json.lists);
      msg(res.json.message || okText, 'ok');
      return true;
    }
    msg((res.json && res.json.error) || 'No se ha podido completar la operación.', 'err');
    return false;
  }

  function post(path, body, okText, onOk) {
    if (working) return;
    setBusy(true);
    msg('Esperando a que aceptes el cambio en la tele…', 'wait');
    api('POST', path, body).then(function (res) {
      if (afterChange(res, okText) && onOk) onOk();
    }, netError);
  }

  function removeList(l) {
    if (working) return;
    if (!window.confirm('¿Borrar la lista «' + String(l.name) + '»? Tendrás que aceptarlo en la tele.')) return;
    closeEditor();
    post('/api/delete', { id: l.id }, 'Lista borrada.');
  }

  /* ───── Editor (renombrar / credenciales) ───── */

  function openEditor(mode, l) {
    editing = { mode: mode, list: l };
    $('editorTitle').textContent = (mode === 'rename' ? 'Renombrar «' : 'Credenciales de «') + String(l.name) + '»';
    show($('gName'), mode === 'rename');
    show($('gCred'), mode === 'credentials');
    $('eName').value = mode === 'rename' ? String(l.name) : '';
    $('eHost').value = '';
    $('eUser').value = '';
    $('ePass').value = '';
    $('editorOk').textContent = mode === 'rename' ? 'Guardar nombre' : 'Guardar credenciales';
    show($('editor'), true);
    var first = mode === 'rename' ? $('eName') : $('eHost');
    if (first.scrollIntoView) {
      try {
        first.scrollIntoView({ block: 'center' });
      } catch (e) {
        /* nada */
      }
    }
    first.focus();
  }

  function closeEditor() {
    editing = null;
    $('ePass').value = '';
    show($('editor'), false);
  }

  /* ───── Eventos ───── */

  $('loginForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (working) return;
    var pin = $('pin').value.replace(/\s+/g, '');
    if (!/^[0-9]{6}$/.test(pin)) {
      msg('El PIN tiene 6 dígitos.', 'err');
      return;
    }
    setBusy(true);
    msg('Comprobando…', 'wait');
    api('POST', '/api/login', { pin: pin }).then(function (res) {
      setBusy(false);
      var j = res.json || {};
      if (res.status === 200 && j.ok) {
        showMain();
        loadLists();
      } else if (res.status === 429) {
        $('pin').value = '';
        msg('Demasiados intentos desde este móvil. Espera ' + (j.retryIn || 60) + ' segundos y vuelve a escribir el PIN que ves en la tele (si ha cambiado, el nuevo).', 'err');
      } else if (res.status === 401 && typeof j.left === 'number') {
        $('pin').value = '';
        msg(j.left > 0 ? 'PIN incorrecto. Te quedan ' + j.left + (j.left === 1 ? ' intento.' : ' intentos.') : 'PIN incorrecto. Espera 60 segundos y vuelve a probar con el PIN de la tele.', 'err');
      } else {
        msg(j.error || 'No se ha podido entrar.', 'err');
      }
    }, netError);
  });

  $('editor').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (working || !editing) return;
    var e = editing;
    if (e.mode === 'rename') {
      var name = $('eName').value.trim();
      if (!name) return msg('Escribe un nombre.', 'err');
      post('/api/rename', { id: e.list.id, name: name }, 'Lista renombrada.', closeEditor);
    } else {
      var host = $('eHost').value.trim();
      var user = $('eUser').value.trim();
      var pass = $('ePass').value.trim();
      if (!host || !user || !pass) return msg('Escribe servidor, usuario y contraseña.', 'err');
      post('/api/credentials', { id: e.list.id, host: host, username: user, password: pass }, 'Credenciales actualizadas.', closeEditor);
    }
  });

  $('editorCancel').addEventListener('click', closeEditor);

  $('aType').addEventListener('change', function () {
    var xt = $('aType').value === 'xtream';
    show($('aUrlBox'), !xt);
    show($('aXtBox'), xt);
  });

  $('addForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (working) return;
    var name = $('aName').value.trim();
    var body;
    if ($('aType').value === 'xtream') {
      var host = $('aHost').value.trim();
      var user = $('aUser').value.trim();
      var pass = $('aPass').value.trim();
      if (!host || !user || !pass) return msg('Escribe servidor, usuario y contraseña.', 'err');
      body = { type: 'xtream', name: name, host: host, username: user, password: pass };
    } else {
      var url = $('aUrl').value.trim();
      if (!/^https?:\/\/\S+$/i.test(url)) return msg('Escribe la dirección completa, empezando por http:// o https://', 'err');
      body = { type: 'url', name: name, url: url };
    }
    post('/api/add', body, 'Lista añadida.', function () {
      $('aName').value = '';
      $('aUrl').value = '';
      $('aHost').value = '';
      $('aUser').value = '';
      $('aPass').value = '';
    });
  });

  $('logout').addEventListener('click', function () {
    if (working) return;
    closeEditor();
    api('POST', '/api/logout', {}).then(
      function () {
        showLogin('');
        msg('Has salido.', 'ok');
      },
      function () {
        showLogin('');
      }
    );
  });

  /* ───── Arranque: ¿ya hay sesión? ───── */
  api('GET', '/api/lists').then(function (res) {
    if (res.status === 200 && res.json && res.json.ok) {
      showMain();
      renderLists(res.json.lists);
    } else {
      showLogin('');
    }
  }, netError);
})();
