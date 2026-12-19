// Injects the shared stale-sensor safe-state banner on every module card rendered by page.js.
// Uses sensor_stale captured from the card's existing /automation/status fetch (or WS events),
// so ordinary renders do not add a second request per card.
(function(){
  'use strict';
  var _seq = {};
  window._sensorStaleCache = window._sensorStaleCache || {};
  window._sensorStaleKnown = window._sensorStaleKnown || {};

  function updateBannerDom(instId, stale){
    var body = document.getElementById('inst-body-' + instId);
    if (!body) return;
    var existing = null;
    for (var i = 0; i < body.children.length; i++) {
      if (body.children[i].classList && body.children[i].classList.contains('module-stale-banner')) {
        existing = body.children[i];
        break;
      }
    }
    if (stale && window.W && typeof window.W.staleBanner === 'function') {
      var html = window.W.staleBanner(stale);
      if (!html) {
        if (existing) existing.remove();
        return;
      }
      if (existing) existing.outerHTML = html;
      else body.insertAdjacentHTML('afterbegin', html);
    } else if (existing) {
      existing.remove();
    }
  }

  function applyModuleStaleBanner(inst){
    if (!inst || inst.id == null) return Promise.resolve();
    var id = String(inst.id);
    var seq = (_seq[id] || 0) + 1;
    _seq[id] = seq;
    if (window._sensorStaleKnown && window._sensorStaleKnown[id]) {
      updateBannerDom(id, window._sensorStaleCache[id] || null);
      return Promise.resolve();
    }
    if (typeof api !== 'function') return Promise.resolve();
    return api('/automation/status/' + inst.id).then(function(st){
      if (_seq[id] !== seq) return;
      window._sensorStaleCache[id] = (st && st.sensor_stale) || null;
      window._sensorStaleKnown[id] = true;
      updateBannerDom(id, window._sensorStaleCache[id]);
    }).catch(function(){});
  }

  window.applyModuleStaleBanner = applyModuleStaleBanner;

  // Capture sensor_stale from status responses already fetched by module renderers.
  if (typeof window.api === 'function' && !window.api._elarisStaleWrapped) {
    var origApi = window.api;
    var wrappedApi = function(url, opts){
      var p = origApi.apply(this, arguments);
      if (p && typeof p.then === 'function' && typeof url === 'string') {
        var m = url.match(/^\/automation\/status\/(\d+)/);
        if (m) {
          p = p.then(function(res){
            if (res && typeof res === 'object') {
              var iid = m[1];
              window._sensorStaleCache[iid] = res.sensor_stale || null;
              window._sensorStaleKnown[iid] = true;
            }
            return res;
          });
        }
      }
      return p;
    };
    wrappedApi._elarisStaleWrapped = true;
    window.api = wrappedApi;
  }

  var baseRenderInstance = window.renderInstance;
  if (typeof baseRenderInstance === 'function') {
    window.renderInstance = async function(inst){
      await baseRenderInstance(inst);
      await applyModuleStaleBanner(inst);
    };
  }
})();
