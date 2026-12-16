// public/js/modules/mod_basic_thermostat.js

function analyzeBasicThermostatMappings(currentMappings = {}) {
  const map = key => Number(currentMappings[key] || 0) || null;
  const tempRoom = map('temp_room');
  const acRelay  = map('ac_relay');
  const issues   = [];

  if (!tempRoom) issues.push({ severity: 'bad', message: 'Map a room temperature sensor.' });
  if (!acRelay) issues.push({ severity: 'bad', message: 'Map a heat/cool output relay.' });
  if (tempRoom && acRelay && tempRoom === acRelay) issues.push({ severity: 'bad', message: 'Temperature sensor and output relay must use different IOs.' });

  const readiness = issues.some(i => i.severity === 'bad') ? 'Needs fixes' : 'Ready';
  return { tempRoom, acRelay, issues, readiness };
}

function renderBasicThermostatCommissioningSummary(currentMappings = {}) {
  const a = analyzeBasicThermostatMappings(currentMappings);
  const inPills = a.tempRoom
    ? `<span class="thermo-zone-pill"><strong>Room temp</strong><span class="mini">${ioLabelById(a.tempRoom)}</span></span>`
    : `<span class="thermo-zone-pill"><strong>No sensor</strong><span class="mini">Map a temperature sensor.</span></span>`;
  const outPills = a.acRelay
    ? `<span class="thermo-zone-pill"><strong>Output</strong><span class="mini">${ioLabelById(a.acRelay)}</span></span>`
    : `<span class="thermo-zone-pill"><strong>No output</strong><span class="mini">Map a relay output.</span></span>`;
  const issuesHtml = a.issues.length
    ? `<div class="thermo-issues">${a.issues.map(i => `<div class="thermo-issue sev-${i.severity === 'bad' ? 'bad' : i.severity === 'warn' ? 'warn' : 'info'}"><strong>${i.severity === 'bad' ? 'Fix' : 'Check'}:</strong> ${escapeHTML(i.message)}</div>`).join('')}</div>`
    : `<div class="thermo-issues"><div class="thermo-issue sev-info"><strong>Ready:</strong> Basic Thermostat mapping looks good.</div></div>`;
  return `
    <div class="thermo-summary">
      <div class="thermo-summary-head">
        <div>
          <div class="thermo-summary-title">Commissioning summary</div>
          <div class="thermo-summary-sub">One room sensor and one output relay.</div>
        </div>
        <div class="compact-badge ${a.issues.some(i => i.severity === 'bad') ? 'live-off' : 'live-on'}"><span class="k">Status</span><span class="v">${a.readiness}</span></div>
      </div>
      <div class="thermo-sum-grid">
        <div class="thermo-stat"><div class="thermo-stat-k">Room sensor</div><div class="thermo-stat-v">${a.tempRoom ? 'Mapped' : 'Required'}</div></div>
        <div class="thermo-stat"><div class="thermo-stat-k">Output relay</div><div class="thermo-stat-v">${a.acRelay ? 'Mapped' : 'Required'}</div></div>
      </div>
      <div class="thermo-summary-sub" style="margin:6px 0 4px">Outputs</div>
      <div class="thermo-zone-sum">${outPills}</div>
      <div class="thermo-summary-sub" style="margin:6px 0 4px">Inputs</div>
      <div class="thermo-zone-sum">${inPills}</div>
      ${issuesHtml}
    </div>`;
}

function updateBasicThermostatCommissioningSummary(currentMappings = null) {
  const box = document.getElementById('basicThermostatCommissioningSummary');
  if (!box) return;
  box.innerHTML = renderBasicThermostatCommissioningSummary(currentMappings || collectCurrentWizardMappings());
}

function renderBasicThermostatSummary(inst, settings, live) {
  const state = live?.state || live || {};
  const values = live?.values || {};
  const parts = [];
  const temp = values.temp_room != null ? Number(values.temp_room).toFixed(1) + '°C' : '—';
  const mode = String(state.mode || settings.mode || 'heating').toUpperCase();
  const outputOn = values.ac_relay === 'ON' || !!state.output_on;
  parts.push(`<div style="display:flex;gap:6px;flex-wrap:wrap;margin:0 0 8px">
    ${renderBadge(mode, mode === 'COOLING' ? '#1d8cff' : mode === 'OFF' ? '#f59e0b' : '#f5c842', 'rgba(245,200,66,.35)')}
    ${renderBadge('ROOM ' + temp, 'var(--muted)', 'var(--line)')}
    ${renderBadge(outputOn ? 'ON' : 'OFF', outputOn ? '#22d97a' : 'var(--muted)', outputOn ? 'rgba(34,217,122,.25)' : 'var(--line)')}
  </div>`);
  if (state.last_reason) parts.push(`<div style="font-size:11px;color:var(--muted);margin-bottom:4px">${escapeHTML(String(state.last_reason))}</div>`);
  return parts.join('');
}

registerModule('basic_thermostat', {
  hasAuto: true,
  summaryBoxId: 'basicThermostatCommissioningSummary',
  updateCommissioningSummary(m) { updateBasicThermostatCommissioningSummary(m); },
  renderSummary(inst, s, live) { return renderBasicThermostatSummary(inst, s, live); },
});
