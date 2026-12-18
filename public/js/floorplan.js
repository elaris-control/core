'use strict';
// public/js/floorplan.js — Floor Plan page logic (floors, markers, shapes, zoom/pan, controls).
(function () {
  'use strict';
  var H = window.FloorplanHelpers;
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var siteId = null, canEdit = false;
  var sites = [], ios = [], iosById = {}, scenes = [];
  var states = {}, stateTs = {}, overrides = {};
  var layout = H.defaultLayout(), savedLayout = null;
  var editMode = false, dirty = false;
  var activeFloorIndex = 0, popoverIoId = null, popoverRoomId = null;
  var selectedIoIds = new Set();
  var undoStack = [], redoStack = [], inputUndoKey = null, inputUndoTs = 0;
  var snapEnabled = false;
  var view = { scale: 1, tx: 0, ty: 0 };
  var dragging = null, panning = null, pinch = null, suppressClick = false;
  var pointers = {};
  var pollTimer = null, lastOverrideFetch = 0;

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function $(id) { return document.getElementById(id); }
  async function api(path, opts) {
    var r = await fetch('/api' + path, { credentials: 'include', headers: { 'Content-Type': 'application/json' }, ...(opts || {}) });
    var d = await r.json().catch(function () { return {}; });
    if (!r.ok) { var err = new Error(d.error || ('HTTP ' + r.status)); err.status = r.status; err.body = d; throw err; }
    return d;
  }
  function clampNumber(value, min, max, fallback) {
    if (value === undefined || value === null || value === '') return fallback;
    var n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }
  function hexToRgba(hex, alpha) {
    var h = String(hex || '').replace('#', '');
    if (h.length !== 6) return 'rgba(148,163,184,' + alpha + ')';
    var r = parseInt(h.slice(0, 2), 16);
    var g = parseInt(h.slice(2, 4), 16);
    var b = parseInt(h.slice(4, 6), 16);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return 'rgba(148,163,184,' + alpha + ')';
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
  }

  function activeFloor() {
    var floors = layout.floors || [];
    if (!floors.length) {
      var f = { id: 'floor-1', name: 'Floor 1', background: null, bg_fit: 'stretch', markers: [], shapes: [], scenes: [] };
      layout.floors = [f];
      activeFloorIndex = 0;
      return f;
    }
    activeFloorIndex = Math.max(0, Math.min(activeFloorIndex, floors.length - 1));
    return floors[activeFloorIndex];
  }
  function findShape(shapeId) {
    var floor = activeFloor();
    return (floor.shapes || []).find(function (s) { return String(s.id) === String(shapeId); }) || null;
  }
  function valueFor(io) {
    if (!io) return '';
    return states[io.id] !== undefined ? states[io.id] : '';
  }
  function overrideOf(ioId) {
    if (ioId === null || ioId === undefined) return null;
    var ov = overrides[String(ioId)] || overrides[ioId];
    return (ov && ov.active !== false) ? ov : null;
  }
  function isForced(ioId) { return !!overrideOf(ioId); }
  function updatedTextFor(ioId) {
    var ts = stateTs[ioId];
    return ts ? ('Updated ' + H.formatLastUpdated(ts, Date.now())) : 'No state yet';
  }
  function snapshotLayout() { return JSON.stringify(layout); }
  function pushUndo() {
    undoStack.push(snapshotLayout());
    if (undoStack.length > 40) undoStack.shift();
    redoStack = [];
    syncUndoButtons();
  }
  function beginInputUndo(key) {
    var now = Date.now();
    if (inputUndoKey === key && (now - inputUndoTs) < 1200) { inputUndoTs = now; return; }
    pushUndo();
    inputUndoKey = key;
    inputUndoTs = now;
  }
  function recomputeDirty() {
    dirty = !savedLayout || JSON.stringify(layout) !== JSON.stringify(savedLayout);
  }
  function restoreSnapshot(snapshot) {
    try { layout = JSON.parse(snapshot); } catch (e) { return; }
    activeFloorIndex = Math.max(0, Math.min(activeFloorIndex, (layout.floors || []).length - 1));
    selectedIoIds = new Set();
    closePopover();
    renderAll();
    recomputeDirty();
    updateSaveStatus();
  }
  function undo() {
    if (!editMode || !undoStack.length) return;
    redoStack.push(snapshotLayout());
    restoreSnapshot(undoStack.pop());
    syncUndoButtons();
  }
  function redo() {
    if (!editMode || !redoStack.length) return;
    undoStack.push(snapshotLayout());
    restoreSnapshot(redoStack.pop());
    syncUndoButtons();
  }
  function syncUndoButtons() {
    var u = $('fpUndoBtn'), r = $('fpRedoBtn');
    if (u) u.disabled = !undoStack.length;
    if (r) r.disabled = !redoStack.length;
  }
  function stageRect() {
    var stage = $('fpStage');
    return stage ? stage.getBoundingClientRect() : { left: 0, top: 0, width: 1, height: 1 };
  }
  function focusMarker(m) {
    if (!m) return;
    var rect = stageRect();
    var w = rect.width || 1, h = rect.height || 1;
    var scale = 2;
    var tx = w / 2 - Number(m.x) * w * scale;
    var ty = h / 2 - Number(m.y) * h * scale;
    view = H.clampView({ scale: scale, tx: tx, ty: ty }, w, h);
    applyView();
  }
  function worldPoint(e) {
    var world = $('fpWorld');
    var rect = world.getBoundingClientRect();
    return {
      x: rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5,
      y: rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5
    };
  }

  // ── View (zoom / pan) ───────────────────────────────────────────────────────
  function applyView() {
    var stage = $('fpStage'), world = $('fpWorld');
    if (!stage || !world) return;
    var rect = stage.getBoundingClientRect();
    view = H.clampView(view, rect.width || 1, rect.height || 1);
    world.style.transform = 'translate(' + view.tx + 'px,' + view.ty + 'px) scale(' + view.scale + ')';
    var label = $('fpZoomLabel');
    if (label) label.textContent = Math.round(view.scale * 100) + '%';
  }
  function resetView() {
    view = { scale: 1, tx: 0, ty: 0 };
    applyView();
  }
  function zoomBy(factor, px, py) {
    var stage = $('fpStage');
    if (!stage) return;
    var rect = stage.getBoundingClientRect();
    var x = Number.isFinite(Number(px)) ? Number(px) : rect.width / 2;
    var y = Number.isFinite(Number(py)) ? Number(py) : rect.height / 2;
    view = H.zoomAtPoint(view, view.scale * factor, x, y, rect.width || 1, rect.height || 1);
    applyView();
  }

  // ── Floor tabs & rendering ──────────────────────────────────────────────────
  function renderFloorTabs() {
    var tabs = $('floorTabs');
    if (!tabs) return;
    var html = (layout.floors || []).map(function (f, i) {
      var display = (f.name && String(f.name).trim()) ? String(f.name).trim() : ('Floor ' + (i + 1));
      return '<button type="button" class="fp-floor-tab' + (i === activeFloorIndex ? ' active' : '') + '" data-floor-idx="' + i + '" title="' + esc(display) + '">' + esc(display) + '</button>';
    }).join('');
    if (editMode) html += '<button type="button" class="fp-floor-tab fp-floor-add" id="fpAddFloorBtn" title="Add floor">+ Floor</button>';
    tabs.innerHTML = html;
  }

  function renderShapes(floor) {
    var shapesLayer = $('fpShapes'), svg = $('fpLines');
    if (!shapesLayer || !svg) return;
    shapesLayer.innerHTML = '';
    svg.innerHTML = '';
    (floor.shapes || []).forEach(function (shape) {
      var color = H.sanitizeColor(shape.color) || H.DEFAULT_COLORS[shape.type] || '#94a3b8';
      if (shape.type === 'line') {
        var line = document.createElementNS(SVG_NS, 'line');
        line.setAttribute('x1', String(shape.x1 * 1000));
        line.setAttribute('y1', String(shape.y1 * 1000));
        line.setAttribute('x2', String(shape.x2 * 1000));
        line.setAttribute('y2', String(shape.y2 * 1000));
        line.setAttribute('stroke', color);
        line.setAttribute('stroke-width', '3');
        line.setAttribute('stroke-linecap', 'round');
        line.setAttribute('vector-effect', 'non-scaling-stroke');
        line.setAttribute('data-shape-id', shape.id);
        svg.appendChild(line);
        if (editMode) {
          [['1', shape.x1, shape.y1], ['2', shape.x2, shape.y2]].forEach(function (entry) {
            var handle = document.createElement('div');
            handle.className = 'fp-line-handle';
            handle.dataset.shapeId = shape.id;
            handle.dataset.lineEnd = entry[0];
            handle.style.left = (entry[1] * 100) + '%';
            handle.style.top = (entry[2] * 100) + '%';
            shapesLayer.appendChild(handle);
          });
        }
      } else if (shape.type === 'room') {
        var room = document.createElement('div');
        room.className = 'fp-shape fp-room';
        room.dataset.shapeId = shape.id;
        room.style.left = (shape.x * 100) + '%';
        room.style.top = (shape.y * 100) + '%';
        room.style.width = (shape.w * 100) + '%';
        room.style.height = (shape.h * 100) + '%';
        room.style.borderColor = color;
        room.style.background = hexToRgba(color, 0.10);
        room.innerHTML = '<span class="fp-room-label">' + esc(shape.label || '') + '</span>'
          + '<span class="fp-room-summary"></span>'
          + (editMode ? '<span class="fp-room-resize" title="Resize room"></span>' : '');
        shapesLayer.appendChild(room);
      } else if (shape.type === 'label') {
        var lbl = document.createElement('div');
        lbl.className = 'fp-shape fp-text-label';
        lbl.dataset.shapeId = shape.id;
        lbl.style.left = (shape.x * 100) + '%';
        lbl.style.top = (shape.y * 100) + '%';
        lbl.style.color = color;
        lbl.textContent = shape.label || '';
        shapesLayer.appendChild(lbl);
      }
    });
  }

  function updateShapeVisual(shape) {
    if (!shape) return;
    if (shape.type === 'line') {
      var line = $('fpLines') ? $('fpLines').querySelector('line[data-shape-id="' + shape.id + '"]') : null;
      if (line) {
        line.setAttribute('x1', String(shape.x1 * 1000));
        line.setAttribute('y1', String(shape.y1 * 1000));
        line.setAttribute('x2', String(shape.x2 * 1000));
        line.setAttribute('y2', String(shape.y2 * 1000));
      }
      [['1', shape.x1, shape.y1], ['2', shape.x2, shape.y2]].forEach(function (entry) {
        var handle = $('fpShapes') ? $('fpShapes').querySelector('.fp-line-handle[data-shape-id="' + shape.id + '"][data-line-end="' + entry[0] + '"]') : null;
        if (handle) {
          handle.style.left = (entry[1] * 100) + '%';
          handle.style.top = (entry[2] * 100) + '%';
        }
      });
      return;
    }
    var el = $('fpShapes') ? $('fpShapes').querySelector('.fp-shape[data-shape-id="' + shape.id + '"]') : null;
    if (!el) return;
    if (shape.type === 'room') {
      el.style.left = (shape.x * 100) + '%';
      el.style.top = (shape.y * 100) + '%';
      el.style.width = (shape.w * 100) + '%';
      el.style.height = (shape.h * 100) + '%';
    } else if (shape.type === 'label') {
      el.style.left = (shape.x * 100) + '%';
      el.style.top = (shape.y * 100) + '%';
    }
  }

  function markerState(io, raw) {
    return {
      forced: isForced(io.id),
      stale: states[io.id] !== undefined && H.isStaleState(stateTs[io.id], Date.now()),
      alarm: H.isAlarmLike(io) && H.isOn(io, raw),
      inputActive: H.isInputActive(io, raw),
      mode: H.climateModeOf(io, ios, states),
    };
  }
  function applyMarkerState(el, io, raw) {
    if (!el || !io) return;
    var st = markerState(io, raw);
    el.classList.toggle('is-on', H.isBinary(io) && H.isOn(io, raw));
    el.classList.toggle('is-alert', st.alarm);
    el.classList.toggle('is-active', st.inputActive && !st.alarm);
    el.classList.toggle('is-heating', st.mode === 'heat');
    el.classList.toggle('is-cooling', st.mode === 'cool');
    el.classList.toggle('is-forced', st.forced);
    el.classList.toggle('is-stale', st.stale);
    var badge = el.querySelector('.fp-marker-badge');
    if (!badge) return;
    if (st.alarm) { badge.style.display = ''; badge.textContent = 'ALERT'; badge.className = 'fp-marker-badge alert'; }
    else if (st.forced) { badge.style.display = ''; badge.textContent = 'FORCED'; badge.className = 'fp-marker-badge forced'; }
    else if (st.stale) { badge.style.display = ''; badge.textContent = 'STALE'; badge.className = 'fp-marker-badge stale'; }
    else { badge.style.display = 'none'; badge.textContent = ''; badge.className = 'fp-marker-badge'; }
  }

  function updateRoomSummaries() {
    var floor = activeFloor();
    (floor.shapes || []).forEach(function (shape) {
      if (shape.type !== 'room') return;
      var el = $('fpShapes') ? $('fpShapes').querySelector('.fp-room[data-shape-id="' + shape.id + '"]') : null;
      if (!el) return;
      var summary = H.roomSummary(shape, floor, ios, states);
      var sumEl = el.querySelector('.fp-room-summary');
      if (sumEl) sumEl.textContent = summary.text || '';
      el.classList.toggle('is-alert', summary.alerts > 0);
    });
  }

  function renderMarkers(floor) {
    var world = $('fpWorld');
    if (!world) return;
    world.querySelectorAll('.fp-marker').forEach(function (el) { el.remove(); });
    var markers = Array.isArray(floor.markers) ? floor.markers : [];
    markers.forEach(function (m) {
      var io = iosById[Number(m.io_id)];
      if (!io && !editMode) return;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.ioId = String(m.io_id);
      btn.style.left = (Number(m.x) * 100).toFixed(2) + '%';
      btn.style.top = (Number(m.y) * 100).toFixed(2) + '%';
      if (!io) {
        var orphanSelected = editMode && selectedIoIds.has(Number(m.io_id));
        btn.className = 'fp-marker edit is-orphan' + (orphanSelected ? ' selected' : '');
        btn.dataset.orphan = '1';
        btn.title = 'Missing IO #' + m.io_id;
        btn.innerHTML = '<span class="fp-marker-dot">\u26A0</span>'
          + '<span class="fp-marker-label">' + esc((m.label || ('IO #' + m.io_id)) + ' (missing)') + '</span>'
          + '<span class="fp-marker-val">\u2014</span>'
          + '<span class="fp-marker-badge" style="display:none"></span>'
          + (editMode ? '<span class="fp-marker-remove" data-remove-io="' + Number(m.io_id) + '" title="Remove marker">\u2715</span>' : '');
        world.appendChild(btn);
        return;
      }
      var raw = valueFor(io);
      var cls = 'fp-marker'
        + (editMode ? ' edit' : '')
        + (H.isAnalog(io) ? ' is-ao' : '')
        + (H.isCoverState(io) ? ' is-cover' : '')
        + (editMode && selectedIoIds.has(Number(io.id)) ? ' selected' : '');
      btn.className = cls;
      btn.title = H.ioName(io) + (editMode ? ' - drag to move' : '');
      btn.innerHTML = '<span class="fp-marker-dot">' + H.markerIcon(io) + '</span>'
        + '<span class="fp-marker-label">' + esc(H.markerLabel(m, io)) + '</span>'
        + '<span class="fp-marker-val">' + esc(H.formatValue(io, raw)) + '</span>'
        + '<span class="fp-marker-badge" style="display:none"></span>'
        + (editMode ? '<span class="fp-marker-remove" data-remove-io="' + Number(io.id) + '" title="Remove marker">\u2715</span>' : '');
      world.appendChild(btn);
      applyMarkerState(btn, io, raw);
    });
  }

  function updateMarkerValues() {
    var world = $('fpWorld');
    if (!world) return;
    var floor = activeFloor();
    (floor.markers || []).forEach(function (m) {
      var io = iosById[Number(m.io_id)];
      if (!io) return;
      var el = world.querySelector('.fp-marker[data-io-id="' + Number(io.id) + '"]');
      if (!el) return;
      var raw = valueFor(io);
      var valEl = el.querySelector('.fp-marker-val');
      if (valEl) valEl.textContent = H.formatValue(io, raw);
      applyMarkerState(el, io, raw);
    });
    updateRoomSummaries();
    if (popoverRoomId) renderRoomPopover();
  }

  function renderStage() {
    var stage = $('fpStage'), world = $('fpWorld');
    if (!stage || !world) return;
    var floor = activeFloor();
    stage.classList.toggle('edit-mode', editMode);
    world.classList.toggle('edit', editMode);
    world.style.backgroundImage = floor.background ? 'url("' + floor.background + '")' : '';
    var fit = H.sanitizeBgFit(floor.bg_fit);
    world.style.backgroundSize = fit === 'contain' ? 'contain' : fit === 'cover' ? 'cover' : '100% 100%';
    world.classList.toggle('has-bg', !!floor.background);
    var title = $('fpTitleOverlay');
    if (title) title.textContent = (floor.name && String(floor.name).trim()) ? String(floor.name).trim() : ('Floor ' + (activeFloorIndex + 1));
    var empty = $('fpEmpty');
    if (empty) empty.style.display = ((floor.markers || []).length ? 'none' : 'flex');
    renderShapes(floor);
    renderMarkers(floor);
    updateMarkerValues();
    renderSceneBar();
    applyView();
    updateLightsButton();
  }

  function renderAll() {
    renderFloorTabs();
    renderStage();
    renderEditSide();
    syncButtons();
    syncUndoButtons();
  }

  function updateLightsButton() {
    var btn = $('fpLightsOffBtn');
    if (!btn) return;
    var lights = (canEdit && !editMode) ? H.collectFloorLights(activeFloor(), ios) : [];
    if (lights.length) {
      btn.style.display = '';
      btn.textContent = '\uD83D\uDCA1 Lights off (' + lights.length + ')';
    } else {
      btn.style.display = 'none';
    }
  }

  // ── Edit side panel ─────────────────────────────────────────────────────────
  function renderEditSide() {
    var side = $('fpSide');
    if (!side) return;
    if (!editMode) { side.classList.remove('show'); side.innerHTML = ''; return; }
    side.classList.add('show');
    var floor = activeFloor();
    var q = String(($('fpIoSearch') && $('fpIoSearch').value) || '').trim().toLowerCase();

    var placedRows = (floor.markers || []).map(function (m) {
      var io = iosById[Number(m.io_id)];
      return '<div class="fp-placed-row" data-io-id="' + Number(m.io_id) + '">'
        + '<input type="text" value="' + esc(m.label || '') + '" placeholder="' + esc(io ? H.ioName(io) : ('IO #' + m.io_id)) + '" data-label-io="' + Number(m.io_id) + '" maxlength="60">'
        + (io ? '' : '<span class="fp-missing-note" title="IO not found in this site">missing</span>')
        + '<button type="button" class="del" data-del-io="' + Number(m.io_id) + '" title="Remove marker">\u2715</button>'
        + '</div>';
    }).join('') || '<div class="fp-hint">No markers placed on this floor yet. Add an IO below.</div>';

    var placed = {};
    (floor.markers || []).forEach(function (m) { placed[Number(m.io_id)] = true; });
    var filtered = ios.filter(function (io) {
      if (!q) return true;
      return [io.name, io.key, io.device_id, io.type].some(function (v) { return String(v || '').toLowerCase().includes(q); });
    });
    var ioRows = filtered.map(function (io) {
      var already = !!placed[Number(io.id)];
      return '<div class="fp-io-row">'
        + '<span>' + H.markerIcon(io) + '</span>'
        + '<span class="name" title="' + esc(H.ioName(io)) + '">' + esc(H.ioName(io)) + '</span>'
        + '<span class="mini">' + esc(io.type || '') + '</span>'
        + '<button type="button" class="add" data-add-io="' + Number(io.id) + '" ' + (already ? 'disabled' : '') + '>' + (already ? 'Placed' : '+ Add') + '</button>'
        + '</div>';
    }).join('') || '<div class="fp-hint">No matching IOs.</div>';

    var shapeRows = (floor.shapes || []).map(function (s) {
      var color = H.sanitizeColor(s.color) || H.DEFAULT_COLORS[s.type] || '#94a3b8';
      return '<div class="fp-shape-row" data-shape-id="' + esc(s.id) + '">'
        + (s.type === 'line'
          ? '<span class="fp-shape-kind">Line</span>'
          : '<input type="text" value="' + esc(s.label || '') + '" placeholder="' + (s.type === 'room' ? 'Room name' : 'Label text') + '" data-shape-label="' + esc(s.id) + '" maxlength="60">')
        + '<input type="color" value="' + esc(color) + '" data-shape-color="' + esc(s.id) + '" title="Colour">'
        + '<button type="button" class="del" data-del-shape="' + esc(s.id) + '" title="Remove shape">\u2715</button>'
        + '</div>';
    }).join('') || '<div class="fp-hint">No shapes yet. Add rooms, labels or lines to sketch the floor.</div>';

    var otherSites = (sites || []).filter(function (s) { return Number(s.id) !== Number(siteId); });
    var copyOptions = otherSites.map(function (s) {
      return '<option value="' + Number(s.id) + '">' + esc(s.name || ('Site ' + s.id)) + '</option>';
    }).join('');
    var copyBlock = otherSites.length
      ? '<select id="fpCopySite">' + copyOptions + '</select>'
        + '<button type="button" class="fp-mini-btn" id="fpCopyBtn">Copy layout to site</button>'
      : '<div class="fp-hint">No other accessible sites to copy to.</div>';

    var fit = H.sanitizeBgFit(floor.bg_fit);
    var sceneCheckboxes = (scenes || []).map(function (sc) {
      var on = (floor.scenes || []).indexOf(Number(sc.id)) >= 0;
      return '<label class="fp-check-row"><input type="checkbox" data-scene-toggle="' + Number(sc.id) + '"' + (on ? ' checked' : '') + '> '
        + esc(sc.icon || '\uD83C\uDFAC') + ' ' + esc(sc.name || ('Scene #' + sc.id)) + '</label>';
    }).join('') || '<div class="fp-hint">No scenes for this site.</div>';
    var selectedCount = selectedIoIds.size;

    side.innerHTML =
      '<div class="fp-edit-block">'
        + '<div class="fp-edit-title">Floor</div>'
        + '<input type="text" id="fpFloorNameInput" value="' + esc(floor.name || '') + '" placeholder="Floor name" maxlength="80">'
        + '<select id="fpBgFit" title="Background fit">'
        + '<option value="stretch"' + (fit === 'stretch' ? ' selected' : '') + '>Stretch to fill (can distort)</option>'
        + '<option value="contain"' + (fit === 'contain' ? ' selected' : '') + '>Fit inside (keep proportions)</option>'
        + '<option value="cover"' + (fit === 'cover' ? ' selected' : '') + '>Cover / crop edges</option>'
        + '</select>'
        + '<div class="fp-hint">Optional background image. It is resized locally and saved with the layout.</div>'
        + '<div class="fp-mini-row">'
        + '<input type="file" id="fpBgFile" accept="image/*">'
        + (floor.background ? '<button type="button" class="fp-mini-btn danger" id="fpBgClear">Remove image</button>' : '')
        + '</div>'
        + '<div class="fp-mini-row">'
        + '<button type="button" class="fp-mini-btn" id="fpCopyFloorBtn">Duplicate floor</button>'
        + (layout.floors.length > 1 ? '<button type="button" class="fp-mini-btn danger" id="fpDeleteFloorBtn">Delete this floor</button>' : '')
        + '</div>'
        + '</div>'
      + '<div class="fp-edit-block">'
        + '<div class="fp-edit-title">Markers on plan</div>'
        + (selectedCount ? '<button type="button" class="fp-mini-btn danger" id="fpDeleteSelectedBtn">Remove selected (' + selectedCount + ')</button>' : '')
        + '<div class="fp-placed-list">' + placedRows + '</div>'
        + '<div class="fp-hint">Shift+click markers to select several; drag moves the selection. Arrow keys nudge; Delete removes selected.</div>'
        + '</div>'
      + '<div class="fp-edit-block">'
        + '<div class="fp-edit-title">Add IO marker</div>'
        + '<input type="search" id="fpIoSearch" value="' + esc(q) + '" placeholder="Search IO (name, key, device, type)">'
        + '<div class="fp-io-list">' + ioRows + '</div>'
        + '</div>'
      + '<div class="fp-edit-block">'
        + '<div class="fp-edit-title">Shapes</div>'
        + '<div class="fp-mini-row">'
        + '<button type="button" class="fp-mini-btn" id="fpAddRoomBtn">+ Room</button>'
        + '<button type="button" class="fp-mini-btn" id="fpAddLabelBtn">+ Label</button>'
        + '<button type="button" class="fp-mini-btn" id="fpAddLineBtn">+ Line</button>'
        + '</div>'
        + '<div class="fp-hint">Drag shapes on the plan to move them. Rooms show a live summary of markers inside them; tap a room in view mode for its devices.</div>'
        + '<div class="fp-shape-list">' + shapeRows + '</div>'
        + '</div>'
      + '<div class="fp-edit-block">'
        + '<div class="fp-edit-title">Scene buttons on this floor</div>'
        + sceneCheckboxes
        + '</div>'
      + '<div class="fp-edit-block">'
        + '<div class="fp-edit-title">Layout tools</div>'
        + '<label class="fp-check-row"><input type="checkbox" id="fpSnapToggle"' + (snapEnabled ? ' checked' : '') + '> Snap markers &amp; shapes to grid</label>'
        + '<div class="fp-mini-row">'
        + '<button type="button" class="fp-mini-btn" id="fpExportBtn">Export JSON</button>'
        + '<label class="fp-mini-btn" style="cursor:pointer">Import JSON<input type="file" id="fpImportFile" accept="application/json,.json" style="display:none"></label>'
        + '</div>'
        + copyBlock
        + '</div>';
  }

  // ── Scene buttons per floor ─────────────────────────────────────────────────
  function renderSceneBar() {
    var bar = $('fpSceneBar');
    if (!bar) return;
    var floor = activeFloor();
    var ids = Array.isArray(floor.scenes) ? floor.scenes : [];
    var byId = {};
    (scenes || []).forEach(function (sc) { byId[Number(sc.id)] = sc; });
    var chips = ids.map(function (id) {
      var sc = byId[Number(id)];
      if (!sc) return '';
      return '<button type="button" class="fp-scene-chip" data-scene-activate="' + Number(sc.id) + '">'
        + esc(sc.icon || '\uD83C\uDFAC') + ' ' + esc(sc.name || ('Scene #' + sc.id)) + '</button>';
    }).join('');
    if (!chips || editMode) { bar.style.display = 'none'; bar.innerHTML = ''; return; }
    bar.style.display = '';
    bar.innerHTML = chips;
  }
  async function activateScene(sceneId, btn) {
    if (!sceneId) return;
    if (btn) btn.disabled = true;
    try {
      await api('/scenes/' + Number(sceneId) + '/activate', { method: 'POST', body: JSON.stringify({}) });
      toast('Scene activated', true);
      await refreshStates();
      setTimeout(function () { refreshStates(); }, 600);
    } catch (e) {
      toast('Scene failed: ' + e.message, false);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ── Layout editing actions ──────────────────────────────────────────────────
  function updateFloorNameLive() {
    var floor = activeFloor();
    var display = (floor.name && String(floor.name).trim()) ? String(floor.name).trim() : ('Floor ' + (activeFloorIndex + 1));
    var overlay = $('fpTitleOverlay');
    if (overlay) overlay.textContent = display;
    var tab = $('floorTabs') ? $('floorTabs').querySelector('[data-floor-idx="' + activeFloorIndex + '"]') : null;
    if (tab) tab.textContent = display;
  }
  function addFloor() {
    if (!editMode) return;
    pushUndo();
    var floor = { id: H.newFloorId(layout.floors), name: 'Floor ' + (layout.floors.length + 1), background: null, bg_fit: 'stretch', markers: [], shapes: [], scenes: [] };
    layout.floors.push(floor);
    activeFloorIndex = layout.floors.length - 1;
    selectedIoIds = new Set();
    dirty = true;
    closePopover();
    view = { scale: 1, tx: 0, ty: 0 };
    renderAll();
  }
  function duplicateFloor() {
    if (!editMode) return;
    pushUndo();
    var src = activeFloor();
    var copy = H.cloneFloor(src, H.newFloorId(layout.floors), (src.name || 'Floor') + ' copy');
    layout.floors.push(copy);
    activeFloorIndex = layout.floors.length - 1;
    selectedIoIds = new Set();
    dirty = true;
    closePopover();
    view = { scale: 1, tx: 0, ty: 0 };
    renderAll();
  }
  function deleteFloor() {
    if (!editMode || layout.floors.length <= 1) return;
    var floor = activeFloor();
    if (!confirm('Delete floor "' + (floor.name || 'Floor') + '" and all its markers and shapes?')) return;
    pushUndo();
    layout.floors.splice(activeFloorIndex, 1);
    activeFloorIndex = Math.max(0, Math.min(activeFloorIndex, layout.floors.length - 1));
    selectedIoIds = new Set();
    dirty = true;
    closePopover();
    view = { scale: 1, tx: 0, ty: 0 };
    renderAll();
  }
  function addMarker(ioId) {
    var io = iosById[Number(ioId)];
    if (!io || !editMode) return;
    var floor = activeFloor();
    if ((floor.markers || []).some(function (m) { return Number(m.io_id) === Number(ioId); })) return;
    pushUndo();
    var n = floor.markers.length;
    var x = H.snapValue(0.16 + (n % 5) * 0.16, snapEnabled);
    var y = H.snapValue(0.24 + Math.floor(n / 5) * 0.18, snapEnabled);
    floor.markers.push({ io_id: Number(ioId), x: Math.min(0.92, x), y: Math.min(0.9, y), label: null });
    selectedIoIds = new Set([Number(ioId)]);
    dirty = true;
    renderStage();
    renderEditSide();
    updateSaveStatus();
  }
  function removeMarker(ioId) {
    pushUndo();
    var floor = activeFloor();
    floor.markers = (floor.markers || []).filter(function (m) { return Number(m.io_id) !== Number(ioId); });
    selectedIoIds.delete(Number(ioId));
    dirty = true;
    renderStage();
    renderEditSide();
    updateSaveStatus();
  }
  function removeSelectedMarkers() {
    if (!editMode || !selectedIoIds.size) return;
    pushUndo();
    var floor = activeFloor();
    floor.markers = (floor.markers || []).filter(function (m) { return !selectedIoIds.has(Number(m.io_id)); });
    selectedIoIds = new Set();
    dirty = true;
    renderStage();
    renderEditSide();
    updateSaveStatus();
  }
  function addShape(type) {
    if (!editMode) return;
    pushUndo();
    var floor = activeFloor();
    var n = floor.shapes.length;
    var color = H.DEFAULT_COLORS[type] || '#94a3b8';
    var shape;
    if (type === 'room') {
      var offset = (n % 4) * 0.04;
      shape = { id: H.newShapeId(floor, 'room'), type: 'room', x: 0.15 + offset, y: 0.15 + offset, w: 0.28, h: 0.2, label: 'Room', color: color };
    } else if (type === 'label') {
      shape = { id: H.newShapeId(floor, 'label'), type: 'label', x: 0.5, y: 0.5, label: 'Label', color: color };
    } else {
      shape = { id: H.newShapeId(floor, 'line'), type: 'line', x1: 0.25, y1: 0.4, x2: 0.65, y2: 0.4, color: color };
    }
    shape = H.clampShapeToStage(shape);
    floor.shapes.push(shape);
    dirty = true;
    renderShapes(floor);
    updateRoomSummaries();
    renderEditSide();
    updateSaveStatus();
  }
  function removeShape(shapeId) {
    pushUndo();
    var floor = activeFloor();
    floor.shapes = (floor.shapes || []).filter(function (s) { return String(s.id) !== String(shapeId); });
    dirty = true;
    renderShapes(floor);
    updateRoomSummaries();
    renderEditSide();
    updateSaveStatus();
  }
  function updateMarkerSelection() {
    var stage = $('fpStage');
    if (!stage) return;
    stage.querySelectorAll('.fp-marker').forEach(function (el) {
      var sel = editMode && selectedIoIds.has(Number(el.dataset.ioId));
      el.classList.toggle('selected', sel);
    });
  }

  // ── Popover & commands ──────────────────────────────────────────────────────
  function openPopover(ioId) {
    var io = iosById[Number(ioId)];
    if (!io) return;
    popoverIoId = Number(ioId);
    popoverRoomId = null;
    renderPopover();
    var pop = $('fpPopover');
    if (pop) pop.classList.add('show');
  }
  function openRoomPopover(shapeId) {
    var shape = findShape(shapeId);
    if (!shape || shape.type !== 'room') return;
    popoverIoId = null;
    popoverRoomId = String(shape.id);
    renderRoomPopover();
    var pop = $('fpPopover');
    if (pop) pop.classList.add('show');
  }
  function renderRoomPopover() {
    var pop = $('fpPopover');
    var room = popoverRoomId ? findShape(popoverRoomId) : null;
    if (!pop || !room) { closePopover(); return; }
    var floor = activeFloor();
    var summary = H.roomSummary(room, floor, ios, states);
    var items = summary.ios.map(function (io) {
      var raw = valueFor(io);
      return '<button type="button" class="fp-room-pop-item" data-room-io="' + Number(io.id) + '">'
        + '<span>' + H.markerIcon(io) + '</span>'
        + '<span>' + esc(H.ioName(io)) + '</span>'
        + '<span class="val">' + esc(H.formatValue(io, raw)) + '</span>'
        + '</button>';
    }).join('') || '<div class="fp-pop-note">No markers inside this room yet.</div>';
    pop.innerHTML =
      '<div class="fp-pop-head"><div><div class="fp-pop-title">' + esc(room.label || 'Room') + '</div>'
      + '<div class="fp-pop-sub">' + esc(summary.text || 'Room summary') + '</div></div>'
      + '<button type="button" class="fp-pop-close" id="fpPopClose" title="Close">\u2715</button></div>'
      + '<div class="fp-pop-body"><div class="fp-room-pop-list">' + items + '</div></div>';
    var closeBtn = $('fpPopClose');
    if (closeBtn) closeBtn.addEventListener('click', closePopover);
    pop.querySelectorAll('[data-room-io]').forEach(function (btn) {
      btn.addEventListener('click', function () { openPopover(Number(btn.dataset.roomIo)); });
    });
  }
  function closePopover() {
    popoverIoId = null;
    popoverRoomId = null;
    var pop = $('fpPopover');
    if (pop) { pop.classList.remove('show'); pop.innerHTML = ''; }
  }
  async function loadSparkline(io) {
    var el = $('fpPopSpark');
    if (!el) return;
    try {
      var d = await api('/io/' + Number(io.id) + '/history?hours=24');
      if (popoverIoId !== Number(io.id) || !$('fpPopSpark')) return;
      var path = H.sparklinePath(d && d.points ? d.points : [], 320, 44);
      if (!path) { el.innerHTML = '<div class="fp-pop-spark-empty">No history in the last 24h</div>'; return; }
      el.innerHTML = '<svg class="fp-pop-spark" viewBox="0 0 320 44" preserveAspectRatio="none">'
        + '<path d="' + path + '" fill="none" stroke="var(--blue)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"></path></svg>';
    } catch (e) {
      if (el) el.innerHTML = '';
    }
  }
  function renderPopover() {
    var pop = $('fpPopover');
    var io = iosById[popoverIoId];
    if (!io || !pop) { closePopover(); return; }
    var raw = valueFor(io);
    var facets = H.findSiblingFacets(ios, io);
    var comp = H.componentOf(io);
    var isClimateState = comp === 'climate' && H.roleOf(io) === 'state';
    var controls = '';
    if (!canEdit) {
      controls = '<div class="fp-pop-note">Controls require engineer access.</div>';
    } else if (isForced(io.id)) {
      controls = '<div class="fp-pop-note warn">Forced by override: ' + esc(String(overrideOf(io.id).value)) + ' &mdash; clear it in Entities to control manually.</div>';
    } else if (H.isCoverState(io)) {
      if (facets.cover && (facets.cover.open || facets.cover.close || facets.cover.stop)) {
        controls = '<div class="fp-pop-controls">'
          + (facets.cover.open ? '<button type="button" class="fp-pop-btn primary" id="fpCmdCoverOpen">Open</button>' : '')
          + (facets.cover.stop ? '<button type="button" class="fp-pop-btn" id="fpCmdCoverStop">Stop</button>' : '')
          + (facets.cover.close ? '<button type="button" class="fp-pop-btn" id="fpCmdCoverClose">Close</button>' : '')
          + '</div>';
      } else {
        controls = '<div class="fp-pop-note">No cover command facets found for this device.</div>';
      }
    } else if (H.isCoverCommand(io)) {
      var coverRole = H.roleOf(io);
      var coverLabel = coverRole === 'open' ? 'Open' : coverRole === 'close' ? 'Close' : 'Stop';
      controls = '<div class="fp-pop-controls"><button type="button" class="fp-pop-btn primary" id="fpCmdCoverDirect">' + coverLabel + '</button></div>';
    } else if (H.isClimateSetpoint(io)) {
      var rng = H.setpointRange(io);
      var spVal = clampNumber(raw, rng.min, rng.max, rng.min);
      controls = '<div class="fp-pop-controls">'
        + '<input type="range" class="fp-pop-slider" id="fpCmdSetpointRange" min="' + rng.min + '" max="' + rng.max + '" step="' + rng.step + '" value="' + spVal + '">'
        + '<span class="fp-pop-range-val" id="fpCmdSetpointVal">' + Number(spVal).toFixed(1) + ' \u00b0C</span>'
        + '<button type="button" class="fp-pop-btn primary" id="fpCmdSetpointApply">Apply</button>'
        + '</div>';
    } else if (isClimateState) {
      var parts = [];
      if (facets.setpoint) {
        var rng2 = H.setpointRange(facets.setpoint);
        var spVal2 = clampNumber(valueFor(facets.setpoint), rng2.min, rng2.max, rng2.min);
        parts.push('<div class="fp-pop-controls">'
          + '<input type="range" class="fp-pop-slider" id="fpCmdSetpointRange" min="' + rng2.min + '" max="' + rng2.max + '" step="' + rng2.step + '" value="' + spVal2 + '">'
          + '<span class="fp-pop-range-val" id="fpCmdSetpointVal">' + Number(spVal2).toFixed(1) + ' \u00b0C</span>'
          + '<button type="button" class="fp-pop-btn primary" id="fpCmdSetpointApply">Apply</button>'
          + '</div>');
      }
      var modeButtons = ['heat', 'cool', 'off'].filter(function (m) { return facets.modes && facets.modes[m]; }).map(function (m) {
        var label = m.charAt(0).toUpperCase() + m.slice(1);
        return '<button type="button" class="fp-pop-btn fp-mode-btn" data-mode="' + m + '" id="fpCmdMode_' + m + '">' + label + '</button>';
      }).join('');
      if (modeButtons) parts.push('<div class="fp-pop-controls">' + modeButtons + '</div>');
      controls = parts.join('') || '<div class="fp-pop-note">Read-only sensor &mdash; no direct control.</div>';
    } else if (H.isClimateModeCommand(io)) {
      var mRole = H.roleOf(io).replace(/^mode_/, '');
      var mLabel = mRole.charAt(0).toUpperCase() + mRole.slice(1);
      controls = '<div class="fp-pop-controls"><button type="button" class="fp-pop-btn primary" id="fpCmdModeDirect">' + mLabel + '</button></div>';
    } else if (H.isOutput(io) && H.isBinary(io)) {
      var on = H.isOn(io, raw);
      controls = '<div class="fp-pop-controls"><button type="button" class="fp-pop-btn primary" id="fpCmdToggle">' + (on ? 'Turn OFF' : 'Turn ON') + '</button></div>';
    } else if (H.isOutput(io) && H.isAnalog(io)) {
      var lvl = clampNumber(Math.round(Number(raw) || 0), 0, 100, 0);
      controls = '<div class="fp-pop-controls">'
        + '<input type="range" class="fp-pop-slider" id="fpCmdRange" min="0" max="100" value="' + lvl + '">'
        + '<span class="fp-pop-range-val" id="fpCmdRangeVal">' + lvl + '%</span>'
        + '<button type="button" class="fp-pop-btn primary" id="fpCmdApply">Apply</button>'
        + '</div>';
    } else {
      controls = '<div class="fp-pop-note">Read-only sensor &mdash; no direct control.</div>';
    }

    var showSpark = !H.isBinary(io) && !H.isCoverState(io) && !H.isCoverCommand(io);
    pop.innerHTML =
      '<div class="fp-pop-head"><div><div class="fp-pop-title">' + esc(H.ioName(io))
      + ' <span class="fp-pop-badge" id="fpPopBadge" style="display:none"></span></div>'
      + '<div class="fp-pop-sub">' + esc(io.device_id) + '.' + esc(io.group_name) + '.' + esc(io.key) + '</div></div>'
      + '<button type="button" class="fp-pop-close" id="fpPopClose" title="Close">\u2715</button></div>'
      + '<div class="fp-pop-body"><div class="fp-pop-reading" id="fpPopReading">' + esc(H.formatValue(io, raw)) + '</div>'
      + (showSpark ? '<div id="fpPopSpark"></div>' : '')
      + controls
      + '<div class="fp-pop-msg" id="fpPopMsg"></div>'
      + '<div class="fp-pop-footer"><a class="fp-pop-link" href="/history.html?io=' + Number(io.id) + '">History</a>'
      + '<span id="fpPopUpdated">' + esc(updatedTextFor(io.id)) + '</span></div></div>';

    if (showSpark) loadSparkline(io);
    var closeBtn = $('fpPopClose');
    if (closeBtn) closeBtn.addEventListener('click', closePopover);
    if (H.isCoverState(io) && facets.cover) {
      var bindCover = function (id, facet) {
        var b = $(id);
        if (b && facet) b.addEventListener('click', function () { sendCommandFor(facet, 'ON'); });
      };
      bindCover('fpCmdCoverOpen', facets.cover.open);
      bindCover('fpCmdCoverStop', facets.cover.stop);
      bindCover('fpCmdCoverClose', facets.cover.close);
    }
    var directCover = $('fpCmdCoverDirect');
    if (directCover) directCover.addEventListener('click', function () { sendCommandFor(io, 'ON'); });
    var toggleBtn = $('fpCmdToggle');
    if (toggleBtn) toggleBtn.addEventListener('click', function () { sendCommandFor(io, H.isOn(io, valueFor(io)) ? 'OFF' : 'ON'); });
    var applyBtn = $('fpCmdApply');
    if (applyBtn) applyBtn.addEventListener('click', function () { var r = $('fpCmdRange'); sendCommandFor(io, String(r ? r.value : '0')); });
    var spApply = $('fpCmdSetpointApply');
    if (spApply) {
      var spTarget = H.isClimateSetpoint(io) ? io : facets.setpoint;
      spApply.addEventListener('click', function () { var r = $('fpCmdSetpointRange'); if (spTarget && r) sendCommandFor(spTarget, String(r.value)); });
    }
    var spRange = $('fpCmdSetpointRange');
    if (spRange) spRange.addEventListener('input', function () { var v = $('fpCmdSetpointVal'); if (v) v.textContent = Number(spRange.value).toFixed(1) + ' \u00b0C'; });
    var aoRange = $('fpCmdRange');
    if (aoRange) aoRange.addEventListener('input', function () { var v = $('fpCmdRangeVal'); if (v) v.textContent = aoRange.value + '%'; });
    var modeDirect = $('fpCmdModeDirect');
    if (modeDirect) modeDirect.addEventListener('click', function () { sendCommandFor(io, 'ON'); });
    if (isClimateState && facets.modes) {
      ['heat', 'cool', 'off'].forEach(function (m) {
        var btn = $('fpCmdMode_' + m);
        var facet = facets.modes[m];
        if (btn && facet) btn.addEventListener('click', function () { sendCommandFor(facet, 'ON'); });
      });
    }
    updatePopoverValues();
  }

  function updatePopoverValues() {
    if (!popoverIoId) return;
    var io = iosById[popoverIoId];
    if (!io) return;
    var raw = valueFor(io);
    var reading = $('fpPopReading');
    if (reading) reading.textContent = H.formatValue(io, raw);
    var upd = $('fpPopUpdated');
    if (upd) upd.textContent = updatedTextFor(io.id);
    var badge = $('fpPopBadge');
    var forced = overrideOf(io.id);
    var stale = states[io.id] !== undefined && H.isStaleState(stateTs[io.id], Date.now());
    var alarmActive = H.isAlarmLike(io) && H.isOn(io, raw);
    if (badge) {
      if (alarmActive) { badge.style.display = ''; badge.textContent = 'ALERT'; badge.className = 'fp-pop-badge forced'; }
      else if (forced) { badge.style.display = ''; badge.textContent = 'FORCED'; badge.className = 'fp-pop-badge forced'; }
      else if (stale) { badge.style.display = ''; badge.textContent = 'STALE'; badge.className = 'fp-pop-badge stale'; }
      else { badge.style.display = 'none'; }
    }
    var toggleBtn = $('fpCmdToggle');
    if (toggleBtn) toggleBtn.textContent = H.isOn(io, raw) ? 'Turn OFF' : 'Turn ON';
    var range = $('fpCmdRange');
    if (range && document.activeElement !== range) {
      var lvl = clampNumber(Math.round(Number(raw) || 0), 0, 100, 0);
      range.value = lvl;
      var rangeVal = $('fpCmdRangeVal');
      if (rangeVal) rangeVal.textContent = lvl + '%';
    }
    var spRange = $('fpCmdSetpointRange');
    if (spRange) {
      var facets = H.findSiblingFacets(ios, io);
      var spTarget = H.isClimateSetpoint(io) ? io : facets.setpoint;
      if (spTarget) {
        var rng = H.setpointRange(spTarget);
        var spVal = clampNumber(valueFor(spTarget), rng.min, rng.max, clampNumber(spRange.value, rng.min, rng.max, rng.min));
        if (document.activeElement !== spRange) spRange.value = spVal;
        var spLabel = $('fpCmdSetpointVal');
        if (spLabel) spLabel.textContent = Number(spVal).toFixed(1) + ' \u00b0C';
      }
    }
    var modeBtns = document.querySelectorAll('#fpPopover .fp-mode-btn');
    if (modeBtns.length) {
      var facets2 = H.findSiblingFacets(ios, io);
      var cur = String(facets2.modeState ? valueFor(facets2.modeState) : '').trim().toLowerCase();
      modeBtns.forEach(function (b) { b.classList.toggle('active', b.dataset.mode === cur); });
    }
  }

  async function sendCommandFor(io, value) {
    var msg = $('fpPopMsg');
    if (msg) { msg.style.color = ''; msg.textContent = 'Sending...'; }
    var pop = $('fpPopover');
    var btns = pop ? pop.querySelectorAll('.fp-pop-btn') : [];
    btns.forEach(function (b) { b.disabled = true; });
    try {
      var res = await api('/devices/' + encodeURIComponent(io.device_id) + '/command', {
        method: 'POST',
        body: JSON.stringify({ key: io.key, value: String(value) })
      });
      if (res && res.ok === false) throw new Error(res.error || 'Command failed');
      if (msg) msg.textContent = (res && res.skipped) ? 'Already in desired state' : 'Command sent';
      await refreshStates();
      setTimeout(function () { refreshStates(); }, 500);
    } catch (e) {
      if (msg) {
        msg.style.color = 'var(--bad)';
        msg.textContent = e.status === 403 ? 'Engineer access required'
          : (e.message === 'io_forced' ? 'Blocked by active override' : ('Error: ' + e.message));
      }
    } finally {
      btns.forEach(function (b) { b.disabled = false; });
    }
  }

  async function lightsOff() {
    if (!canEdit || editMode) return;
    var floor = activeFloor();
    var lights = H.collectFloorLights(floor, ios);
    if (!lights.length) return;
    if (!confirm('Turn off ' + lights.length + ' light' + (lights.length === 1 ? '' : 's') + ' on "' + (floor.name || 'Floor') + '"?')) return;
    var btn = $('fpLightsOffBtn');
    if (btn) btn.disabled = true;
    var ok = 0, fail = 0, lastErr = '';
    for (var i = 0; i < lights.length; i++) {
      var io = lights[i];
      try {
        var res = await api('/devices/' + encodeURIComponent(io.device_id) + '/command', {
          method: 'POST',
          body: JSON.stringify({ key: io.key, value: H.lightOffValue(io) })
        });
        if (res && res.ok === false) { fail += 1; lastErr = res.error || ''; }
        else ok += 1;
      } catch (e) {
        fail += 1;
        lastErr = e.message || '';
      }
    }
    if (btn) btn.disabled = false;
    await refreshStates();
    if (fail) toast(ok + ' sent, ' + fail + ' failed' + (lastErr ? ' (' + lastErr + ')' : ''), false);
    else toast(ok + ' light' + (ok === 1 ? '' : 's') + ' off', true);
  }

  // ── Save / cancel / edit mode ───────────────────────────────────────────────
  function updateSaveStatus() {
    var el = $('fpSaveStatus');
    if (!el) return;
    el.textContent = editMode ? (dirty ? 'Unsaved changes' : 'Editing') : '';
    el.style.color = editMode && dirty ? 'var(--warn)' : 'var(--muted2)';
  }
  function syncButtons() {
    var editBtn = $('fpEditBtn'), saveBtn = $('fpSaveBtn'), cancelBtn = $('fpCancelBtn');
    var undoBtn = $('fpUndoBtn'), redoBtn = $('fpRedoBtn');
    if (editBtn) editBtn.style.display = canEdit && !editMode ? '' : 'none';
    if (saveBtn) saveBtn.style.display = editMode ? '' : 'none';
    if (cancelBtn) cancelBtn.style.display = editMode ? '' : 'none';
    if (undoBtn) undoBtn.style.display = editMode ? '' : 'none';
    if (redoBtn) redoBtn.style.display = editMode ? '' : 'none';
    syncUndoButtons();
    updateSaveStatus();
    updateLightsButton();
  }
  function startEdit() {
    if (!canEdit) return;
    editMode = true;
    dirty = false;
    savedLayout = JSON.parse(JSON.stringify(layout));
    selectedIoIds = new Set();
    undoStack = [];
    redoStack = [];
    inputUndoKey = null;
    closePopover();
    renderAll();
  }
  function cancelEdit() {
    if (editMode && dirty && !confirm('Discard unsaved floor plan changes?')) return;
    editMode = false;
    dirty = false;
    if (savedLayout) layout = JSON.parse(JSON.stringify(savedLayout));
    activeFloorIndex = Math.max(0, Math.min(activeFloorIndex, (layout.floors || []).length - 1));
    selectedIoIds = new Set();
    undoStack = [];
    redoStack = [];
    inputUndoKey = null;
    closePopover();
    view = { scale: 1, tx: 0, ty: 0 };
    renderAll();
  }
  async function saveLayout() {
    if (!editMode) return;
    var msg = $('fpSaveStatus');
    if (msg) { msg.textContent = 'Saving...'; msg.style.color = 'var(--muted2)'; }
    try {
      var payload = H.sanitizeLayout(layout);
      var out = await api('/floorplan/' + siteId, { method: 'PUT', body: JSON.stringify({ layout: payload }) });
      layout = H.sanitizeLayout(out.layout || payload);
      savedLayout = JSON.parse(JSON.stringify(layout));
      activeFloorIndex = Math.max(0, Math.min(activeFloorIndex, layout.floors.length - 1));
      editMode = false;
      dirty = false;
      selectedIoIds = new Set();
      undoStack = [];
      redoStack = [];
      inputUndoKey = null;
      closePopover();
      renderAll();
      toast('Floor plan saved', true);
    } catch (e) {
      if (msg) {
        msg.style.color = 'var(--bad)';
        msg.textContent = e.status === 413 ? 'Image/layout too large - use a smaller image' : ('Save failed: ' + e.message);
      }
    }
  }

  // ── State & overrides refresh ───────────────────────────────────────────────
  async function refreshOverrides() {
    if (!canEdit) return;
    try {
      var d = await api('/io/overrides');
      overrides = d.overrides || {};
      lastOverrideFetch = Date.now();
      updateMarkerValues();
      if (popoverIoId) updatePopoverValues();
    } catch (e) { /* non-fatal */ }
  }
  async function refreshStates() {
    try {
      var devices = Array.from(new Set(ios.map(function (io) { return io.device_id; }).filter(Boolean)));
      var results = await Promise.all(devices.map(function (d) {
        return api('/devices/' + encodeURIComponent(d) + '/state').catch(function () { return null; });
      }));
      var next = {}, nextTs = {};
      results.forEach(function (res, idx) {
        var dev = devices[idx];
        if (!res || !Array.isArray(res.state)) {
          ios.forEach(function (io) {
            if (io.device_id === dev && states[io.id] !== undefined) {
              next[io.id] = states[io.id];
              nextTs[io.id] = stateTs[io.id];
            }
          });
          return;
        }
        res.state.forEach(function (row) {
          var io = ios.find(function (x) {
            return x.device_id === dev && ((x.group_name ? x.group_name + '.' + x.key : x.key) === row.key || x.key === row.key);
          });
          if (io) { next[io.id] = row.value; nextTs[io.id] = row.ts; }
        });
      });
      ios.forEach(function (io) {
        if (next[io.id] === undefined && states[io.id] !== undefined && devices.indexOf(io.device_id) < 0) {
          next[io.id] = states[io.id];
          nextTs[io.id] = stateTs[io.id];
        }
      });
      states = next;
      stateTs = nextTs;
      updateMarkerValues();
      if (popoverIoId) updatePopoverValues();
      if (canEdit && (Date.now() - lastOverrideFetch > 10000)) refreshOverrides();
    } catch (e) { /* keep last values */ }
  }

  // ── Images / import / export / copy ─────────────────────────────────────────
  function compressImage(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('Could not read image')); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('Invalid image file')); };
        img.onload = function () {
          var attempts = [[1200, 0.72], [1000, 0.6], [800, 0.48], [640, 0.4]];
          var maxLen = Math.min(190000, Math.max(60000, Math.floor(820000 / Math.max(1, layout.floors.length))));
          for (var i = 0; i < attempts.length; i++) {
            var maxW = attempts[i][0], q = attempts[i][1];
            var scale = Math.min(1, maxW / img.width);
            var w = Math.max(1, Math.round(img.width * scale));
            var h = Math.max(1, Math.round(img.height * scale));
            var canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            var ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);
            var dataUrl = canvas.toDataURL('image/jpeg', q);
            if (dataUrl.length <= maxLen) { resolve(dataUrl); return; }
          }
          reject(new Error('Image too large even after compression - choose a smaller image'));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }
  function exportLayoutFile() {
    try {
      var text = H.exportLayout(layout);
      var blob = new Blob([text], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'floorplan-site-' + (siteId || 'layout') + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      toast('Layout exported', true);
    } catch (e) {
      toast('Export failed: ' + e.message, false);
    }
  }
  function importLayoutFile(file) {
    if (!file) return;
    if (file.size > 1024 * 1024) { alert('File is too large (max 1 MB).'); return; }
    var reader = new FileReader();
    reader.onerror = function () { alert('Could not read file'); };
    reader.onload = function () {
      try {
        var parsed = JSON.parse(String(reader.result || ''));
        var src = parsed && parsed.layout ? parsed.layout : parsed;
        var next = H.sanitizeLayout(src);
        var bytes = JSON.stringify(next).length;
        if (bytes > 900 * 1024) { alert('Layout is too large (max 900 KB after sanitising).'); return; }
        pushUndo();
        layout = next;
        activeFloorIndex = 0;
        selectedIoIds = new Set();
        dirty = true;
        closePopover();
        view = { scale: 1, tx: 0, ty: 0 };
        renderAll();
        toast('Layout imported - review and Save');
      } catch (e) {
        alert('Invalid floor plan JSON: ' + e.message);
      }
    };
    reader.readAsText(file);
  }
  async function copyLayoutToSite() {
    var sel = $('fpCopySite');
    var targetId = Number(sel && sel.value);
    if (!targetId) return;
    var target = (sites || []).find(function (s) { return Number(s.id) === targetId; });
    if (!confirm('Replace the floor plan of "' + (target ? target.name : targetId) + '" with this layout?')) return;
    try {
      await api('/floorplan/' + targetId, { method: 'PUT', body: JSON.stringify({ layout: H.sanitizeLayout(layout) }) });
      toast('Layout copied to ' + (target ? target.name : targetId), true);
    } catch (e) {
      toast('Copy failed: ' + e.message, false);
    }
  }

  // ── Pointer / zoom / pan / drag interactions ────────────────────────────────
  function updateDragMove(e) {
    if (!dragging || dragging.pointerId !== e.pointerId) return;
    var floor = activeFloor();
    if (dragging.type === 'marker') {
      if (!dragging.undoPushed) { pushUndo(); dragging.undoPushed = true; }
      var wp = worldPoint(e);
      var dxm = wp.x - dragging.startWp.x;
      var dym = wp.y - dragging.startWp.y;
      Object.keys(dragging.origMap || {}).forEach(function (key) {
        var id = Number(key);
        var orig = dragging.origMap[key];
        var m = (floor.markers || []).find(function (mm) { return Number(mm.io_id) === id; });
        if (!m) return;
        var nx = orig.x + dxm;
        var ny = orig.y + dym;
        if (snapEnabled) {
          nx = H.snapValue(nx, true);
          ny = H.snapValue(ny, true);
        } else {
          nx = H.round4(H.clamp01(nx));
          ny = H.round4(H.clamp01(ny));
        }
        m.x = nx;
        m.y = ny;
        var el = $('fpWorld') ? $('fpWorld').querySelector('.fp-marker[data-io-id="' + id + '"]') : null;
        if (el) { el.style.left = (nx * 100) + '%'; el.style.top = (ny * 100) + '%'; }
      });
      dragging.moved = true;
      dirty = true;
      updateSaveStatus();
      return;
    }
    var shape = findShape(dragging.shapeId);
    if (!shape) return;
    if (!dragging.undoPushed) { pushUndo(); dragging.undoPushed = true; }
    var p = worldPoint(e);
    if (dragging.type === 'shape-move') {
      var dx = p.x - dragging.startWx;
      var dy = p.y - dragging.startWy;
      var orig = dragging.orig;
      if (shape.type === 'room') {
        var nx = H.snapValue(orig.x + dx, snapEnabled);
        var ny = H.snapValue(orig.y + dy, snapEnabled);
        shape.x = Math.max(0, Math.min(1 - orig.w, nx));
        shape.y = Math.max(0, Math.min(1 - orig.h, ny));
      } else if (shape.type === 'label') {
        shape.x = H.snapValue(orig.x + dx, snapEnabled);
        shape.y = H.snapValue(orig.y + dy, snapEnabled);
      } else {
        var minX = Math.min(orig.x1, orig.x2), maxX = Math.max(orig.x1, orig.x2);
        var minY = Math.min(orig.y1, orig.y2), maxY = Math.max(orig.y1, orig.y2);
        var ddx = Math.max(-minX, Math.min(1 - maxX, dx));
        var ddy = Math.max(-minY, Math.min(1 - maxY, dy));
        shape.x1 = Math.min(1, Math.max(0, orig.x1 + ddx));
        shape.y1 = Math.min(1, Math.max(0, orig.y1 + ddy));
        shape.x2 = Math.min(1, Math.max(0, orig.x2 + ddx));
        shape.y2 = Math.min(1, Math.max(0, orig.y2 + ddy));
        if (snapEnabled) {
          shape.x1 = H.snapValue(shape.x1, true); shape.y1 = H.snapValue(shape.y1, true);
          shape.x2 = H.snapValue(shape.x2, true); shape.y2 = H.snapValue(shape.y2, true);
        }
      }
      H.clampShapeToStage(shape);
      updateShapeVisual(shape);
      dragging.moved = true;
      dirty = true;
      updateSaveStatus();
    } else if (dragging.type === 'shape-resize') {
      if (shape.type !== 'room') return;
      var right = H.snapValue(p.x, snapEnabled);
      var bottom = H.snapValue(p.y, snapEnabled);
      shape.w = Math.max(0.02, Math.min(1 - shape.x, right - shape.x));
      shape.h = Math.max(0.02, Math.min(1 - shape.y, bottom - shape.y));
      H.clampShapeToStage(shape);
      updateShapeVisual(shape);
      dragging.moved = true;
      dirty = true;
      updateSaveStatus();
    } else if (dragging.type === 'line-end') {
      if (shape.type !== 'line') return;
      var lx = H.snapValue(p.x, snapEnabled);
      var ly = H.snapValue(p.y, snapEnabled);
      if (dragging.end === 1) { shape.x1 = lx; shape.y1 = ly; } else { shape.x2 = lx; shape.y2 = ly; }
      H.clampShapeToStage(shape);
      updateShapeVisual(shape);
      dragging.moved = true;
      dirty = true;
      updateSaveStatus();
    }
  }

  function beginPinch() {
    var ids = Object.keys(pointers);
    if (ids.length < 2) return;
    var rect = stageRect();
    var a = pointers[ids[0]], b = pointers[ids[1]];
    var pa = { x: a.x - rect.left, y: a.y - rect.top };
    var pb = { x: b.x - rect.left, y: b.y - rect.top };
    var dist = H.pinchDistance(pa, pb);
    if (dist < 10) return;
    dragging = null;
    if (panning) {
      try { $('fpStage').releasePointerCapture(panning.pointerId); } catch (_) {}
      panning = null;
      $('fpStage').classList.remove('is-panning');
    }
    pinch = {
      ids: [ids[0], ids[1]],
      initialDist: dist,
      view: { scale: view.scale, tx: view.tx, ty: view.ty },
      mid: H.pinchMidpoint(pa, pb)
    };
    suppressClick = true;
  }
  function updatePinch() {
    if (!pinch) return;
    var a = pointers[pinch.ids[0]], b = pointers[pinch.ids[1]];
    if (!a || !b) return;
    var rect = stageRect();
    var pa = { x: a.x - rect.left, y: a.y - rect.top };
    var pb = { x: b.x - rect.left, y: b.y - rect.top };
    var dist = H.pinchDistance(pa, pb);
    if (dist < 5) return;
    var mid = H.pinchMidpoint(pa, pb);
    var ratio = dist / pinch.initialDist;
    var scale = H.clampZoom(pinch.view.scale * ratio);
    var wx = (pinch.mid.x - pinch.view.tx) / pinch.view.scale;
    var wy = (pinch.mid.y - pinch.view.ty) / pinch.view.scale;
    view = H.clampView({ scale: scale, tx: mid.x - wx * scale, ty: mid.y - wy * scale }, rect.width || 1, rect.height || 1);
    applyView();
  }

  function onStagePointerDown(e) {
    if (e.target.closest('.fp-zoom-controls')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    if (Object.keys(pointers).length === 2) { beginPinch(); return; }
    if (pinch || Object.keys(pointers).length > 2) return;

    var marker = e.target.closest('.fp-marker');
    var shapeEl = e.target.closest('[data-shape-id]');
    if (editMode) {
      if (e.target.closest('[data-remove-io]')) return;
      if (marker) {
        var ioId = Number(marker.dataset.ioId);
        if (!Number.isInteger(ioId) || ioId <= 0) return;
        if (e.shiftKey) {
          if (selectedIoIds.has(ioId)) selectedIoIds.delete(ioId); else selectedIoIds.add(ioId);
          updateMarkerSelection();
          renderEditSide();
          e.preventDefault();
          return;
        }
        if (!selectedIoIds.has(ioId)) selectedIoIds = new Set([ioId]);
        updateMarkerSelection();
        renderEditSide();
        var origMap = {};
        (activeFloor().markers || []).forEach(function (mm) {
          if (selectedIoIds.has(Number(mm.io_id))) origMap[Number(mm.io_id)] = { x: mm.x, y: mm.y };
        });
        dragging = { type: 'marker', ioId: ioId, pointerId: e.pointerId, startWp: worldPoint(e), origMap: origMap, moved: false, undoPushed: false };
        e.preventDefault();
        return;
      }
      if (shapeEl) {
        var shapeId = shapeEl.dataset.shapeId;
        var shape = findShape(shapeId);
        if (shape) {
          if (e.target.closest('.fp-room-resize')) {
            dragging = { type: 'shape-resize', shapeId: shapeId, pointerId: e.pointerId, moved: false, undoPushed: false };
          } else if (e.target.closest('[data-line-end]')) {
            dragging = { type: 'line-end', shapeId: shapeId, end: Number(e.target.closest('[data-line-end]').dataset.lineEnd), pointerId: e.pointerId, moved: false, undoPushed: false };
          } else {
            var wp = worldPoint(e);
            dragging = { type: 'shape-move', shapeId: shapeId, pointerId: e.pointerId, startWx: wp.x, startWy: wp.y, orig: JSON.parse(JSON.stringify(shape)), moved: false, undoPushed: false };
          }
          e.preventDefault();
          return;
        }
      }
    } else if (marker) {
      return; // let click open the popover
    } else if (e.target.closest('.fp-room')) {
      return; // let click open the room popover
    }

    // Empty background -> pan
    panning = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, startTx: view.tx, startTy: view.ty, moved: false };
    if ($('fpStage')) $('fpStage').classList.add('is-panning');
    try { $('fpStage').setPointerCapture(e.pointerId); } catch (_) {}
    e.preventDefault();
  }

  function onPointerMove(e) {
    if (Object.prototype.hasOwnProperty.call(pointers, e.pointerId)) {
      pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    }
    if (pinch) { updatePinch(); if (e.cancelable) e.preventDefault(); return; }
    if (dragging && dragging.pointerId === e.pointerId) {
      updateDragMove(e);
      if (e.cancelable) e.preventDefault();
      return;
    }
    if (panning && panning.pointerId === e.pointerId) {
      var dx = e.clientX - panning.startX;
      var dy = e.clientY - panning.startY;
      if (Math.abs(dx) + Math.abs(dy) > 3) panning.moved = true;
      var rect = stageRect();
      view = H.clampView({ scale: view.scale, tx: panning.startTx + dx, ty: panning.startTy + dy }, rect.width || 1, rect.height || 1);
      applyView();
      if (e.cancelable) e.preventDefault();
    }
  }

  function onPointerEnd(e) {
    delete pointers[e.pointerId];
    if (pinch) {
      if (!pointers[pinch.ids[0]] || !pointers[pinch.ids[1]]) {
        pinch = null;
        suppressClick = true;
        setTimeout(function () { suppressClick = false; }, 80);
      }
      return;
    }
    if (dragging && dragging.pointerId === e.pointerId) {
      var moved = dragging.moved;
      dragging = null;
      if (moved) {
        suppressClick = true;
        setTimeout(function () { suppressClick = false; }, 80);
      }
      return;
    }
    if (panning && panning.pointerId === e.pointerId) {
      var movedPan = panning.moved;
      try { $('fpStage').releasePointerCapture(e.pointerId); } catch (_) {}
      panning = null;
      if ($('fpStage')) $('fpStage').classList.remove('is-panning');
      if (movedPan) {
        suppressClick = true;
        setTimeout(function () { suppressClick = false; }, 80);
      }
    }
  }

  function onStageWheel(e) {
    e.preventDefault();
    var rect = stageRect();
    var px = e.clientX - rect.left;
    var py = e.clientY - rect.top;
    var factor = e.deltaY < 0 ? 1.15 : (1 / 1.15);
    zoomBy(factor, px, py);
  }

  function setupEvents() {
    var stage = $('fpStage');
    var world = $('fpWorld');
    var side = $('fpSide');
    var tabs = $('floorTabs');
    if (!stage || !world || !side || !tabs) return;

    tabs.addEventListener('click', function (e) {
      if (e.target.closest('#fpAddFloorBtn')) { addFloor(); return; }
      var btn = e.target.closest('[data-floor-idx]');
      if (!btn) return;
      var idx = Number(btn.dataset.floorIdx);
      if (!Number.isInteger(idx) || idx < 0 || idx >= layout.floors.length || idx === activeFloorIndex) return;
      activeFloorIndex = idx;
      selectedIoIds = new Set();
      closePopover();
      view = { scale: 1, tx: 0, ty: 0 };
      renderAll();
    });

    stage.addEventListener('click', function (e) {
      if (suppressClick) { suppressClick = false; return; }
      var rm = e.target.closest('[data-remove-io]');
      if (rm && editMode) { e.stopPropagation(); removeMarker(Number(rm.dataset.removeIo)); return; }
      if (editMode) return;
      if (e.target.closest('.fp-zoom-controls')) return;
      var marker = e.target.closest('.fp-marker');
      if (marker) {
        if (marker.dataset.orphan) return;
        openPopover(Number(marker.dataset.ioId));
        return;
      }
      var roomEl = e.target.closest('.fp-room');
      if (roomEl) { openRoomPopover(roomEl.dataset.shapeId); return; }
      closePopover();
    });

    stage.addEventListener('dblclick', function (e) {
      if (editMode) return;
      var marker = e.target.closest('.fp-marker');
      if (!marker || marker.dataset.orphan) return;
      var ioId = Number(marker.dataset.ioId);
      var m = (activeFloor().markers || []).find(function (mm) { return Number(mm.io_id) === ioId; });
      if (m) { e.preventDefault(); focusMarker(m); }
    });

    var sceneBar = $('fpSceneBar');
    if (sceneBar) sceneBar.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-scene-activate]');
      if (!btn) return;
      activateScene(Number(btn.dataset.sceneActivate), btn);
    });

    var siteSelect = $('siteSelect');
    if (siteSelect) siteSelect.addEventListener('change', function () {
      switchSite(Number(siteSelect.value));
    });

    document.addEventListener('keydown', function (e) {
      var tag = String(e.target && e.target.tagName || '').toUpperCase();
      var typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && !typing && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !typing && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (typing) return;
      if (e.key === 'Escape') {
        if (popoverIoId || popoverRoomId) closePopover();
        return;
      }
      if (!editMode) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIoIds.size) {
        e.preventDefault();
        removeSelectedMarkers();
        return;
      }
      var arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (arrows[e.key] && selectedIoIds.size) {
        e.preventDefault();
        var step = e.shiftKey ? 0.05 : 0.01;
        var d = arrows[e.key];
        pushUndo();
        var floor = activeFloor();
        (floor.markers || []).forEach(function (m) {
          if (!selectedIoIds.has(Number(m.io_id))) return;
          m.x = H.round4(H.clamp01(Number(m.x) + d[0] * step));
          m.y = H.round4(H.clamp01(Number(m.y) + d[1] * step));
        });
        dirty = true;
        renderMarkers(floor);
        updateSaveStatus();
      }
    });

    stage.addEventListener('pointerdown', onStagePointerDown);
    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerEnd);
    document.addEventListener('pointercancel', onPointerEnd);
    stage.addEventListener('wheel', onStageWheel, { passive: false });

    var zoomOut = $('fpZoomOut'), zoomIn = $('fpZoomIn'), zoomReset = $('fpZoomReset');
    if (zoomOut) zoomOut.addEventListener('click', function () { zoomBy(1 / 1.25); });
    if (zoomIn) zoomIn.addEventListener('click', function () { zoomBy(1.25); });
    if (zoomReset) zoomReset.addEventListener('click', resetView);

    side.addEventListener('click', function (e) {
      var add = e.target.closest('[data-add-io]');
      if (add) { addMarker(Number(add.dataset.addIo)); return; }
      var del = e.target.closest('[data-del-io]');
      if (del) { removeMarker(Number(del.dataset.delIo)); return; }
      var delShape = e.target.closest('[data-del-shape]');
      if (delShape) { removeShape(delShape.dataset.delShape); return; }
      if (e.target.id === 'fpBgClear') { pushUndo(); activeFloor().background = null; dirty = true; renderStage(); renderEditSide(); updateSaveStatus(); return; }
      if (e.target.id === 'fpDeleteFloorBtn') { deleteFloor(); return; }
      if (e.target.id === 'fpCopyFloorBtn') { duplicateFloor(); return; }
      if (e.target.id === 'fpDeleteSelectedBtn') { removeSelectedMarkers(); return; }
      if (e.target.id === 'fpAddRoomBtn') { addShape('room'); return; }
      if (e.target.id === 'fpAddLabelBtn') { addShape('label'); return; }
      if (e.target.id === 'fpAddLineBtn') { addShape('line'); return; }
      if (e.target.id === 'fpExportBtn') { exportLayoutFile(); return; }
      if (e.target.id === 'fpCopyBtn') { copyLayoutToSite(); return; }
    });

    side.addEventListener('input', function (e) {
      if (e.target.id === 'fpFloorNameInput') {
        beginInputUndo('floor-name');
        activeFloor().name = String(e.target.value || '').slice(0, 80);
        dirty = true;
        updateFloorNameLive();
        updateSaveStatus();
        return;
      }
      if (e.target.id === 'fpIoSearch') {
        var pos = e.target.selectionStart;
        renderEditSide();
        var next = $('fpIoSearch');
        if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch (_) {} }
        return;
      }
      if (e.target.dataset && e.target.dataset.labelIo) {
        var ioId = Number(e.target.dataset.labelIo);
        var m = (activeFloor().markers || []).find(function (mm) { return Number(mm.io_id) === ioId; });
        if (m) {
          beginInputUndo('label-' + ioId);
          m.label = String(e.target.value || '').slice(0, 60);
          dirty = true;
          updateSaveStatus();
          var io = iosById[ioId];
          var labelEl = $('fpWorld') ? $('fpWorld').querySelector('.fp-marker[data-io-id="' + ioId + '"] .fp-marker-label') : null;
          if (labelEl) labelEl.textContent = io ? H.markerLabel(m, io) : ((m.label || ('IO #' + ioId)) + ' (missing)');
        }
        return;
      }
      if (e.target.dataset && e.target.dataset.shapeLabel) {
        var shape = findShape(e.target.dataset.shapeLabel);
        if (shape) {
          beginInputUndo('shape-label-' + shape.id);
          shape.label = String(e.target.value || '').slice(0, 60);
          dirty = true;
          updateSaveStatus();
          renderShapes(activeFloor());
          updateRoomSummaries();
        }
      }
    });

    side.addEventListener('change', function (e) {
      if (e.target.id === 'fpBgFile' && e.target.files && e.target.files[0]) {
        var file = e.target.files[0];
        compressImage(file).then(function (dataUrl) {
          pushUndo();
          activeFloor().background = dataUrl;
          dirty = true;
          renderStage();
          renderEditSide();
          updateSaveStatus();
        }).catch(function (err) { alert(err.message || 'Image failed'); });
        return;
      }
      if (e.target.id === 'fpBgFit') {
        pushUndo();
        activeFloor().bg_fit = H.sanitizeBgFit(e.target.value);
        dirty = true;
        renderStage();
        updateSaveStatus();
        return;
      }
      if (e.target.id === 'fpSnapToggle') {
        snapEnabled = !!e.target.checked;
        try { localStorage.setItem('elaris_fp_snap', snapEnabled ? '1' : '0'); } catch (_) {}
        return;
      }
      if (e.target.dataset && e.target.dataset.sceneToggle) {
        pushUndo();
        var scId = Number(e.target.dataset.sceneToggle);
        var fl = activeFloor();
        var list = Array.isArray(fl.scenes) ? fl.scenes.slice() : [];
        var pos = list.indexOf(scId);
        if (e.target.checked && pos < 0) list.push(scId);
        if (!e.target.checked && pos >= 0) list.splice(pos, 1);
        fl.scenes = H.sanitizeSceneIds(list);
        dirty = true;
        renderSceneBar();
        updateSaveStatus();
        return;
      }
      if (e.target.dataset && e.target.dataset.shapeColor) {
        var shape = findShape(e.target.dataset.shapeColor);
        if (shape) {
          pushUndo();
          shape.color = H.sanitizeColor(e.target.value);
          dirty = true;
          updateSaveStatus();
          renderShapes(activeFloor());
          updateRoomSummaries();
        }
        return;
      }
      if (e.target.id === 'fpImportFile' && e.target.files && e.target.files[0]) {
        importLayoutFile(e.target.files[0]);
        e.target.value = '';
      }
    });

    window.addEventListener('resize', function () {
      applyView();
    });
  }

  // ── Boot ────────────────────────────────────────────────────────────────────
  function renderSiteSelect() {
    var sel = $('siteSelect');
    if (!sel) return;
    sel.innerHTML = (sites || []).map(function (s) {
      return '<option value="' + Number(s.id) + '">' + esc(s.name || ('Site ' + s.id)) + '</option>';
    }).join('');
    if (siteId) sel.value = String(siteId);
  }
  async function loadSiteData() {
    var results = await Promise.all([
      api('/floorplan/' + siteId).catch(function () { return null; }),
      api('/history/site/' + siteId).catch(function () { return { ios: [] }; }),
      api('/scenes?site_id=' + siteId).catch(function () { return { scenes: [] }; })
    ]);
    layout = H.sanitizeLayout(results[0] && results[0].layout ? results[0].layout : null);
    ios = (results[1] && results[1].ios) || [];
    iosById = {};
    ios.forEach(function (io) { iosById[Number(io.id)] = io; });
    scenes = (results[2] && results[2].scenes) || [];
    states = {};
    stateTs = {};
    overrides = {};
    lastOverrideFetch = 0;
    undoStack = [];
    redoStack = [];
    await refreshOverrides();
    await refreshStates();
  }
  async function switchSite(newId) {
    if (!Number.isInteger(newId) || newId <= 0 || newId === Number(siteId)) { renderSiteSelect(); return; }
    if (editMode && dirty && !confirm('Discard unsaved floor plan changes and switch site?')) {
      renderSiteSelect();
      return;
    }
    siteId = newId;
    try { localStorage.setItem('elaris_site_id', String(siteId)); } catch (e) {}
    editMode = false;
    dirty = false;
    savedLayout = null;
    undoStack = [];
    redoStack = [];
    inputUndoKey = null;
    selectedIoIds = new Set();
    activeFloorIndex = 0;
    closePopover();
    view = { scale: 1, tx: 0, ty: 0 };
    try {
      await loadSiteData();
      renderSiteSelect();
      renderAll();
      applyView();
    } catch (e) {
      toast('Site load failed: ' + e.message, false);
      renderSiteSelect();
    }
  }
  function toggleKiosk() {
    var K = window.ELARIS_KIOSK;
    if (!K) return;
    if (K.isActive()) K.exit({ fullscreen: true });
    else K.enter({ fullscreen: true });
  }

  async function boot() {
    try {
      var me = await api('/me');
      if (!me.ok || !me.user) { location.href = '/login.html'; return; }
      var role = window.elarisComputeUiRole
        ? window.elarisComputeUiRole(window.ELARIS_ME || me)
        : String(me.role || (me.user && me.user.role) || 'USER').toUpperCase();
      canEdit = role === 'ADMIN' || role === 'ENGINEER';
      try { siteId = Number(localStorage.getItem('elaris_site_id') || ''); } catch (e) {}
      var siteData = await api('/sites');
      sites = siteData.sites || [];
      if (!siteId || !sites.some(function (s) { return Number(s.id) === Number(siteId); })) {
        siteId = sites[0] ? Number(sites[0].id) : null;
      }
      if (!siteId) {
        $('fpStage').innerHTML = '<div class="fp-empty"><div class="big">!</div><div>No site configured.</div></div>';
        return;
      }
      try { snapEnabled = localStorage.getItem('elaris_fp_snap') === '1'; } catch (e) {}

      renderSiteSelect();
      await loadSiteData();

      var deep = H.parseDeepLinkSearch(location.search);
      activeFloorIndex = 0;
      if (deep.floorId) {
        var fi = layout.floors.findIndex(function (f) { return f.id === deep.floorId; });
        if (fi >= 0) activeFloorIndex = fi;
      }
      if (deep.ioId) {
        var fio = H.findFloorIndexForIo(layout, deep.ioId);
        if (fio >= 0) activeFloorIndex = fio;
      }
      view = { scale: 1, tx: 0, ty: 0 };
      renderAll();
      applyView();
      if (deep.ioId && iosById[deep.ioId]) {
        var floorMarkers = (layout.floors[activeFloorIndex] && layout.floors[activeFloorIndex].markers) || [];
        if (floorMarkers.some(function (m) { return Number(m.io_id) === Number(deep.ioId); })) openPopover(deep.ioId);
      }

      clearInterval(pollTimer);
      pollTimer = setInterval(refreshStates, 5000);
    } catch (e) {
      var stage = $('fpStage');
      if (stage) stage.innerHTML = '<div class="fp-empty"><div class="big">!</div><div>Error: ' + esc(e.message) + '</div></div>';
    }
  }

  window.__fpStartEdit = startEdit;
  window.__fpCancelEdit = cancelEdit;
  window.__fpSaveLayout = saveLayout;
  window.__fpLightsOff = lightsOff;
  window.__fpUndo = undo;
  window.__fpRedo = redo;
  window.__fpKiosk = toggleKiosk;
  window.startEdit = startEdit;
  window.cancelEdit = cancelEdit;
  window.saveLayout = saveLayout;
  window.closePopover = closePopover;

  try { if (window.innerWidth < 980 && $('menuBtn')) $('menuBtn').style.display = ''; } catch (e) {}
  window.addEventListener('resize', function () {
    try { if ($('menuBtn')) $('menuBtn').style.display = window.innerWidth < 980 ? '' : 'none'; } catch (e) {}
  });

  setupEvents();
  boot();
})();
