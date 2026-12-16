// public/js/modules/mod_interlocked_switches.js

function analyzeInterlockedSwitchesMappings(currentMappings = {}) {
  const map = key => Number(currentMappings[key] || 0) || null;
  const switch1 = map('switch_di');
  const switch2 = map('switch_di_2');
  const switch3 = map('switch_di_3');
  const switch4 = map('switch_di_4');
  const switch5 = map('switch_di_5');
  const switch6 = map('switch_di_6');
  const relay1  = map('light_relay');
  const relay2  = map('light_relay_2');
  const relay3  = map('light_relay_3');
  const relay4  = map('light_relay_4');
  const issues  = [];

  const switches = [switch1, switch2, switch3, switch4, switch5, switch6].filter(Boolean);
  const relays = [relay1, relay2, relay3, relay4].filter(Boolean);
  if (!relay1) issues.push({ severity: 'bad', message: 'Map at least one light relay output.' });
  if (!switch1) issues.push({ severity: 'bad', message: 'Map at least one switch input.' });
  if (new Set(relays).size < relays.length) issues.push({ severity: 'warn', message: 'Same relay mapped more than once.' });
  if (new Set(switches).size < switches.length) issues.push({ severity: 'warn', message: 'Same switch DI mapped more than once.' });

  const readiness = issues.some(i => i.severity === 'bad') ? 'Needs fixes' : issues.some(i => i.severity === 'warn') ? 'Check mappings' : 'Ready';
  return { switches, relays, issues, readiness };
}

function renderInterlockedSwitchesCommissioningSummary(currentMappings = {}) {
  const a = analyzeInterlockedSwitchesMappings(currentMappings);
  const outPills = a.relays.map((id, i) =>
    `<span class="thermo-zone-pill"><strong>Relay ${i + 1}</strong><span class="mini">${ioLabelById(id)}</span></span>`
  ).join('') || `<span class="thermo-zone-pill"><strong>No output</strong><span class="mini">Map a relay to continue.</span></span>`;
  const inPills = a.switches.map((id, i) =>
    `<span class="thermo-zone-pill"><strong>Switch ${i + 1}</strong><span class="mini">${ioLabelById(id)}</span></span>`
  ).join('') || `<span class="thermo-zone-pill"><strong>No switches</strong><span class="mini">Map at least one switch DI.</span></span>`;
  const issuesHtml = a.issues.length
    ? `<div class="thermo-issues">${a.issues.map(i => `<div class="thermo-issue sev-${i.severity === 'bad' ? 'bad' : i.severity === 'warn' ? 'warn' : 'info'}"><strong>${i.severity === 'bad' ? 'Fix' : i.severity === 'warn' ? 'Check' : 'Info'}:</strong> ${escapeHTML(i.message)}</div>`).join('')}</div>`
    : `<div class="thermo-issues"><div class="thermo-issue sev-info"><strong>Ready:</strong> Interlocked switches mapping looks good.</div></div>`;
  return `
    <div class="thermo-summary">
      <div class="thermo-summary-head">
        <div>
          <div class="thermo-summary-title">Commissioning summary</div>
          <div class="thermo-summary-sub">Interlocked Switches — multiple switch points control one light.</div>
        </div>
        <div class="compact-badge ${a.issues.some(i => i.severity === 'bad') ? 'live-off' : 'live-on'}"><span class="k">Status</span><span class="v">${a.readiness}</span></div>
      </div>
      <div class="thermo-sum-grid">
        <div class="thermo-stat"><div class="thermo-stat-k">Switches</div><div class="thermo-stat-v">${a.switches.length}</div></div>
        <div class="thermo-stat"><div class="thermo-stat-k">Relays</div><div class="thermo-stat-v">${a.relays.length}</div></div>
      </div>
      <div class="thermo-summary-sub" style="margin:6px 0 4px">Outputs</div>
      <div class="thermo-zone-sum">${outPills}</div>
      <div class="thermo-summary-sub" style="margin:6px 0 4px">Inputs</div>
      <div class="thermo-zone-sum">${inPills}</div>
      ${issuesHtml}
    </div>`;
}

function updateInterlockedSwitchesCommissioningSummary(currentMappings = null) {
  const box = document.getElementById('interlockedSwitchesCommissioningSummary');
  if (!box) return;
  box.innerHTML = renderInterlockedSwitchesCommissioningSummary(currentMappings || collectCurrentWizardMappings());
}

function renderInterlockedSwitchesSummary(inst, settings, live) {
  const maps = inst.mappings || [];
  const mapped = key => maps.some(m => m.input_key === key && m.io_id);
  const state = live?.state || live || {};
  const switchCount = ['switch_di', 'switch_di_2', 'switch_di_3', 'switch_di_4', 'switch_di_5', 'switch_di_6'].filter(mapped).length;
  const parts = [];
  parts.push(`<div style="display:flex;gap:6px;flex-wrap:wrap;margin:0 0 8px">
    ${renderBadge(state.output_on ? 'ON' : 'OFF', state.output_on ? '#22d97a' : 'var(--muted)', state.output_on ? 'rgba(34,217,122,.25)' : 'var(--line)')}
    ${switchCount ? renderBadge(switchCount + ' SWITCH' + (switchCount > 1 ? 'ES' : ''), 'var(--text)', 'var(--line)') : ''}
    ${settings.control_type ? renderBadge(String(settings.control_type).toUpperCase(), '#f5c842', 'rgba(245,200,66,.25)') : ''}
  </div>`);
  if (state.last_reason) parts.push(`<div style="font-size:11px;color:var(--muted);margin-bottom:4px">${escapeHTML(String(state.last_reason))}</div>`);
  return parts.join('');
}

registerModule('interlocked_switches', {
  hasAuto: false,
  summaryBoxId: 'interlockedSwitchesCommissioningSummary',
  updateCommissioningSummary(m) { updateInterlockedSwitchesCommissioningSummary(m); },
  renderSummary(inst, s, live) { return renderInterlockedSwitchesSummary(inst, s, live); },
});
