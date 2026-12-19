// Shared stale-sensor safe-state banner HTML (dashboard + Modules page).
(function(){
  'use strict';

  function esc(s){
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatBannerTime(ts){
    var n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '';
    var d = new Date(n);
    var now = new Date();
    var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    var time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return sameDay ? time : (d.toLocaleDateString() + ' ' + time);
  }

  function html(stale){
    if (!stale || typeof stale !== 'object') return '';
    var key = String(stale.key || stale.state_key || 'sensor');
    var fullLabel = stale.device_id ? (String(stale.device_id) + '/' + key) : key;
    var timeTxt = formatBannerTime(stale.last_update_ts);
    var cause;
    if (stale.reason === 'invalid_value') {
      var raw = stale.last_value != null && String(stale.last_value).trim() !== '' ? String(stale.last_value) : 'empty';
      cause = 'invalid sensor reading (' + key + ' = ' + raw + (timeTxt ? ', last update ' + timeTxt : '') + ')';
    } else if (stale.reason === 'missing' || !timeTxt) {
      cause = 'sensor data is stale (' + key + ', no reading yet)';
    } else {
      cause = 'sensor data is stale (' + key + ', last update ' + timeTxt + ')';
    }
    var h = '<div class="module-stale-banner" role="status" title="' + esc(fullLabel) + '">'
      + '<span class="msb-icon" aria-hidden="true">\u26a0</span>'
      + '<div class="msb-text"><strong>Safe state:</strong> ' + esc(cause) + '. Check the sensor or its connection.';
    if (Array.isArray(stale.safe_outputs) && stale.safe_outputs.length) {
      h += '<span class="msb-rest">Outputs at rest: ' + esc(stale.safe_outputs.join(', ')) + '.</span>';
    }
    h += '</div></div>';
    return h;
  }

  window.ElarisStaleBanner = { html: html };
})();
