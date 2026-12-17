// src/modules/hydronic_manager.js
// Hydronic Manager module — MODULE definition + engine handler + API routes

const { hydronicManagerHandler, HYDRONIC_MANAGER_MODULE } = require('../automation/hydronic_manager');

const MODULE = HYDRONIC_MANAGER_MODULE;

const handler = hydronicManagerHandler;

function routes(app, ctx) {
  // No module-specific routes — engine registration only.
}

module.exports = { MODULE, handler, routes };
