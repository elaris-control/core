// public/js/modules/mod_awning.js

function analyzeAwningMappings(currentMappings = {}) {
  const map = key => Number(currentMappings[key] || 0) || null;
  const relayOpen   = map('relay_open');
  const relayClose  = map('relay_close');
  const wind        = map('wind_sensor');
  const rain        = map('rain_sensor');
  const lux         = map('lux_sensor');
  const tempOutdoor = map('temp_outdoor');
  const endstopOpen = map('endstop_open');
  const endstopClose = map('endstop_close');
  const issues      = [];

  if (!relayOpen) issues.push({ severity: 'bad', message: 'Map the open relay output.' });
  if (!relayClose) issues.push({ severity: 'bad', message: 'Map the close relay output.' });
  if (relayOpen && relayClose && relayOpen === relayClose) issues.push({ severity: 'bad', message: 'Open and close must use different relays.' });
  if (!wind) issues.push({ severity: 'bad', message: 'Map a wind sensor — wind protection requires it.' });
  if (!rain) issues.push({ severity: 'info', message: 'No rain sensor mapped. Rain protection will be disabled.' });
  if (!lux) issues.push({ severity: 'info', message: 'No sun intensity sensor mapped. Automatic deployment will be limited.' });
  if (endstopOpen && endstopClose && endstopOpen === endstopClose) issues.push({ severity: 'warn', message: 'Open and close end-stops use the same IO.' });

  const readiness = issues.some(i => i.severity === 'bad') ? 'Needs fixes' : issues.some(i => i.severity === 'warn') ? 'Check mappings' : 'Ready';
  return { relayOpen, relayClose, wind, rain, lux, tempOutdoor, endstopOpen, endstopClose, issues, readiness };
}

function renderAwningCommissioningSummary(currentMappings = {}) {
  const a = analyzeAwningMappings(currentMappings);
  const outPills = [
    a.relayOpen ? `<span class="thermo-zone-pill"><strong>Open</strong><span class="mini">${ioLabelById(a.relayOpen)}</span></span>` : '',
    a.relayClose ? `<span class="thermo-zone-pill"><strong>Close</strong><span class="mini">${ioLabelById(a.relayClose)}</span></span>` : ''
  ].filter(Boolean).join('') || `<span class="thermo-zone-pill"><strong>No outputs</strong><span class="mini">Open and close relays are required.</span></span>`;
  const inPills = [
    a.wind ? `<span class="thermo-zone-pill"><strong>Wind</strong><span class="mini">${ioLabelById(a.wind)}</span></span>` : '',
    a.rain ? `<span class="thermo-zone-pill"><strong>Rain</strong><span class="mini">${ioLabelById(a.rain)}</span></span>` : '',
    a.lux ? `<span class="thermo-zone-pill"><strong>Sun</strong><span class="mini">${ioLabelById(a.lux)}</span></span>` : '',
    a.tempOutdoor ? `<span class="thermo-zone-pill"><strong>Outdoor</strong><span class="mini">${ioLabelById(a.tempOutdoor)}</span></span>` : '',
    a.endstopOpen ? `<span class="thermo-zone-pill"><strong>End-stop open</strong><span class="mini">${ioLabelById(a.endstopOpen)}</span></span>` : '',
    a.endstopClose ? `<span class="thermo-zone-pill"><strong>End-stop close</strong><span class="mini">${ioLabelById(a.endstopClose)}</span></span>` : ''
  ].filter(Boolean).join('') || `<span class="thermo-zone-pill"><strong>No inputs</strong><span class="mini">Wind sensor is required.</span></span>`;
  const issuesHtml = a.issues.length
    ? `<div class="thermo-issues">${a.issues.map(i => `<div class="thermo-issue sev-${i.severity === 'bad' ? 'bad' : i.severity === 'warn' ? 'warn' : 'info'}"><strong>${i.severity === 'bad' ? 'Fix' : i.severity === 'warn' ? 'Check' : 'Info'}:</strong> ${escapeHTML(i.message)}</div>`).join('')}</div>`
    : `<div class="thermo-issues"><div class="thermo-issue sev-info"><strong>Ready:</strong> Awning mapping looks good.</div></div>`;
  return `
    <div class="thermo-summary">
      <div class="thermo-summary-head">
        <div>
          <div class="thermo-summary-title">Commissioning summary</div>
          <div class="thermo-summary-sub">Awning — wind / rain protection and sun shading.</div>
        </div>
        <div class="compact-badge ${a.issues.some(i => i.severity === 'bad') ? 'live-off' : 'live-on'}"><span class="k">Status</span><span class="v">${a.readiness}</span></div>
      </div>
      <div class="thermo-sum-grid">
        <div class="thermo-stat"><div class="thermo-stat-k">Relays</div><div class="thermo-stat-v">${[a.relayOpen, a.relayClose].filter(Boolean).length}/2</div></div>
        <div class="thermo-stat"><div class="thermo-stat-k">Wind</div><div class="thermo-stat-v">${a.wind ? 'Mapped' : 'Required'}</div></div>
        <div class="thermo-stat"><div class="thermo-stat-k">Rain</div><div class="thermo-stat-v">${a.rain ? 'Mapped' : 'Optional'}</div></div>
        <div class="thermo-stat"><div class="thermo-stat-k">Sun</div><div class="thermo-stat-v">${a.lux ? 'Mapped' : 'Optional'}</div></div>
      </div>
      <div class="thermo-summary-sub" style="margin:6px 0 4px">Outputs</div>
      <div class="thermo-zone-sum">${outPills}</div>
      <div class="thermo-summary-sub" style="margin:6px 0 4px">Inputs</div>
      <div class="thermo-zone-sum">${inPills}</div>
      ${issuesHtml}
    </div>`;
}

function updateAwningCommissioningSummary(currentMappings = null) {
  const box = document.getElementById('awningCommissioningSummary');
  if (!box) return;
  box.innerHTML = renderAwningCommissioningSummary(currentMappings || collectCurrentWizardMappings());
}

function renderAwningSummary(inst, settings, live) {
  const maps = inst.mappings || [];
  const mapped = key => maps.some(m => m.input_key === key && m.io_id);
  const state = live?.state || live || {};
  const values = live?.values || {};
  const warns = [];
  if (!mapped('relay_open') || !mapped('relay_close')) warns.push('Relays not fully mapped');
  if (!mapped('wind_sensor')) warns.push('No wind sensor');
  const openOn = values.relay_open === 'ON';
  const closeOn = values.relay_close === 'ON';
  const parts = [];
  parts.push(`<div style="display:flex;gap:6px;flex-wrap:wrap;margin:0 0 8px">
    ${renderBadge(state.status ? String(state.status).toUpperCase() : 'IDLE', (openOn || closeOn) ? '#22d97a' : 'var(--muted2)', (openOn || closeOn) ? 'rgba(34,217,122,.35)' : 'var(--line)')}
    ${openOn ? renderBadge('OPENING', '#22d97a', 'rgba(34,217,122,.35)') : ''}
    ${closeOn ? renderBadge('CLOSING', '#f59e0b', 'rgba(245,158,11,.35)') : ''}
    ${state.rain_detected ? renderBadge('RAIN', '#1d8cff', 'rgba(29,140,255,.35)') : ''}
    ${state.sun_detected ? renderBadge('SUN', '#f5c842', 'rgba(245,200,66,.25)') : ''}
  </div>`);
  if (state.last_reason) parts.push(`<div style="font-size:11px;color:var(--muted);margin-bottom:4px">${escapeHTML(String(state.last_reason))}</div>`);
  if (warns.length) parts.push(`<div style="display:flex;gap:6px;flex-wrap:wrap;margin:0 0 10px">${warns.map(w => renderBadge('⚠ ' + w, '#f59e0b', 'rgba(245,158,11,.35)')).join('')}</div>`);
  return parts.join('');
}

registerModule('awning', {
  hasAuto: false,
  summaryBoxId: 'awningCommissioningSummary',
  updateCommissioningSummary(m) { updateAwningCommissioningSummary(m); },
  renderSummary(inst, s, live) { return renderAwningSummary(inst, s, live); },
});
