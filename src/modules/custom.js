// src/modules/custom.js
// Industrial Logic module — MODULE definition + engine handler + API routes

const { customHandler, CUSTOM_MODULE } = require('../automation/custom');

const MODULE = CUSTOM_MODULE;

const handler = customHandler;

function routes(app, ctx) {
  const { requireEngineerAccess, engine, access, getInstanceWithDefinition } = ctx;

  // POST /api/automation/custom/:id/test  { rules, test_values, test_context }
  app.post('/api/automation/custom/:id/test', requireEngineerAccess, (req, res) => {
    try {
      const instId = Number(req.params.id);
      const { inst, def } = getInstanceWithDefinition(instId);
      if (!inst || !def) return res.status(404).json({ ok: false, error: 'instance_not_found' });
      if (def.id !== 'custom') return res.status(404).json({ ok: false, error: 'instance_not_found' });
      const ref = access.getModuleInstanceSiteRef(instId);
      if (!ref) return res.status(404).json({ ok: false, error: 'instance_not_found' });
      if (!access.canAccessSiteRef(req, ref)) return res.status(403).json({ ok: false, error: 'forbidden' });

      const engineCtx = engine.makeCtx(inst);
      engineCtx._engine = engine;

      let siteInfo = null;
      try {
        siteInfo = engine.db.prepare('SELECT lat, lon, timezone FROM sites WHERE id = ?').get(Number(inst.site_id)) || null;
      } catch (_) {}
      engineCtx._siteInfo = siteInfo;

      const rules = Array.isArray(req.body?.rules) ? req.body.rules : [];
      const testValues = req.body?.test_values || req.body?.values || {};
      const testContext = req.body?.test_context || {};
      const { evaluateRules, collectAllIOValues, summarizeTestContext } = require('../automation/custom_test_helper');

      const results = evaluateRules({ ctx: engineCtx, rules, testValues, siteInfo, testContext });
      const values = collectAllIOValues(engine, { testValues });
      const context = summarizeTestContext((() => {
        const base = siteInfo && typeof siteInfo === 'object' ? { ...siteInfo } : {};
        const forced = {};
        const time = String(testContext?.time_hhmm || testContext?.time || '').trim();
        const m = time.match(/^(\d{1,2}):(\d{2})$/);
        if (m) {
          const hh = Number(m[1]);
          const mm = Number(m[2]);
          if (Number.isFinite(hh) && Number.isFinite(mm) && hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
            forced.hour = hh;
            forced.minute = mm;
          }
        }
        const wd = String(testContext?.weekday || '').trim().slice(0, 3).toLowerCase();
        if (['sun','mon','tue','wed','thu','fri','sat'].includes(wd)) forced.weekday = wd;
        if (Object.keys(forced).length) base.__test_parts = forced;
        return base;
      })());
      res.json({ ok: true, values, results, context });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });
}

module.exports = { MODULE, handler, routes };
