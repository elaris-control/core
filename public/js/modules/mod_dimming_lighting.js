// public/js/modules/mod_dimming_lighting.js

function analyzeDimmingLightingMappings(currentMappings = {}) {
  const map = key => Number(currentMappings[key] || 0) || null;
  const diUp   = map('di_up');
  const diDown = map('di_down');
  const ao     = map('ao');
  const doRelay = map('do');
  const issues = [];

  if (!ao) issues.push({ severity: 'bad', message: 'Map a dimmer analog output (AO).' });
  if (!diUp && !diDown) issues.push({ severity: 'info', message: 'No up/down buttons mapped. Control will be dashboard-only.' });
  if (diUp && diDown && diUp === diDown) issues.push({ severity: 'bad', message: 'Up and down buttons must use different inputs.' });
  if (!doRelay) issues.push({ severity: 'info', message: 'Relay output is optional. Map it only if a relay should follow the dimmer.' });

  const readiness = issues.some(i => i.severity === 'bad') ? 'Needs fixes' : issues.some(i => i.severity === 'warn') ? 'Check mappings' : 'Ready';
  return { diUp, diDown, ao, doRelay, issues, readiness };
}

function renderDimmingLightingCommissioningSummary(currentMappings = {}) {
  const a = analyzeDimmingLightingMappings(currentMappings);
  const outPills = [
    a.ao ? `<span class="thermo-zone-pill"><strong>Dimmer AO</strong><span class="mini">${ioLabelById(a.ao)}</span></span>` : '',
    a.doRelay ? `<span class="thermo-zone-pill"><strong>Relay</strong><span class="mini">${ioLabelById(a.doRelay)}</span></span>` : ''
  ].filter(Boolean).join('') || `<span class="thermo-zone-pill"><strong>No output</strong><span class="mini">Map an analog output to continue.</span></span>`;
  const inPills = [
    a.diUp ? `<span class="thermo-zone-pill"><strong>Up</strong><span class="mini">${ioLabelById(a.diUp)}</span></span>` : '',
    a.diDown ? `<span class="thermo-zone-pill"><strong>Down</strong><span class="mini">${ioLabelById(a.diDown)}</span></span>` : ''
  ].filter(Boolean).join('') || `<span class="thermo-zone-pill"><strong>No buttons</strong><span class="mini">Dashboard control only.</span></span>`;
  const issuesHtml = a.issues.length
    ? `<div class="thermo-issues">${a.issues.map(i => `<div class="thermo-issue sev-${i.severity === 'bad' ? 'bad' : i.severity === 'warn' ? 'warn' : 'info'}"><strong>${i.severity === 'bad' ? 'Fix' : i.severity === 'warn' ? 'Check' : 'Info'}:</strong> ${escapeHTML(i.message)}</div>`).join('')}</div>`
    : `<div class="thermo-issues"><div class="thermo-issue sev-info"><strong>Ready:</strong> Dimming Lighting mapping looks good.</div></div>`;
  return `
    <div class="thermo-summary">
      <div class="thermo-summary-head">
        <div>
          <div class="thermo-summary-title">Commissioning summary</div>
          <div class="thermo-summary-sub">Dimming Lighting — up/down buttons with double-tap levels.</div>
        </div>
        <div class="compact-badge ${a.issues.some(i => i.severity === 'bad') ? 'live-off' : 'live-on'}"><span class="k">Status</span><span class="v">${a.readiness}</span></div>
      </div>
      <div class="thermo-sum-grid">
        <div class="thermo-stat"><div class="thermo-stat-k">Dimmer AO</div><div class="thermo-stat-v">${a.ao ? 'Mapped' : 'Required'}</div></div>
        <div class="thermo-stat"><div class="thermo-stat-k">Relay</div><div class="thermo-stat-v">${a.doRelay ? 'Mapped' : 'Optional'}</div></div>
        <div class="thermo-stat"><div class="thermo-stat-k">Buttons</div><div class="thermo-stat-v">${[a.diUp, a.diDown].filter(Boolean).length}/2</div></div>
      </div>
      <div class="thermo-summary-sub" style="margin:6px 0 4px">Outputs</div>
      <div class="thermo-zone-sum">${outPills}</div>
      <div class="thermo-summary-sub" style="margin:6px 0 4px">Inputs</div>
      <div class="thermo-zone-sum">${inPills}</div>
      ${issuesHtml}
    </div>`;
}

function updateDimmingLightingCommissioningSummary(currentMappings = null) {
  const box = document.getElementById('dimmingLightingCommissioningSummary');
  if (!box) return;
  box.innerHTML = renderDimmingLightingCommissioningSummary(currentMappings || collectCurrentWizardMappings());
}

function renderDimmingLightingSummary(inst, settings, live) {
  const maps = inst.mappings || [];
  const mapped = key => maps.some(m => m.input_key === key && m.io_id);
  const state = live?.state || live || {};
  const values = live?.values || {};
  const level = values.ao != null ? Math.round(Number(values.ao)) : (state.level != null ? Math.round(Number(state.level)) : null);
  const parts = [];
  parts.push(`<div style="display:flex;gap:6px;flex-wrap:wrap;margin:0 0 8px">
    ${renderBadge(state.output_on || (level || 0) > 0 ? 'ON' : 'OFF', (state.output_on || (level || 0) > 0) ? '#f5c842' : 'var(--muted)', (state.output_on || (level || 0) > 0) ? 'rgba(245,200,66,.35)' : 'var(--line)')}
    ${level != null ? renderBadge(level + '%', '#f5c842', 'rgba(245,200,66,.25)') : ''}
    ${mapped('di_up') ? renderBadge('UP', 'var(--muted)', 'var(--line)') : ''}
    ${mapped('di_down') ? renderBadge('DOWN', 'var(--muted)', 'var(--line)') : ''}
  </div>`);
  if (state.last_reason) parts.push(`<div style="font-size:11px;color:var(--muted);margin-bottom:4px">${escapeHTML(String(state.last_reason))}</div>`);
  return parts.join('');
}

registerModule('dimming_lighting', {
  hasAuto: false,
  summaryBoxId: 'dimmingLightingCommissioningSummary',
  updateCommissioningSummary(m) { updateDimmingLightingCommissioningSummary(m); },
  renderSummary(inst, s, live) { return renderDimmingLightingSummary(inst, s, live); },
});
