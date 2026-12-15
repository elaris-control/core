// src/modules/motion_daylight.js
// Motion + Daylight module — thin wrapper around light_module_factory.

const { createLightModule } = require('./light_module_factory');

module.exports = createLightModule({
  moduleId: 'MOTION_DAYLIGHT_MODULE',
  handlerName: 'motionDaylightHandler',
  automationPath: 'motion_daylight',
});
