// src/modules/load_shifter.js
// Load Shifter module — MODULE definition + engine handler + API routes

const { loadShifterHandler, LOAD_SHIFTER_MODULE } = require('../automation/load_shifter');

const MODULE = LOAD_SHIFTER_MODULE;

const handler = loadShifterHandler;

function routes(app, ctx) {
  // No module-specific routes — engine registration only.
}

module.exports = { MODULE, handler, routes };
