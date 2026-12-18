'use strict';
// Shared sensor freshness rules.
// Periodic sensors (temperature, humidity, lux, power, analog inputs, ...) publish
// new values on their update interval; event-driven IOs (relays, DI, binary sensors)
// only publish on change and must never be treated as stale by age.

const DEFAULT_SENSOR_STALE_MS = 120 * 1000;

const NON_PERIODIC_TYPES = new Set([
  'relay', 'do', 'switch', 'ao', 'analog_out', 'analog_output', 'dimmer', 'pwm', 'light',
  'di', 'binary_sensor', 'digital_input',
  'button', 'number', 'select', 'fan', 'cover', 'climate', 'lock', 'text_sensor',
]);

function isPeriodicSensorIO(io) {
  if (!io) return false;
  const type = String(io.type || '').trim().toLowerCase();
  const hw = String(io.hw_type || '').trim().toLowerCase();
  const kind = String(io.kind || '').trim().toLowerCase();
  if (NON_PERIODIC_TYPES.has(type) || NON_PERIODIC_TYPES.has(hw) || NON_PERIODIC_TYPES.has(kind)) return false;
  if (type === 'sensor' || type === 'ai') return true;
  if (hw === 'analog' || hw === 'analog_input' || hw === 'ai' || hw === 'sensor') return true;
  if (kind === 'analog_input' || kind === 'ai' || kind === 'sensor') return true;
  return false;
}

function isStaleTimestamp(ts, now, maxAgeMs) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return false;
  const limit = Number.isFinite(Number(maxAgeMs)) && Number(maxAgeMs) > 0
    ? Number(maxAgeMs)
    : DEFAULT_SENSOR_STALE_MS;
  const current = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  return (current - n) > limit;
}

function isFiniteSensorValue(value) {
  if (value == null) return false;
  const raw = String(value).trim();
  if (!raw) return false;
  if (/^[+-]?nan$/i.test(raw) || /^[+-]?inf(inity)?$/i.test(raw)) return false;
  return Number.isFinite(Number(raw));
}

module.exports = {
  DEFAULT_SENSOR_STALE_MS,
  isPeriodicSensorIO,
  isStaleTimestamp,
  isFiniteSensorValue,
};
