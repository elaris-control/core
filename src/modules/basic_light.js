// src/modules/basic_light.js
// Basic Light module — thin wrapper around light_module_factory.

const { createLightModule } = require('./light_module_factory');

module.exports = createLightModule({
  moduleId: 'BASIC_LIGHT_MODULE',
  handlerName: 'basicLightHandler',
  automationPath: 'basic_light',
});
