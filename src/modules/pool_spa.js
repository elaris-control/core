// src/modules/pool_spa.js
// Pool & Spa module — MODULE definition + engine handler + API routes

const { poolSpaHandler, POOL_SPA_MODULE } = require('../automation/pool_spa');

const MODULE = POOL_SPA_MODULE;

const handler = poolSpaHandler;

function routes(app, ctx) {
  // No module-specific routes — engine registration only.
}

module.exports = { MODULE, handler, routes };
