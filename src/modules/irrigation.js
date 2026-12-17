// src/modules/irrigation.js
// Irrigation module — MODULE definition + engine handler + API routes

const { irrigationHandler, IRRIGATION_MODULE } = require('../automation/irrigation');

const MODULE = IRRIGATION_MODULE;

const handler = irrigationHandler;

function routes(app, ctx) {
  // No module-specific routes — engine registration only.
}

module.exports = { MODULE, handler, routes };
