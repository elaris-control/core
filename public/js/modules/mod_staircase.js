// public/js/modules/mod_staircase.js

function analyzeStaircaseMappings(currentMappings = {}) {
  const map = key => Number(currentMappings[key] || 0) || null;
  const relay    = map('light_relay');
  const relay2   = map('light_relay_2');
  const relay3   = map('light_relay_3');
  const relay4   = map('light_relay_4');
  const button1  = map('switch_di');
  const button2  = map('switch_di_2');
  const button3  = map('switch_di_3');
  const button4  = map('switch_di_4');
  const pir      = map('pir_sensor');
  const issues   = [];

  if (!relay) issues.push({ severity: 'bad', message: 'Map at least one light relay output.' });
  const buttons = [button1, button2, button3, button4].filter(Boolean);
  if (!buttons.length && !pir) issues.push({ severity: 'warn', message: 'Map at least one button or PIR sensor.' });
  if (!pir) issues.push({ severity: 'info', message: 'No PIR sensor mapped. The staircase runs on buttons and timer only.' });

  const relays = [relay, relay2, relay3, relay4].filter(Boolean);
  if (new Set(relays).size < relays.length) issues.push({ severity: 'warn', message: 'Same relay mapped more than once.' });
  const inputs = [...buttons, pir].filter(Boolean);
  if (new Set(inputs).size < inputs.length) issues.push({ severity: 'warn', message: 'Same button/PIR mapped more than once.' });

  const readiness = issues.some(i => i.severity === 'bad') ? 'Needs fixes' : issues.some(i => i.severity === 'warn') ? 'Check mappings' : 'Ready';
  return { relay, relay2, relay3, relay4, buttons, pir, issues, readiness, relayCount: relays.length };
}

function renderStaircaseCommissioningSummary(currentMappings = {}) {
  const a = analyzeStaircaseMappings(currentMappings);
  const outPills = [a.relay, a.relay2, a.relay3, a.relay4].filter(Boolean).map((id, i) =>
    `<span class="thermo-zone-pill"><strong>Relay ${i + 1}</strong><span class="mini">${ioLabelById(id)}</span></span>`
  ).join('') || `<span class="thermo-zone-pill"><strong>No output</strong><span class="mini">Map a relay to continue.</span></span>`;
  const inPills = [
    ...a.buttons.map((id, i) => `<span class="thermo-zone-pill"><strong>Button ${i + 1}</strong><span class="mini">${ioLabelById(id)}</span></span>`),
    a.pir ? `<span class="thermo-zone-pill"><strong>PIR</strong><span class="mini">${ioLabelById(a.pir)}</span></span>` : ''
  ].filter(Boolean).join('') || `<span class="thermo-zone-pill"><strong>No inputs</strong><span class="mini">Map a button or PIR sensor.</span></span>`;
  const issuesHtml = a.issues.length
    ? `<div class="thermo-issues">${a.issues.map(i => `<div class="thermo-issue sev-${i.severity === 'bad' ? 'bad' : i.severity === 'warn' ? 'warn' : 'info'}"><strong>${i.severity === 'bad' ? 'Fix' : i.severity === 'warn' ? 'Check' : 'Info'}:</strong> ${escapeHTML(i.message)}</div>`).join('')}</div>`
    : `<div class="thermo-issues"><div class="thermo-issue sev-info"><strong>Ready:</strong> Staircase mapping looks good.</div></div>`;
  return `
    <div class="thermo-summary">
      <div class="thermo-summary-head">
        <div>
          <div class="thermo-summary-title">Commissioning summary</div>
          <div class="thermo-summary-sub">Staircase — buttons and optional PIR share one OFF timer.</div>
        </div>
        <div class="compact-badge ${a.issues.some(i => i.severity === 'bad') ? 'live-off' : 'live-on'}"><span class="k">Status</span><span class="v">${a.readiness}</span></div>
      </div>
      <div class="thermo-sum-grid">
        <div class="thermo-stat"><div class="thermo-stat-k">Relay outputs</div><div class="thermo-stat-v">${a.relayCount}</div></div>
        <div class="thermo-stat"><div class="thermo-stat-k">Buttons</div><div class="thermo-stat-v">${a.buttons.length}</div></div>
        <div class="thermo-stat"><div class="thermo-stat-k">PIR</div><div class="thermo-stat-v">${a.pir ? 'Mapped' : 'Optional'}</div></div>
      </div>
      <div class="thermo-summary-sub" style="margin:6px 0 4px">Outputs</div>
      <div class="thermo-zone-sum">${outPills}</div>
      <div class="thermo-summary-sub" style="margin:6px 0 4px">Inputs</div>
      <div class="thermo-zone-sum">${inPills}</div>
      ${issuesHtml}
    </div>`;
}

function updateStaircaseCommissioningSummary(currentMappings = null) {
  const box = document.getElementById('staircaseCommissioningSummary');
  if (!box) return;
  box.innerHTML = renderStaircaseCommissioningSummary(currentMappings || collectCurrentWizardMappings());
}

function renderStaircaseSummary(inst, settings, live) {
  const maps = inst.mappings || [];
  const mapped = key => maps.some(m => m.input_key === key && m.io_id);
  const state = live?.state || live || {};
  const relays = ['light_relay', 'light_relay_2', 'light_relay_3', 'light_relay_4'].filter(mapped);
  const parts = [];
  parts.push(`<div style="display:flex;gap:6px;flex-wrap:wrap;margin:0 0 8px">
    ${renderBadge(state.output_on ? 'ON' : 'OFF', state.output_on ? '#22d97a' : 'var(--muted)', state.output_on ? 'rgba(34,217,122,.25)' : 'var(--line)')}
    ${relays.length ? renderBadge(relays.length + ' RELAY' + (relays.length > 1 ? 'S' : ''), 'var(--text)', 'var(--line)') : ''}
    ${mapped('switch_di') ? renderBadge('BUTTON', 'var(--muted)', 'var(--line)') : ''}
    ${mapped('pir_sensor') ? renderBadge('PIR', 'var(--muted)', 'var(--line)') : ''}
    ${state.source && state.source !== 'idle' ? renderBadge(String(state.source).replace(/_/g, ' ').toUpperCase(), '#f5c842', 'rgba(245,200,66,.25)') : ''}
  </div>`);
  if (state.last_reason) parts.push(`<div style="font-size:11px;color:var(--muted);margin-bottom:4px">${escapeHTML(String(state.last_reason))}</div>`);
  return parts.join('');
}

registerModule('staircase', {
  hasAuto: false,
  summaryBoxId: 'staircaseCommissioningSummary',
  updateCommissioningSummary(m) { updateStaircaseCommissioningSummary(m); },
  renderSummary(inst, s, live) { return renderStaircaseSummary(inst, s, live); },
});
