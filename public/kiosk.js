// public/kiosk.js
// Kiosk / wall-panel mode for dashboard and custom pages (presentation only).
(function () {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  var wakeLock = null;
  var enteredFullscreen = false;

  function isActive() {
    return !!(document.body && document.body.classList && document.body.classList.contains('kiosk-mode'));
  }

  function updateUrl(enabled) {
    try {
      var url = new URL(location.href);
      if (enabled) url.searchParams.set('kiosk', '1');
      else url.searchParams.delete('kiosk');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (e) {}
  }

  async function acquireWakeLock() {
    if (!navigator.wakeLock || wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      if (wakeLock && wakeLock.addEventListener) {
        wakeLock.addEventListener('release', function () { wakeLock = null; });
      }
    } catch (e) {
      wakeLock = null;
    }
  }

  async function releaseWakeLock() {
    try {
      if (wakeLock && wakeLock.release) await wakeLock.release();
    } catch (e) {}
    wakeLock = null;
  }

  function requestFullscreen() {
    try {
      if (document.fullscreenElement || !document.documentElement.requestFullscreen) return;
      var p = document.documentElement.requestFullscreen();
      if (p && typeof p.then === 'function') {
        p.then(function () { enteredFullscreen = true; }).catch(function () {});
      } else {
        enteredFullscreen = true;
      }
    } catch (e) {}
  }

  function exitFullscreen() {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        var p = document.exitFullscreen();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    } catch (e) {}
  }

  function enter(opts) {
    opts = opts || {};
    if (!document.body) return;
    document.body.classList.add('kiosk-mode');
    if (opts.url !== false) updateUrl(true);
    if (opts.fullscreen) requestFullscreen();
    acquireWakeLock();
  }

  function exit(opts) {
    opts = opts || {};
    if (!document.body) return;
    document.body.classList.remove('kiosk-mode');
    if (opts.url !== false) updateUrl(false);
    releaseWakeLock();
    if (opts.fullscreen !== false) {
      var had = enteredFullscreen;
      enteredFullscreen = false;
      if (had) exitFullscreen();
    }
  }

  function toggle() {
    if (isActive()) exit({ fullscreen: true });
    else enter({ fullscreen: true });
  }

  function addExitButton() {
    if (document.getElementById('kioskExitBtn')) return;
    var b = document.createElement('button');
    b.id = 'kioskExitBtn';
    b.type = 'button';
    b.className = 'kiosk-exit';
    b.title = 'Exit kiosk mode';
    b.setAttribute('aria-label', 'Exit kiosk mode');
    b.innerHTML = '&#10005; Exit Kiosk';
    b.addEventListener('click', function () { exit({ fullscreen: true }); });
    document.body.appendChild(b);
  }

  function addTopbarButton() {
    var actions = document.querySelector && document.querySelector('.topbar .actions');
    if (!actions || document.getElementById('kioskBtn')) return;
    var b = document.createElement('button');
    b.id = 'kioskBtn';
    b.type = 'button';
    b.className = 'btn kiosk-launch';
    b.title = 'Kiosk / wall panel mode';
    b.innerHTML = '&#9974; Kiosk';
    b.addEventListener('click', function () { enter({ fullscreen: true }); });
    actions.appendChild(b);
  }

  function init() {
    addExitButton();
    addTopbarButton();
    try {
      var qs = new URLSearchParams(location.search || '');
      if (qs.get('kiosk') === '1') enter({ fullscreen: false, url: false });
    } catch (e) {}
    document.addEventListener('fullscreenchange', function () {
      if (!document.fullscreenElement && enteredFullscreen) {
        enteredFullscreen = false;
        exit({ fullscreen: false });
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && isActive()) exit({ fullscreen: true });
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && isActive()) acquireWakeLock();
    });
    document.addEventListener('pointerdown', function () {
      if (isActive()) acquireWakeLock();
    }, { passive: true });
  }

  window.ELARIS_KIOSK = { enter: enter, exit: exit, toggle: toggle, isActive: isActive };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
