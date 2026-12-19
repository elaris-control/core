// ── public/page/widgets.js ──────────────────────────────────────────────
// Shared UI components for ALL module instance cards.
// Consistent layout, typography, and interaction patterns.
// Each module renderer only provides DATA — widgets handle the HTML.
// ────────────────────────────────────────────────────────────────────────

(function(){
  'use strict';

  // ── Helpers ──────────────────────────────────────────────────────────
  function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
  function escHtml(s){ return esc(s); }
  function $(id){ return document.getElementById(id); }

  // ── Layout Primitives ────────────────────────────────────────────────

  /**
   * Card header: module label, big value, subtitle, action buttons.
   * This is the TOP section of every module card.
   *
   * Supports both call styles used across the module renderers:
   *   cardHeader({ label, value, valueColor, subtitle, actions, actionsHtml })
   *   cardHeader(label, value, valueColor, subtitle, actionsHtml)
   */
  function cardHeader(opts, value, valueColor, subtitle, actionsHtml){
    if(typeof opts === 'string'){
      opts = { label: opts, value: value, valueColor: valueColor, subtitle: subtitle, actionsHtml: actionsHtml };
    }
    opts = opts || {};
    var h = '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">';
    h += '<div>';
    h += '<div style="font-size:11px;color:var(--muted2);font-weight:800;letter-spacing:.04em;text-transform:uppercase">'+escHtml(opts.label)+'</div>';
    h += '<div style="margin-top:3px;font-size:24px;font-weight:900;color:'+(opts.valueColor||'var(--text)')+'">'+escHtml(opts.value)+'</div>';
    if(opts.subtitle) h += '<div style="font-size:11px;color:var(--muted2);margin-top:2px">'+escHtml(opts.subtitle.length>42?(opts.subtitle.slice(0,42)+'…'):opts.subtitle)+'</div>';
    h += '</div>';
    if(opts.actionsHtml){
      h += '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end">'+opts.actionsHtml+'</div>';
    } else if(Array.isArray(opts.actions) && opts.actions.length){
      h += '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end">';
      opts.actions.forEach(function(a){
        h += '<button onclick="'+a.onclick+'" style="padding:9px 14px;border-radius:10px;border:1px solid '+(a.border||'var(--line2)')+';background:'+(a.bg||'rgba(255,255,255,.05)')+';color:'+(a.color||'var(--text)')+';font-size:12px;font-weight:800;cursor:pointer">'+escHtml(a.label)+'</button>';
      });
      h += '</div>';
    }
    h += '</div>';
    return h;
  }

  /**
   * Chip row: small pill badges for state indicators.
   *
   * @param {Array} chips — array of { label, color, borderColor, bgColor }
   */
  function chipRow(chips){
    if(!chips || !chips.length) return '';
    var h = '<div style="display:flex;gap:6px;flex-wrap:wrap">';
    chips.forEach(function(c){
      h += '<span style="background:'+(c.bgColor||'rgba(255,255,255,.04)')+';border:1px solid '+(c.borderColor||'var(--line)')+';border-radius:999px;padding:4px 10px;font-size:11px;font-weight:700;color:'+(c.color||'var(--muted2)')+'">'+escHtml(c.label)+'</span>';
    });
    h += '</div>';
    return h;
  }

  /**
   * Mini stat card: 3-column grid item (label + value).
   *
   * @param {string} label
   * @param {string} value
   * @param {boolean} highlight — green text when true
   */
  function miniStat(label, value, highlight){
    return '<div style="border:1px solid var(--line);background:rgba(255,255,255,.03);border-radius:10px;padding:8px 9px"><div style="font-size:10px;color:var(--muted2);font-weight:800;letter-spacing:.04em;text-transform:uppercase">'+escHtml(label)+'</div><div style="margin-top:3px;font-size:12px;font-weight:800;color:'+(highlight?'#22d97a':'var(--text)')+'">'+escHtml(value)+'</div></div>';
  }

  /**
   * Stat grid: wraps miniStat calls in a responsive grid.
   *
   * @param {Array} items — array of { label, value, highlight }
   * @param {number} cols — default 3
   */
  function statGrid(items, cols){
    if(!items || !items.length) return '';
    var h = '<div style="display:grid;grid-template-columns:repeat('+(cols||3)+',minmax(0,1fr));gap:6px">';
    items.forEach(function(it){ h += miniStat(it.label, it.value, it.highlight); });
    h += '</div>';
    return h;
  }

  /**
   * Mode button row: pill-shaped toggle buttons.
   *
   * @param {string} instId
   * @param {string} currentMode
   * @param {Array} modes — array of { key, label, color }
   * @param {string} setFn — JS function name to call, e.g. "setLightingMode"
   */
  function modeBtnRow(instId, currentMode, modes, setFn){
    var h = '<div style="display:flex;gap:6px;flex-wrap:wrap">';
    modes.forEach(function(m){
      var active = String(currentMode||'').toLowerCase() === String(m.key||'').toLowerCase();
      var bg = active ? 'rgba(255,255,255,.08)' : 'rgba(255,255,255,.03)';
      var border = active ? m.color : 'var(--line)';
      var color = active ? m.color : 'var(--muted2)';
      h += '<button onclick="'+setFn+'('+instId+',\''+m.key+'\')" style="padding:7px 10px;border-radius:999px;border:1px solid '+border+';background:'+bg+';color:'+color+';font-size:11px;font-weight:800;cursor:pointer">'+escHtml(m.label)+'</button>';
    });
    h += '</div>';
    return h;
  }

  /**
   * Thermo mode buttons: heating / cooling / off (3-column grid).
   *
   * @param {string} instId
   * @param {string} moduleId
   * @param {string} currentMode
   */
  function thermoModeBtns(instId, moduleId, currentMode){
    var modes = [
      { key:'heating', label:'🔥 Heat', color:'#f5c842', bg:'rgba(245,200,66,.14)', border:'rgba(245,200,66,.45)' },
      { key:'cooling', label:'❄ Cool', color:'#1d8cff', bg:'rgba(29,140,255,.14)', border:'rgba(29,140,255,.45)' },
      { key:'off',     label:'⏻ Off',  color:'#f59e0b', bg:'rgba(245,158,11,.12)', border:'rgba(245,158,11,.4)' },
    ];
    var h = '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">';
    modes.forEach(function(m){
      var active = currentMode === m.key;
      h += '<button onclick="thermoControl(\''+moduleId+'\','+instId+',{mode:\''+m.key+'\'})" style="padding:9px 12px;border-radius:16px;border:1px solid '+(active?m.border:'var(--line2)')+';background:'+(active?m.bg:'rgba(255,255,255,.05)')+';color:'+(active?m.color:'var(--text)')+';font-size:12px;font-weight:800;cursor:pointer">'+m.label+'</button>';
    });
    h += '</div>';
    return h;
  }

  /**
   * Manual control row: "Manual ON" + "Clear Manual" buttons.
   *
   * @param {string} instId
   * @param {string} moduleId
   * @param {boolean} manualActive
   */
  function manualControlRow(instId, moduleId, manualActive){
    var h = '<div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">';
    h += '<button onclick="thermoControl(\''+moduleId+'\','+instId+',{manual:'+(manualActive?false:true)+'})" style="padding:8px 12px;border-radius:12px;border:1px solid '+(manualActive?'rgba(245,158,11,.5)':'var(--line2)')+';background:'+(manualActive?'rgba(245,158,11,.15)':'rgba(255,255,255,.05)')+';color:'+(manualActive?'#f59e0b':'var(--text)')+';font-size:12px;font-weight:800;cursor:pointer">'+(manualActive?'Manual ON (active)':'Manual ON')+'</button>';
    if(manualActive){
      h += '<button onclick="thermoControl(\''+moduleId+'\','+instId+',{clear_manual:true})" style="padding:8px 12px;border-radius:12px;border:1px solid rgba(245,158,11,.28);background:rgba(245,158,11,.08);color:#f59e0b;font-size:12px;font-weight:800;cursor:pointer">Clear Manual</button>';
    }
    h += '</div>';
    return h;
  }

  /**
   * Pause/resume button (engineer only).
   */
  function pauseBtn(instId, paused){
    return '<button onclick="togglePause('+instId+','+paused+')" style="width:100%;margin-top:2px;padding:8px;border-radius:9px;border:1px solid '+(paused?'rgba(245,158,11,.4)':'var(--line2)')+';background:'+(paused?'rgba(245,158,11,.1)':'rgba(255,255,255,.03)')+';color:'+(paused?'#f59e0b':'var(--muted2)')+';font-size:12px;font-weight:800;cursor:pointer">'+(paused?'▶ Resume':'⏸ Pause Automation')+'</button>';
  }

  /**
   * Setpoint control: − / value / + row.
   */
  function setpointControl(instId, moduleId, value, delta, useDelta){
    var h = '<div style="display:flex;align-items:center;gap:6px;margin-top:5px">';
    if(useDelta){
      h += '<button onclick="thermoControl(\''+moduleId+'\','+instId+',{setpoint_delta:'+-delta+'})" style="padding:2px 10px;border-radius:8px;border:1px solid var(--line2);background:rgba(255,255,255,.05);color:var(--text);font-size:14px;font-weight:800;cursor:pointer">−</button>';
      h += '<span style="font-size:16px;font-weight:900;color:#f5c842;min-width:38px;text-align:center">'+value.toFixed(1)+'°</span>';
      h += '<button onclick="thermoControl(\''+moduleId+'\','+instId+',{setpoint_delta:'+delta+'})" style="padding:2px 10px;border-radius:8px;border:1px solid var(--line2);background:rgba(255,255,255,.05);color:var(--text);font-size:14px;font-weight:800;cursor:pointer">+</button>';
    } else {
      h += '<button onclick="thermoControl(\''+moduleId+'\','+instId+',{setpoint:'+(Math.round((value-delta)*10)/10)+'})" style="padding:2px 10px;border-radius:8px;border:1px solid var(--line2);background:rgba(255,255,255,.05);color:var(--text);font-size:14px;font-weight:800;cursor:pointer">−</button>';
      h += '<span style="font-size:16px;font-weight:900;color:#f5c842;min-width:38px;text-align:center">'+value.toFixed(1)+'°</span>';
      h += '<button onclick="thermoControl(\''+moduleId+'\','+instId+',{setpoint:'+(Math.round((value+delta)*10)/10)+'})" style="padding:2px 10px;border-radius:8px;border:1px solid var(--line2);background:rgba(255,255,255,.05);color:var(--text);font-size:14px;font-weight:800;cursor:pointer">+</button>';
    }
    h += '</div>';
    return h;
  }

  /**
   * Info card: bordered box with label + value (used in thermostat, etc.)
   */
  function infoCard(label, value, color){
    return '<div style="border:1px solid var(--line);background:rgba(255,255,255,.03);border-radius:12px;padding:10px"><div style="font-size:10px;color:var(--muted2);font-weight:800;letter-spacing:.04em;text-transform:uppercase">'+escHtml(label)+'</div><div style="margin-top:5px;font-size:14px;font-weight:900;color:'+(color||'var(--text)')+'">'+escHtml(value)+'</div></div>';
  }

  /**
   * Detail row: label on left, value on right, with top border.
   */
  function detailRow(label, value, valueColor){
    return '<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 0;border-top:1px solid var(--line)"><span style="font-weight:700">'+escHtml(label)+'</span><span style="font-weight:800;font-size:14px;color:'+(valueColor||'var(--text)')+'">'+escHtml(value)+'</span></div>';
  }

  // ── Thermo control helper (global) ──────────────────────────────────
  window.thermoControl = function(moduleId, id, payload){
    return api('/automation/'+moduleId+'/'+id+'/control',{method:'POST',body:JSON.stringify(payload)})
      .catch(function(e){ toast('Cannot control '+moduleId); })
      .finally(function(){ setTimeout(function(){ rerenderInstance(id); }, 220); });
  };

  // ── Pause toggle (global) ───────────────────────────────────────────
  window.togglePause = function(id, cur){
    api('/automation/override/'+id,{method:'POST',body:JSON.stringify({paused:!cur})})
      .catch(function(e){ toast('Error: '+e.message); })
      .finally(function(){ rerenderInstance(id); });
  };

  // ── Exports ─────────────────────────────────────────────────────────
  // -- SVG dials / rings -------------------------------------------------------
  function clampPercent(value){
    var n = Number(value);
    if (!isFinite(n)) return 0;
    return Math.max(0, Math.min(100, n));
  }

  function dialSvg(opts){
    opts = opts || {};
    var size = Number(opts.size) || 120;
    var stroke = Number(opts.stroke) || 10;
    var r = Math.max(1, (size - stroke) / 2 - 2);
    var c = 2 * Math.PI * r;
    var pct = clampPercent(opts.percent);
    var dash = (pct / 100) * c;
    var color = opts.color || 'var(--blue)';
    var track = opts.track || 'rgba(255,255,255,.09)';
    var center = opts.center || '';
    var active = !!opts.active;
    var style = 'width:' + size + 'px;height:' + size + 'px;';
    if (opts.glow) style += '--dial-glow:' + esc(color) + ';';
    var mid = size / 2;
    return '<div class="ui-dial' + (active ? ' active' : '') + '" style="' + style + '">'
      + '<svg viewBox="0 0 ' + size + ' ' + size + '" width="' + size + '" height="' + size + '" aria-hidden="true">'
      + '<circle cx="' + mid + '" cy="' + mid + '" r="' + r.toFixed(2) + '" fill="none" stroke="' + esc(track) + '" stroke-width="' + stroke + '"/>'
      + '<circle class="ui-dial-ring" cx="' + mid + '" cy="' + mid + '" r="' + r.toFixed(2) + '" fill="none" stroke="' + esc(color) + '" stroke-width="' + stroke + '" stroke-linecap="round" stroke-dasharray="' + dash.toFixed(2) + ' ' + c.toFixed(2) + '" transform="rotate(-90 ' + mid + ' ' + mid + ')"/>'
      + '</svg>'
      + '<div class="ui-dial-center">' + center + '</div>'
      + '</div>';
  }

  function thermoDial(opts){
    opts = opts || {};
    var mode = String(opts.mode || 'heating').toLowerCase();
    var color = mode === 'cooling' ? '#1d8cff' : mode === 'off' ? 'var(--muted2)' : '#f5c842';
    var min = Number.isFinite(Number(opts.min)) ? Number(opts.min) : 5;
    var max = Number.isFinite(Number(opts.max)) ? Number(opts.max) : 35;
    var sp = Number(opts.setpoint);
    if (!Number.isFinite(sp)) sp = 21;
    var hasTemp = opts.temp !== null && opts.temp !== undefined && String(opts.temp).trim() !== '' && Number.isFinite(Number(opts.temp));
    var temp = hasTemp ? Number(opts.temp) : null;
    var pct = clampPercent(((sp - min) / Math.max(1, max - min)) * 100);
    var big = temp !== null ? temp.toFixed(1) : (opts.outputOn ? 'ON' : 'OFF');
    var unit = temp !== null ? '<span class="ui-dial-unit">\u00b0</span>' : '';
    var sub = opts.sub || (opts.setpoint === null || opts.setpoint === undefined ? '' : ('SET ' + sp.toFixed(1) + '\u00b0'));
    var center = '<div class="ui-dial-big">' + esc(big) + unit + '</div>'
      + (sub ? '<div class="ui-dial-sub">' + esc(sub) + '</div>' : '');
    return dialSvg({
      size: opts.size || 132,
      stroke: opts.stroke || 11,
      percent: pct,
      color: color,
      center: center,
      active: !!opts.outputOn,
      glow: true,
    });
  }

  function dialRing(opts){
    opts = opts || {};
    var value = Math.round(clampPercent(opts.value));
    var color = opts.color || (value > 0 ? '#f5c842' : 'var(--muted2)');
    var center = '<div class="ui-dial-big">' + value + '<span class="ui-dial-unit">%</span></div>'
      + '<div class="ui-dial-sub">' + esc(opts.label || (value > 0 ? 'OUTPUT' : 'OFF')) + '</div>';
    return dialSvg({
      size: opts.size || 96,
      stroke: opts.stroke || 9,
      percent: value,
      color: color,
      center: center,
      active: value > 0,
      glow: true,
    });
  }

  // -- Sparkline / Energy flow -------------------------------------------------
  function formatFlowWatts(value){
    var n = Number(value);
    if (!Number.isFinite(n)) return '--';
    if (Math.abs(n) >= 1000) return (n / 1000).toFixed(1) + ' kW';
    return Math.round(n) + ' W';
  }

  function sparkline(values, opts){
    opts = opts || {};
    var raw = Array.isArray(values) ? values : [];
    var parsed = raw.map(function (item) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        var v = Number(item.v != null ? item.v : item.value);
        var ts = Number(item.ts);
        return { v: v, ts: Number.isFinite(ts) ? ts : null };
      }
      return { v: Number(item), ts: null };
    }).filter(function (p) { return Number.isFinite(p.v); });
    if (parsed.length < 2) return '';

    var width = Number(opts.width) || 320;
    var height = Number(opts.height) || 52;
    var pad = 4;
    var minV = Math.min.apply(null, parsed.map(function (p) { return p.v; }));
    var maxV = Math.max.apply(null, parsed.map(function (p) { return p.v; }));
    var range = (maxV - minV) || 1;
    var haveTs = parsed.every(function (p) { return Number.isFinite(p.ts); });
    var minTs = haveTs ? Math.min.apply(null, parsed.map(function (p) { return p.ts; })) : 0;
    var maxTs = haveTs ? Math.max.apply(null, parsed.map(function (p) { return p.ts; })) : 0;
    var coords = parsed.map(function (p, i) {
      var x = haveTs && maxTs > minTs
        ? pad + ((p.ts - minTs) / (maxTs - minTs)) * (width - 2 * pad)
        : pad + (i / (parsed.length - 1)) * (width - 2 * pad);
      var y = height - pad - ((p.v - minV) / range) * (height - 2 * pad);
      return [x, y];
    });
    var line = coords.map(function (c) { return c[0].toFixed(1) + ',' + c[1].toFixed(1); }).join(' ');
    var baseline = height - pad;
    var area = pad + ',' + baseline + ' ' + line + ' ' + (width - pad) + ',' + baseline;
    var color = opts.color || 'var(--blue)';
    var fill = opts.fill || 'rgba(29,140,255,.12)';
    var last = coords[coords.length - 1];
    return '<svg class="ui-spark" viewBox="0 0 ' + width + ' ' + height + '" preserveAspectRatio="none" aria-hidden="true" style="display:block;width:100%;height:' + height + 'px">'
      + '<polygon points="' + area + '" fill="' + esc(fill) + '" stroke="none"/>'
      + '<polyline points="' + line + '" fill="none" stroke="' + esc(color) + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>'
      + '<circle cx="' + last[0].toFixed(1) + '" cy="' + last[1].toFixed(1) + '" r="3" fill="' + esc(color) + '"/>'
      + '</svg>';
  }

  function staleBanner(stale){
    if (window.ElarisStaleBanner && typeof window.ElarisStaleBanner.html === 'function') {
      return window.ElarisStaleBanner.html(stale);
    }
    return '';
  }

  function energyFlow(opts){
    opts = opts || {};
    function power(v) {
      if (v === null || v === undefined || String(v).trim() === '') return null;
      var n = Number(v);
      return Number.isFinite(n) ? Math.max(0, n) : null;
    }
    var importW = power(opts.importW);
    var exportW = power(opts.exportW);
    var homeW = power(opts.homeW);
    if (homeW === null && (importW !== null || exportW !== null)) homeW = (importW || 0) + (exportW || 0);
    var hasSolar = opts.hasSolar === true || (exportW !== null && exportW > 0) || opts.showSolar === true;

    var W = 360;
    var H = 156;
    var gridColor = importW > 0 ? '#f59e0b' : 'var(--muted2)';
    var solarColor = exportW > 0 ? '#22d97a' : 'var(--muted2)';
    var homeColor = (homeW || 0) > 0 ? '#38bdf8' : 'var(--muted2)';
    var gridY = hasSolar ? 44 : 78;
    var solarY = 112;
    var homeY = 78;
    var gridX = 62;
    var solarX = 62;
    var homeX = 296;

    function node(x, y, color, value, label) {
      return '<g class="ef-node">'
        + '<circle cx="' + x + '" cy="' + y + '" r="25" fill="rgba(255,255,255,.04)" stroke="' + esc(color) + '" stroke-opacity=".45" stroke-width="1.5"/>'
        + '<text x="' + x + '" y="' + (y + 4) + '" text-anchor="middle" font-size="11" font-weight="800" fill="' + esc(color) + '">' + esc(formatFlowWatts(value)) + '</text>'
        + '<text x="' + x + '" y="' + (y + 43) + '" text-anchor="middle" font-size="9" font-weight="800" letter-spacing=".8" fill="var(--muted2)">' + esc(label) + '</text>'
        + '</g>';
    }

    function flowPath(d, color, active) {
      return '<path d="' + d + '" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="2" stroke-linecap="round"/>'
        + '<path class="ef-flow' + (active ? ' active' : '') + '" d="' + d + '" fill="none" stroke="' + esc(color) + '" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="7 9"/>';
    }

    var svg = '<svg class="ef-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Energy flow">';
    if (hasSolar) {
      svg += flowPath('M 89 44 Q 188 44 270 68', gridColor, importW !== null && importW > 0);
      svg += flowPath('M 89 112 Q 188 112 270 88', solarColor, exportW !== null && exportW > 0);
      svg += node(gridX, gridY, gridColor, importW, 'GRID');
      svg += node(solarX, solarY, solarColor, exportW, 'SOLAR');
      svg += node(homeX, homeY, homeColor, homeW, 'HOME');
    } else {
      svg += flowPath('M 89 78 L 270 78', gridColor, importW !== null && importW > 0);
      svg += node(gridX, gridY, gridColor, importW, 'GRID');
      svg += node(homeX, homeY, homeColor, homeW, 'HOME');
    }
    svg += '</svg>';
    return '<div class="energy-flow">' + svg + '</div>';
  }

  window.W = {
    esc: escHtml,
    cardHeader: cardHeader,
    chipRow: chipRow,
    miniStat: miniStat,
    statGrid: statGrid,
    modeBtnRow: modeBtnRow,
    thermoModeBtns: thermoModeBtns,
    manualControlRow: manualControlRow,
    pauseBtn: pauseBtn,
    setpointControl: setpointControl,
    infoCard: infoCard,
    detailRow: detailRow,
    dialSvg: dialSvg,
    thermoDial: thermoDial,
    dialRing: dialRing,
    sparkline: sparkline,
    energyFlow: energyFlow,
    staleBanner: staleBanner,
  };

})();
