// src/modules/motion_light.js
// Motion Light module — thin wrapper around light_module_factory.

const { createLightModule } = require('./light_module_factory');

module.exports = createLightModule({
  moduleId: 'MOTION_LIGHT_MODULE',
  handlerName: 'motionLightHandler',
  automationPath: 'motion_light',
});
