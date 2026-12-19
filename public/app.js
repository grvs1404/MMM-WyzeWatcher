(function () {
  'use strict';

  var ICONS = {
    camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h7A2.5 2.5 0 0 1 16 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 4 16.5z"/><path d="m16 10.2 3.4-2.1v7.8L16 13.8"/></svg>',
    cameraOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h7A2.5 2.5 0 0 1 16 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 4 16.5z"/><path d="m16 10.2 3.4-2.1v7.8L16 13.8"/><path d="M3 3l18 18"/></svg>',
    expand: '<svg class="icon-expand" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg>',
    collapse: '<svg class="icon-collapse" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5"/></svg>'
  };

  var state = {
    view: 'loading',
    maxCameras: 4,
    cameras: [],
    selected: [],
    demo: false,
    managed: false,
    email: '',
    autoLoginError: null,
    focusId: null,
    feeds: new Map(),
    pickerDraft: [],
    pickerBusy: false,
    pickerLoading: false,
    loginBusy: false,
    demoBusy: false
  };

  var clockTimer = null;
  var toastTimer = null;

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function ApiError(message, status) {
    this.name = 'ApiError';
    this.message = message;
    this.status = status || 0;
  }
  ApiError.prototype = Object.create(Error.prototype);

  function api(path, options) {
    options = options || {};
    var init = {
      method: options.method || 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    };
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    return fetch(path, init).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (data) {
        if (!response.ok) {
          var message = (data && data.error) || ('Request failed (' + response.status + ').');
          throw new ApiError(message, response.status);
        }
        return data;
      });
    }, function () {
      throw new ApiError('Could not reach the mirror server. Check that it is still running.', 0);
    });
  }

  function normalizeCamera(camera) {
    return {
      id: String(camera.id),
      name: String(camera.name || 'Wyze camera'),
      model: String(camera.model || ''),
      online: Boolean(camera.online),
      selected: Boolean(camera.selected),
      scene: camera.scene ? String(camera.scene) : null
    };
  }

  function setView(name) {
    state.view = name;
    document.body.dataset.view = name;
    $('loading-view').hidden = name !== 'loading';
    $('auth-view').hidden = name !== 'auth';
    $('mirror-view').hidden = name !== 'mirror';
  }

  function showToast(message, tone) {
    var region = $('toast-region');
    region.replaceChildren();
    var toast = document.createElement('div');
    toast.className = 'toast' + (tone === 'warn' ? ' is-warn' : tone === 'error' ? ' is-error' : '');
    toast.textContent = message;
    region.append(toast);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (toast.isConnected) toast.remove();
    }, tone === 'error' ? 4400 : 3400);
  }

  /* ---------- Clock ---------- */

  var clockTimeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  var clockDateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  var stampDateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: '2-digit', year: 'numeric' });

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function updateClock() {
    var now = new Date();
    var timeParts = clockTimeFormat.formatToParts(now);
    var hour = '';
    var minute = '';
    var period = '';
    timeParts.forEach(function (part) {
      if (part.type === 'hour') hour = part.value;
      if (part.type === 'minute') minute = part.value;
      if (part.type === 'dayPeriod') period = part.value;
    });
    $('clock-time').textContent = hour + ':' + minute;
    $('clock-period').textContent = period;
    $('clock-period').hidden = !period;
    $('clock-date').textContent = clockDateFormat.format(now);

    var stamp = stampDateFormat.format(now).toUpperCase().replace(',', '') + ' · ' +
      pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ':' + pad2(now.getSeconds());
    var stamps = document.querySelectorAll('[data-stamp]');
    for (var i = 0; i < stamps.length; i += 1) stamps[i].textContent = stamp;
  }

  function startClock() {
    updateClock();
    if (clockTimer) return;
    clockTimer = setInterval(updateClock, 1000);
  }

  /* ---------- Auth screen ---------- */

  function hideLoginError() {
    $('login-error').hidden = true;
    $('login-error-text').textContent = '';
  }

  function showLoginError(message) {
    $('login-error-text').textContent = message;
    $('login-error').hidden = false;
  }

  function updateAutoLoginNote() {
    var note = $('auto-login-note');
    if (state.autoLoginError) {
      note.textContent = 'Server sign-in could not start: ' + state.autoLoginError + ' You can sign in below instead.';
      note.hidden = false;
    } else {
      note.hidden = true;
      note.textContent = '';
    }
  }

  function showAuth(message) {
    teardownGrid();
    closePicker();
    state.focusId = null;
    state.selected = [];
    state.cameras = [];
    state.demo = false;
    state.managed = false;
    state.demoBusy = false;
    document.body.removeAttribute('data-demo');
    $('login-form').reset();
    $('password').type = 'password';
    $('toggle-password').textContent = 'Show';
    $('toggle-password').setAttribute('aria-label', 'Show password');
    Array.prototype.forEach.call(document.querySelectorAll('#login-form [aria-invalid]'), function (el) {
      el.removeAttribute('aria-invalid');
    });
    setLoginBusy(false);
    setDemoBusy(false);
    hideLoginError();
    if (message) showLoginError(message);
    updateAutoLoginNote();
    setView('auth');

    var active = document.activeElement;
    if (window.matchMedia && window.matchMedia('(pointer: fine)').matches && (!active || active === document.body)) {
      $('email').focus({ preventScroll: true });
    }
  }

  function setLoginBusy(busy) {
    state.loginBusy = busy;
    var button = $('login-submit');
    button.classList.toggle('is-loading', busy);
    button.disabled = busy;
    button.querySelector('.btn-label').textContent = busy ? 'Signing in…' : 'Sign in & load cameras';
  }

  function setDemoBusy(busy) {
    state.demoBusy = busy;
    Array.prototype.forEach.call(document.querySelectorAll('[data-demo-trigger]'), function (button) {
      button.disabled = busy;
    });
  }

  function readField(id) {
    var field = $(id);
    return { field: field, value: field.value };
  }

  function handleLogin(event) {
    event.preventDefault();
    if (state.loginBusy) return;
    hideLoginError();

    var fields = {
      email: readField('email'),
      password: readField('password'),
      keyId: readField('key-id'),
      apiKey: readField('api-key')
    };
    var credentials = {
      email: fields.email.value.trim(),
      password: fields.password.value,
      keyId: fields.keyId.value.trim(),
      apiKey: fields.apiKey.value.trim()
    };

    var missing = [];
    Array.prototype.forEach.call(document.querySelectorAll('#login-form [aria-invalid]'), function (el) {
      el.removeAttribute('aria-invalid');
    });
    Object.keys(fields).forEach(function (key) {
      if (!credentials[key]) {
        fields[key].field.setAttribute('aria-invalid', 'true');
        missing.push(key);
      }
    });
    if (missing.length) {
      showLoginError('Enter your email, password, API ID, and API key.');
      var first = fields[missing[0]].field;
      if (first) first.focus();
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(credentials.email)) {
      fields.email.field.setAttribute('aria-invalid', 'true');
      showLoginError('Enter a valid email address.');
      fields.email.field.focus();
      return;
    }

    setLoginBusy(true);
    api('/api/login', { method: 'POST', body: credentials })
      .then(function (data) {
        state.autoLoginError = null;
        enterMirror(data);
      })
      .catch(function (err) {
        showLoginError(err.message);
        if (err.status === 400 || err.status === 401) {
          var password = $('password');
          if (password) password.focus();
        }
      })
      .then(function () {
        setLoginBusy(false);
      });
  }

  function startDemo() {
    if (state.demoBusy) return;
    hideLoginError();
    setDemoBusy(true);
    api('/api/demo', { method: 'POST' })
      .then(function (data) {
        state.autoLoginError = null;
        enterMirror(data);
      })
      .catch(function (err) {
        if (state.view === 'auth') {
          showLoginError(err.message);
        } else {
          showToast(err.message, 'error');
        }
      })
      .then(function () {
        setDemoBusy(false);
      });
  }

  function handleLogout() {
    var button = $('logout-button');
    if (button.disabled) return;
    button.disabled = true;
    api('/api/logout', { method: 'POST' })
      .then(function () {
        state.autoLoginError = null;
        state.focusId = null;
        showAuth();
      })
      .catch(function (err) {
        if (err.status === 401) {
          state.autoLoginError = null;
          showAuth();
          return;
        }
        showToast(err.message, 'error');
      })
      .then(function () {
        button.disabled = false;
      });
  }

  /* ---------- Mirror ---------- */

  function applySession(data) {
    state.maxCameras = Number(data.maxCameras) || 4;
    state.cameras = (Array.isArray(data.cameras) ? data.cameras : []).map(normalizeCamera);
    var validIds = new Set(state.cameras.map(function (camera) { return camera.id; }));
    state.selected = (Array.isArray(data.selected) ? data.selected : []).filter(function (id) {
      return validIds.has(id);
    });
    state.demo = Boolean(data.demo);
    state.managed = Boolean(data.managed);
    state.email = String(data.email || '');
  }

  function updateModeUI() {
    var demo = state.demo;
    if (demo) document.body.dataset.demo = 'true';
    else document.body.removeAttribute('data-demo');

    var modeChip = $('mode-chip');
    modeChip.textContent = demo ? 'DEMO' : 'LIVE';
    modeChip.dataset.mode = demo ? 'demo' : 'live';

    $('demo-note').hidden = !demo;
    $('picker-refresh').hidden = demo;

    var logout = $('logout-button');
    logout.hidden = state.managed;
    var logoutLabel = demo ? 'Exit demo' : 'Sign out';
    logout.setAttribute('aria-label', logoutLabel);
    logout.title = logoutLabel;

    var label;
    if (demo) label = 'Demo preview · sample cameras';
    else if (state.managed) label = 'Server sign-in' + (state.email ? ' · ' + state.email : '');
    else label = 'Signed in' + (state.email ? ' · ' + state.email : '');
    $('session-label').textContent = label;
    $('mirror-hint').textContent = state.focusId ? 'Esc to return to all feeds' : 'Select a feed to focus';
  }

  function enterMirror(data) {
    applySession(data);
    state.focusId = null;
    closePicker();
    updateModeUI();
    startClock();
    setView('mirror');
    renderMirror();
  }

  function teardownGrid() {
    var grid = $('grid');
    state.feeds.forEach(function (feed) {
      try { feed.destroy(); } catch (_) { /* ignore */ }
    });
    state.feeds.clear();
    Array.prototype.forEach.call(grid.querySelectorAll('.camera-tile'), function (tile) {
      if (tile._stream) {
        clearTimeout(tile._stream.timer);
        tile._stream = null;
      }
    });
    grid.classList.remove('has-focus');
    grid.replaceChildren();
  }

  function updateMirrorChrome() {
    var count = state.selected.length;
    var max = state.maxCameras;
    $('feed-count').textContent = count === 0
      ? 'No feeds selected'
      : count + ' / ' + max + (count === 1 ? ' feed' : ' feeds');
    $('mirror-hint').textContent = state.focusId
      ? 'Esc to return to all feeds'
      : (count === 0 ? 'No feeds are loading' : 'Select a feed to focus');
  }

  function renderMirror() {
    teardownGrid();
    var grid = $('grid');
    var camerasById = new Map(state.cameras.map(function (camera) { return [camera.id, camera]; }));
    var cameras = state.selected.map(function (id) { return camerasById.get(id); }).filter(Boolean);

    if (!cameras.length) {
      state.focusId = null;
      grid.dataset.count = '0';
      grid.hidden = true;
      $('empty-state').hidden = false;
      updateMirrorChrome();
      updateClock();
      return;
    }

    grid.hidden = false;
    $('empty-state').hidden = true;
    grid.dataset.count = String(cameras.length);
    grid.style.setProperty('--count', String(cameras.length));

    var tiles = cameras.map(function (camera, index) {
      var tile = buildTile(camera, index);
      grid.append(tile);
      return { tile: tile, camera: camera, index: index };
    });

    tiles.forEach(function (entry) {
      mountTileMedia(entry.tile, entry.camera, entry.index);
    });

    if (state.focusId && !cameras.some(function (camera) { return camera.id === state.focusId; })) {
      state.focusId = null;
    }
    applyFocus();
    updateMirrorChrome();
    updateClock();
  }

  function buildTile(camera, index) {
    var tile = document.createElement('article');
    tile.className = 'camera-tile';
    tile.dataset.cameraId = camera.id;
    tile.dataset.status = camera.online ? 'connecting' : 'offline';
    tile.style.animationDelay = (index * 55) + 'ms';
    tile.innerHTML =
      '<div class="tile-media"></div>' +
      '<div class="tile-shade" aria-hidden="true"></div>' +
      '<div class="tile-top">' +
        '<div class="tile-title">' +
          '<span class="tile-number">' + pad2(index + 1) + '</span>' +
          '<h2 class="tile-name">' + escapeHtml(camera.name) + '</h2>' +
        '</div>' +
        '<span class="live-pill"><span class="live-dot" aria-hidden="true"></span><span class="live-label">' +
          (camera.online ? 'Connecting' : 'Offline') +
        '</span></span>' +
      '</div>' +
      '<div class="tile-bottom">' +
        '<span class="tile-stamp" data-stamp></span>' +
        '<span class="tile-model">' + escapeHtml(camera.model || 'Wyze camera') + '</span>' +
      '</div>' +
      '<span class="tile-zoom" aria-hidden="true">' + ICONS.expand + ICONS.collapse + '</span>' +
      '<button type="button" class="tile-focus" aria-label="Focus ' + escapeHtml(camera.name) + ' feed"></button>';

    tile.querySelector('.tile-focus').addEventListener('click', function () {
      toggleFocus(camera.id);
    });
    return tile;
  }

  function setTileStatus(tile, status, label) {
    tile.dataset.status = status;
    var labelEl = tile.querySelector('.live-label');
    if (labelEl && label) labelEl.textContent = label;
  }

  function streamUrl(cameraId) {
    return '/api/cameras/' + encodeURIComponent(cameraId) + '/stream?t=' + Date.now();
  }

  function startRealFeed(tile, img, camera) {
    var retry = { attempts: 0, timer: null };
    tile._stream = retry;

    function connect() {
      if (!tile.isConnected || tile._stream !== retry) return;
      setTileStatus(tile, 'connecting', retry.attempts ? 'Reconnecting' : 'Connecting');

      img.onload = function () {
        if (tile._stream !== retry) return;
        retry.attempts = 0;
        tile.classList.add('has-frame');
        setTileStatus(tile, 'live', 'Live');
      };

      img.onerror = function () {
        if (tile._stream !== retry) return;
        retry.attempts = Math.min(retry.attempts + 1, 6);
        var delays = [1200, 2500, 4500, 7000, 10000, 12000];
        var wait = delays[Math.min(retry.attempts - 1, delays.length - 1)];
        setTileStatus(tile, 'retrying', retry.attempts >= 2 ? 'Retrying' : 'Reconnecting');
        var skeletonLabel = tile.querySelector('.tile-skeleton span');
        if (skeletonLabel) {
          skeletonLabel.textContent = retry.attempts >= 2 ? 'Feed unavailable — retrying' : 'Waking camera';
        }
        clearTimeout(retry.timer);
        retry.timer = setTimeout(connect, wait);
      };

      img.src = streamUrl(camera.id);
    }

    connect();
  }

  function mountTileMedia(tile, camera, index) {
    var media = tile.querySelector('.tile-media');
    if (!media) return;

    if (!camera.online) {
      tile.classList.add('has-frame');
      setTileStatus(tile, 'offline', 'Offline');
      var fallback = document.createElement('div');
      fallback.className = 'tile-fallback';
      fallback.innerHTML =
        ICONS.cameraOff +
        '<strong>' + escapeHtml(camera.name) + ' is offline</strong>' +
        '<span>Check its power and Wi-Fi in the Wyze app. Refresh the camera list when it is back.</span>';
      media.append(fallback);
      return;
    }

    if (state.demo) {
      var canvas = document.createElement('canvas');
      canvas.className = 'feed feed-canvas';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', camera.name + ' sample view (not a live camera)');
      media.append(canvas);
      tile.classList.add('has-frame');
      setTileStatus(tile, 'live', 'Demo');
      if (window.WyzeDemoFeed) {
        state.feeds.set(camera.id, window.WyzeDemoFeed.create(canvas, camera.scene, index));
      }
      return;
    }

    var skeleton = document.createElement('div');
    skeleton.className = 'tile-skeleton';
    skeleton.innerHTML = '<span>Waking camera</span>';
    media.append(skeleton);

    var img = document.createElement('img');
    img.className = 'feed feed-img';
    img.alt = camera.name + ' live view';
    img.decoding = 'async';
    media.append(img);
    startRealFeed(tile, img, camera);
  }

  function toggleFocus(cameraId) {
    state.focusId = state.focusId === cameraId ? null : cameraId;
    applyFocus();
    updateMirrorChrome();
  }

  function applyFocus() {
    var grid = $('grid');
    var hasFocus = Boolean(state.focusId && state.selected.indexOf(state.focusId) !== -1);
    grid.classList.toggle('has-focus', hasFocus);
    var tiles = grid.querySelectorAll('.camera-tile');
    Array.prototype.forEach.call(tiles, function (tile) {
      var focused = hasFocus && tile.dataset.cameraId === state.focusId;
      tile.classList.toggle('is-focused', focused);
      var button = tile.querySelector('.tile-focus');
      var nameEl = tile.querySelector('.tile-name');
      var name = nameEl ? nameEl.textContent : 'camera';
      if (button) {
        button.setAttribute('aria-label', focused ? 'Return to all feeds from ' + name : 'Focus ' + name + ' feed');
      }
    });
  }

  /* ---------- Camera picker ---------- */

  function hidePickerError() {
    $('picker-error').hidden = true;
    $('picker-error-text').textContent = '';
  }

  function showPickerError(message) {
    $('picker-error-text').textContent = message;
    $('picker-error').hidden = false;
  }

  function updatePickerRefreshButton() {
    var button = $('picker-refresh');
    button.classList.toggle('is-spinning', state.pickerLoading);
    button.disabled = state.pickerLoading;
  }

  function updatePickerChrome() {
    var count = state.pickerDraft.length;
    var max = state.maxCameras;
    $('picker-count').textContent = count + ' / ' + max + ' selected';
    $('picker-apply-label').textContent = count === 0
      ? 'Clear mirror'
      : 'Show ' + count + ' camera' + (count === 1 ? '' : 's');
    if (count >= max) {
      $('picker-hint').innerHTML = '<strong>' + max + ' of ' + max + ' selected.</strong> Uncheck a camera to swap it for another.';
    } else {
      $('picker-hint').textContent = 'Pick the cameras you want. The order you pick is the order on the glass.';
    }
    $('picker-foot-note').textContent = count === 0
      ? 'Apply to clear the mirror and stop all feeds.'
      : count + ' camera' + (count === 1 ? '' : 's') + ' will load together when you apply.';
  }

  function renderPicker(focusCameraId) {
    var list = $('picker-list');
    list.replaceChildren();
    var draft = state.pickerDraft;
    var max = state.maxCameras;
    var atLimit = draft.length >= max;

    if (!state.cameras.length) {
      var empty = document.createElement('div');
      empty.className = 'picker-empty';
      empty.textContent = 'No cameras were found on this account yet. Add a camera in the Wyze app, then refresh this list.';
      list.append(empty);
      updatePickerChrome();
      return;
    }

    state.cameras.forEach(function (camera) {
      var order = draft.indexOf(camera.id);
      var selected = order !== -1;
      var locked = !selected && camera.online && atLimit;
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'picker-card' +
        (selected ? ' is-selected' : '') +
        (!camera.online ? ' is-offline' : '') +
        (locked ? ' is-locked' : '');
      card.dataset.cameraId = camera.id;
      card.setAttribute('aria-pressed', selected ? 'true' : 'false');
      if (!camera.online || locked) card.setAttribute('aria-disabled', 'true');

      var thumb = state.demo && camera.scene
        ? '<img src="/demo/' + encodeURIComponent(camera.scene) + '.jpg" alt="" loading="lazy">'
        : ICONS.camera;

      card.innerHTML =
        '<span class="picker-thumb">' + thumb + '</span>' +
        '<span class="picker-info">' +
          '<span class="picker-name">' + escapeHtml(camera.name) + '</span>' +
          '<span class="picker-model">' + escapeHtml(camera.model || 'Wyze camera') + '</span>' +
          '<span class="picker-status">' + (camera.online ? 'Online' : 'Offline') + '</span>' +
        '</span>' +
        '<span class="picker-check" aria-hidden="true">' + (selected ? String(order + 1) : '') + '</span>';

      card.addEventListener('click', function () {
        onPickerCardClick(camera);
      });
      list.append(card);
    });

    updatePickerChrome();

    if (focusCameraId) {
      var next = list.querySelector('[data-camera-id="' + focusCameraId + '"]');
      if (next) next.focus({ preventScroll: true });
    }
  }

  function onPickerCardClick(camera) {
    if (state.pickerBusy) return;
    if (!camera.online) {
      showToast(camera.name + ' is offline. Choose it once it is back online.', 'warn');
      return;
    }
    var order = state.pickerDraft.indexOf(camera.id);
    if (order !== -1) {
      state.pickerDraft.splice(order, 1);
      renderPicker(camera.id);
      return;
    }
    if (state.pickerDraft.length >= state.maxCameras) {
      showToast('You can show up to ' + state.maxCameras + ' cameras at once. Uncheck one first.', 'warn');
      return;
    }
    state.pickerDraft.push(camera.id);
    renderPicker(camera.id);
  }

  function openPicker() {
    if (state.view !== 'mirror') return;
    state.pickerDraft = state.selected.slice();
    hidePickerError();
    updatePickerRefreshButton();
    var dialog = $('picker-dialog');
    if (!dialog.open) dialog.showModal();
    renderPicker();
    if (!state.demo) refreshPicker(true);
  }

  function closePicker() {
    var dialog = $('picker-dialog');
    if (dialog.open) dialog.close();
    state.pickerDraft = [];
    hidePickerError();
  }

  function refreshPicker(background) {
    if (state.pickerLoading) return;
    state.pickerLoading = true;
    updatePickerRefreshButton();
    var previousSelected = state.selected.slice();

    api('/api/cameras')
      .then(function (data) {
        state.cameras = (Array.isArray(data.cameras) ? data.cameras : []).map(normalizeCamera);
        var validIds = new Set(state.cameras.map(function (camera) { return camera.id; }));
        state.selected = (Array.isArray(data.selected) ? data.selected : state.selected).filter(function (id) {
          return validIds.has(id);
        });
        if ($('picker-dialog').open) {
          state.pickerDraft = state.pickerDraft.filter(function (id) { return validIds.has(id); });
          renderPicker();
        }
        if (previousSelected.join(',') !== state.selected.join(',')) renderMirror();
        if (!background) showToast('Camera list refreshed.');
      })
      .catch(function (err) {
        if (handleSessionError(err)) return;
        if ($('picker-dialog').open) showPickerError(err.message);
        else showToast(err.message, 'error');
      })
      .then(function () {
        state.pickerLoading = false;
        updatePickerRefreshButton();
      });
  }

  function applyPicker() {
    if (state.pickerBusy) return;
    state.pickerBusy = true;
    hidePickerError();
    var applyButton = $('picker-apply');
    var cancelButton = $('picker-cancel');
    var closeButton = $('picker-close');
    applyButton.classList.add('is-loading');
    applyButton.disabled = true;
    cancelButton.disabled = true;
    closeButton.disabled = true;

    api('/api/selection', { method: 'PUT', body: { cameraIds: state.pickerDraft } })
      .then(function (data) {
        state.cameras = (Array.isArray(data.cameras) ? data.cameras : state.cameras).map(normalizeCamera);
        var validIds = new Set(state.cameras.map(function (camera) { return camera.id; }));
        state.selected = (Array.isArray(data.selected) ? data.selected : state.pickerDraft).filter(function (id) {
          return validIds.has(id);
        });
        if (state.focusId && state.selected.indexOf(state.focusId) === -1) state.focusId = null;
        state.pickerBusy = false;
        closePicker();
        var count = state.selected.length;
        showToast(count === 0
          ? 'Mirror cleared. No feeds are loading.'
          : count + ' camera' + (count === 1 ? '' : 's') + ' in view.');
        renderMirror();
      })
      .catch(function (err) {
        if (handleSessionError(err)) return;
        showPickerError(err.message);
      })
      .then(function () {
        state.pickerBusy = false;
        applyButton.classList.remove('is-loading');
        applyButton.disabled = false;
        cancelButton.disabled = false;
        closeButton.disabled = false;
      });
  }

  function handleSessionError(err) {
    if (!err || err.status !== 401) return false;
    state.autoLoginError = null;
    showAuth('Your session ended. Sign in again.');
    return true;
  }

  /* ---------- Wiring ---------- */

  function wireEvents() {
    $('login-form').addEventListener('submit', handleLogin);
    $('login-form').addEventListener('input', function (event) {
      var target = event.target;
      if (target && target.removeAttribute) target.removeAttribute('aria-invalid');
      if (!$('login-error').hidden) hideLoginError();
    });

    $('toggle-password').addEventListener('click', function () {
      var input = $('password');
      var reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      this.textContent = reveal ? 'Hide' : 'Show';
      this.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-demo-trigger]'), function (button) {
      button.addEventListener('click', startDemo);
    });

    $('open-picker').addEventListener('click', openPicker);
    $('empty-choose').addEventListener('click', openPicker);
    $('logout-button').addEventListener('click', handleLogout);

    $('picker-close').addEventListener('click', closePicker);
    $('picker-cancel').addEventListener('click', closePicker);
    $('picker-apply').addEventListener('click', applyPicker);
    $('picker-refresh').addEventListener('click', function () { refreshPicker(false); });

    var dialog = $('picker-dialog');
    dialog.addEventListener('cancel', function (event) {
      if (state.pickerBusy) event.preventDefault();
    });
    dialog.addEventListener('click', function (event) {
      if (event.target === dialog && !state.pickerBusy) dialog.close();
    });
    dialog.addEventListener('close', function () {
      if (!state.pickerBusy) state.pickerDraft = [];
      hidePickerError();
    });

    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (dialog.open) return;
      if (state.focusId) {
        state.focusId = null;
        applyFocus();
        updateMirrorChrome();
      }
    });
  }

  function boot() {
    wireEvents();
    startClock();
    api('/api/status')
      .then(function (data) {
        state.maxCameras = Number(data.maxCameras) || 4;
        if (data.authenticated) {
          state.autoLoginError = null;
          enterMirror(data);
          return;
        }
        state.autoLoginError = data.autoLoginError || null;
        setView('auth');
        updateAutoLoginNote();
        if (window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
          $('email').focus({ preventScroll: true });
        }
      })
      .catch(function (err) {
        setView('auth');
        showLoginError(err.message);
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
