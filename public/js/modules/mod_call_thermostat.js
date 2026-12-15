// public/js/modules/mod_call_thermostat.js

function analyzeCallThermostatMappings(currentMappings = {}) {
  const map = key => Number(currentMappings[key] || 0) || null;
  const call   = map('zone_1_call');
  const output = map('zone_1_output');
  const pump   = map('zone_1_pump');
  const issues = [];

  if (!call) issues.push({ severity: 'bad', message: 'Map the thermostat call input.' });
  if (!output) issues.push({ severity: 'bad', message: 'Map the output relay.' });
  if (call && output && call === output) issues.push({ severity: 'bad', message: 'Call input and output relay must use different IOs.' });
  if (pump && (pump === output || pump === call)) issues.push({ severity: 'bad', message: 'Pump relay reuses another mapped IO.' });

  const readiness = issues.some(i => i.severity === 'bad') ? 'Needs fixes' : 'Ready';
  return { call, output, pump, issues, readiness };
}

function renderCallThermostatCommissioningSummary(currentMappings = {}) {
  const a = analyzeCallThermostatMappings(currentMappings);
  const inPills = a.call
    ? `<span class="thermo-zone-pill"><strong>Call input</strong><span class="mini">${ioLabelById(a.call)}</span></span>`
    : `<span class="thermo-zone-pill"><strong>No call</strong><span class="mini">Map a thermostat call contact.</span></span>`;
  const outPills = [
    a.output ? `<span class="thermo-zone-pill"><strong>Output</strong><span class="mini">${ioLabelById(a.output)}</span></span>` : '',
    a.pump ? `<span class="thermo-zone-pill"><strong>Pump</strong><span class="mini">${ioLabelById(a.pump)}</span></span>` : ''
  ].filter(Boolean).join('') || `<span class="thermo-zone-pill"><strong>No output</strong><span class="mini">Map an output relay.</span></span>`;
  const issuesHtml = a.issues.length
    ? `<div class="thermo-issues">${a.issues.map(i => `<div class="thermo-issue sev-${i.severity === 'bad' ? 'bad' : i.severity === 'warn' ? 'warn' : 'info'}"><strong>${i.severity === 'bad' ? 'Fix' : 'Check'}:</strong> ${escapeHTML(i.message)}</div>`).join('')}</div>`
    : `<div class="thermo-issues"><div class="thermo-issue sev-info"><strong>Ready:</strong> Call Thermostat mapping looks good.</div></div>`;
  return `
    <div class="thermo-summary">
      <div class="thermo-summary-head">
        <div>
          <div class="thermo-summary-title">Commissioning summary</div>
          <div class="thermo-summary-sub">External call contact drives one output relay and optional pump.</div>
        </div>
        <div class="compact-badge ${a.issues.some(i => i.severity === 'bad') ? 'live-off' : 'live-on'}"><span class="k">Status</span><span class="v">${a.readiness}</span></div>
      </div>
      <div class="thermo-sum-grid">
        <div class="thermo-stat"><div class="thermo-stat-k">Call input</div><div class="thermo-stat-v">${a.call ? 'Mapped' : 'Required'}</div></div>
        <div class="thermo-stat"><div class="thermo-stat-k">Output relay</div><div class="thermo-stat-v">${a.output ? 'Mapped' : 'Required'}</div></div>
        <div class="thermo-stat"><div class="thermo-stat-k">Pump</div><div class="thermo-stat-v">${a.pump ? 'Mapped' : 'Optional'}</div></div>
      </div>
      <div class="thermo-summary-sub" style="margin:6px 0 4px">Inputs</div>
      <div class="thermo-zone-sum">${inPills}</div>
      <div class="thermo-summary-sub" style="margin:6px 0 4px">Outputs</div>
      <div class="thermo-zone-sum">${outPills}</div>
      ${issuesHtml}
    </div>`;
}

function updateCallThermostatCommissioningSummary(currentMappings = null) {
  const box = document.getElementById('callThermostatCommissioningSummary');
  if (!box) return;
  box.innerHTML = renderCallThermostatCommissioningSummary(currentMappings || collectCurrentWizardMappings());
}

function renderCallThermostatSummary(inst, settings, live) {
  const state = live?.state || live || {};
  const values = live?.values || {};
  const parts = [];
  const callRaw = values.zone_1_call;
  const callDemand = callRaw === 'ON' || callRaw === '1' || callRaw === 'true';
  const outputOn = values.zone_1_output === 'ON' || !!state.output_on;
  const pumpOn = values.zone_1_pump === 'ON';
  parts.push(`<div style="display:flex;gap:6px;flex-wrap:wrap;margin:0 0 8px">
    ${renderBadge(callDemand ? 'CALL ON' : 'CALL OFF', callDemand ? '#22d97a' : 'var(--muted)', callDemand ? 'rgba(34,217,122,.35)' : 'var(--line)')}
    ${renderBadge(outputOn ? 'OUTPUT ON' : 'OUTPUT OFF', outputOn ? '#22d97a' : 'var(--muted)', outputOn ? 'rgba(34,217,122,.25)' : 'var(--line)')}
    ${pumpOn ? renderBadge('PUMP ON', '#1d8cff', 'rgba(29,140,255,.28)') : ''}
    ${state.mode ? renderBadge(String(state.mode).toUpperCase(), '#f5c842', 'rgba(245,200,66,.35)') : ''}
  </div>`);
  if (state.last_reason) parts.push(`<div style="font-size:11px;color:var(--muted);margin-bottom:4px">${escapeHTML(String(state.last_reason))}</div>`);
  return parts.join('');
}

registerModule('call_thermostat', {
  hasAuto: true,
  summaryBoxId: 'callThermostatCommissioningSummary',
  updateCommissioningSummary(m) { updateCallThermostatCommissioningSummary(m); },
  renderSummary(inst, s, live) { return renderCallThermostatSummary(inst, s, live); },
});
