// public/modules.shared.js
// Shared helpers for the Modules page — NO api() or toast() (those live in core.js)

// ── Categories & tabs ─────────────────────────────────────────────────────
const MODULE_CATEGORY_DESCRIPTIONS = {
  climate: 'Heating, cooling and zone control',
  lighting: 'Switches, dimmers and scheduled lighting',
  shading: 'Awnings, blinds and position control',
  hydraulic: 'Solar thermal and hydronic systems',
  water: 'Water management and irrigation',
  energy: 'Power monitoring, load shifting and tariffs',
  smart: 'Scenes, presence simulation and adaptive automation',
  safety: 'Safety interlocks and protection logic',
  custom: 'Engineering rules and project-specific logic',
  other: 'Additional modules'
};

function moduleDefCategory(def) {
  return String(def && def.category || 'other');
}

function orderedModuleCategories() {
  const out = [];
  const seen = new Set();
  const push = (c) => {
    if (!c || !c.id || seen.has(c.id)) return;
    seen.add(c.id);
    out.push(c);
  };
  (window._categories || []).forEach(push);
  (defs || []).forEach((d) => {
    const cid = moduleDefCategory(d);
    if (!seen.has(cid)) push({ id: cid, label: cid.charAt(0).toUpperCase() + cid.slice(1), icon: '' });
  });
  return out;
}

function moduleCategoryMeta(categoryId) {
  const id = String(categoryId || 'other');
  const found = orderedModuleCategories().find((c) => c.id === id);
  return found || { id, label: id.charAt(0).toUpperCase() + id.slice(1), icon: '' };
}

function syncModulesUrl() {
  try {
    const u = new URL(location.href);
    if (activeTab === 'add') u.searchParams.set('tab', 'add');
    else u.searchParams.delete('tab');
    if (activeTab === 'add' && activeCat && activeCat !== 'all') u.searchParams.set('cat', activeCat);
    else u.searchParams.delete('cat');
    history.replaceState(null, '', u.pathname + u.search + u.hash);
  } catch (e) {}
}

function switchModulesTab(tab) {
  activeTab = tab === 'add' ? 'add' : 'active';
  const pa = document.getElementById('panelActive');
  const pb = document.getElementById('panelAdd');
  if (pa) pa.style.display = activeTab === 'active' ? '' : 'none';
  if (pb) pb.style.display = activeTab === 'add' ? '' : 'none';
  document.querySelectorAll('#modTabs .mod-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === activeTab);
  });
  syncModulesUrl();
  if (activeTab === 'add') {
    renderCatTabs(window._categories);
    renderDefs();
  } else if (typeof renderInstances === 'function') {
    renderInstances();
  }
}

function setModuleCategory(catId) {
  activeCat = catId || 'all';
  syncModulesUrl();
  renderCatTabs(window._categories);
  renderDefs();
}

function renderCatTabs(categories) {
  const el = document.getElementById('catTabs');
  if (!el) return;
  const base = orderedModuleCategories();
  const counts = {};
  counts.all = (defs || []).length;
  base.forEach((c) => { counts[c.id] = (defs || []).filter((d) => moduleDefCategory(d) === c.id).length; });
  const cats = [{ id: 'all', name: 'All', label: 'All', icon: '\uD83D\uDCE6' }, ...base.filter((c) => (counts[c.id] || 0) > 0)];
  el.innerHTML = cats.map(c => {
    const safeId = String(c.id || '').replace(/'/g, '\\&#39;').replace(/"/g, '&quot;');
    const safeLabel = escHtml(c.label || c.name || c.id);
    const safeIcon = c.icon ? escHtml(c.icon) + ' ' : '';
    const count = counts[c.id] || 0;
    return `<button class="cat-tab ${activeCat === c.id ? 'active' : ''}"
             onclick="setModuleCategory('${safeId}')">
       <span class="cat-tab-label">${safeIcon}${safeLabel}</span>
       <span class="cat-tab-count">${count}</span>
     </button>`;
  }).join('');
}

// ── Module definition cards ───────────────────────────────────────────────
function renderDefCard(d) {
  const safeId = String(d.id || '').replace(/'/g, '\\&#39;').replace(/"/g, '&quot;');
  const safeName = escHtml(d.name || '');
  const safeDesc = escHtml(d.description || '');
  const safeIcon = escHtml(d.icon || '\uD83D\uDCE6');
  const safeColor = d.color || 'var(--blue)';
  return `<div class="def-card" id="def_${safeId}" style="--card-accent:${safeColor}"
        onclick="selectDef('${safeId}')">
     <div class="def-icon">${safeIcon}</div>
     <div class="def-name">${safeName}</div>
     <div class="def-desc">${safeDesc}</div>
     <div class="def-meta">${safeId}</div>
   </div>`;
}

function renderDefs() {
  const el = document.getElementById('defGrid');
  if (!el) return;
  const q = String(document.getElementById('defSearchInput')?.value || '').trim().toLowerCase();
  const filtered = (defs || []).filter(d => {
    if (activeCat !== 'all' && moduleDefCategory(d) !== activeCat) return false;
    if (!q) return true;
    return [d.name, d.id, d.description, d.category].some(v => String(v || '').toLowerCase().includes(q));
  });
  if (!filtered.length) {
    el.innerHTML = '<div class="empty-state"><div class="empty-icon">\uD83D\uDD0D</div><div class="empty-text">No modules match this filter.</div></div>';
    return;
  }
  const knownCats = orderedModuleCategories();
  const cats = activeCat === 'all' ? knownCats : knownCats.filter(c => c.id === activeCat);
  const seen = new Set();
  const sections = [];
  const pushSection = (cat) => {
    const cid = String(cat.id || 'other');
    if (seen.has(cid)) return;
    const items = filtered.filter(d => moduleDefCategory(d) === cid);
    if (!items.length) return;
    seen.add(cid);
    const safeLabel = escHtml(cat.label || cat.name || cid);
    const safeIcon = cat.icon ? escHtml(cat.icon) + ' ' : '';
    const desc = MODULE_CATEGORY_DESCRIPTIONS[cid] || '';
    sections.push(`<section class="def-cat-section" data-category="${escHtml(cid)}">
      <div class="def-cat-head">
        <div>
          <div class="def-cat-title">${safeIcon}${safeLabel}</div>
          ${desc ? `<div class="def-cat-sub">${escHtml(desc)}</div>` : ''}
        </div>
        <span class="def-cat-count">${items.length}</span>
      </div>
      <div class="def-grid">${items.map(renderDefCard).join('')}</div>
    </section>`);
  };
  cats.forEach(pushSection);
  const leftovers = filtered.filter(d => !seen.has(moduleDefCategory(d)));
  if (leftovers.length) pushSection(moduleCategoryMeta(moduleDefCategory(leftovers[0])));
  el.innerHTML = sections.join('') || '<div class="empty-state"><div class="empty-icon">\uD83D\uDD0D</div><div class="empty-text">No modules found.</div></div>';
}

// ── Custom module helpers ─────────────────────────────────────────────────
async function resetCustomAlarms(instId) {
  if (!confirm('Reset all latched alarms for this module?')) return;
  try {
    await api(`/automation/instances/${instId}/command`, {
      method: 'POST',
      body: JSON.stringify({ command: 'reset_alarm' }),
    });
    toast('Alarms reset', true);
  } catch (e) { toast('Error: ' + e.message, false); }
}

async function resetCustomLock(instId) {
  if (!confirm('Reset engineer lock? Requires Engineer role.')) return;
  try {
    await api(`/automation/instances/${instId}/command`, {
      method: 'POST',
      body: JSON.stringify({ command: 'reset_lock' }),
    });
    toast('Lock reset', true);
  } catch (e) { toast('Error: ' + e.message, false); }
}

function formatActionLabel(action) {
  const raw = String(action || '').trim();
  if (!raw) return 'Action';

  const tokens = raw.split('_').filter(Boolean);
  const pretty = [];

  function formatToken(token) {
    const upper = String(token || '').toUpperCase();
    if (['PIR', 'DI', 'DO', 'AI', 'AO', 'HVAC'].includes(upper)) return upper;
    if (upper === 'ON') return 'On';
    if (upper === 'OFF') return 'Off';
    if (/^Z\d+$/i.test(token)) return upper;
    return String(token || '')
      .replace(/-/g, ' ')
      .replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }

  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i];
    const upper = String(cur || '').toUpperCase();
    const next = tokens[i + 1] ? String(tokens[i + 1]).toUpperCase() : '';
    if (/^\d+$/.test(cur) && pretty.length) {
      pretty[pretty.length - 1] += ' ' + cur;
      continue;
    }
    if (upper === 'CALLING' && (next === 'ON' || next === 'OFF')) {
      pretty.push('Calling ' + formatToken(next));
      i += 1;
      continue;
    }
    if ((upper === 'ON' || upper === 'OFF') && pretty.length) {
      pretty[pretty.length - 1] += ' ' + formatToken(cur);
      continue;
    }
    pretty.push(formatToken(cur));
  }

  if (pretty.length <= 2) return pretty.join(' ');
  return pretty.join(' • ');
}

function formatReasonLabel(reason) {
  const raw = String(reason || '').trim();
  if (!raw) return 'No details';

  let text = raw.replace(/\s+/g, ' ');

  if (!text.includes(' ') && text.includes('_')) {
    text = text.replace(/_/g, ' ');
  }

  text = text
    .replace(/\bAI=(?=[^\s])/g, 'AI ')
    .replace(/\blux=(?=[^\s])/gi, 'lux ')
    .replace(/\btemp=(?=[^\s])/gi, 'temp ')
    .replace(/\s*:\s*/g, ': ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return text.charAt(0).toUpperCase() + text.slice(1);
}
