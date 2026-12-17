'use strict';
// Shared classification helpers for IO history queries and rollups.

const BINARY_TYPES = new Set([
  'relay', 'do', 'di', 'switch', 'binary_sensor', 'bool', 'boolean',
  'digital_input', 'digital_output',
]);

const NUMERIC_TYPES = new Set([
  'sensor', 'analog', 'ai', 'ao', 'analog_out', 'analog_output', 'analog_input',
  'dimmer', 'pwm', 'number',
]);

function normalizeIoType(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

function isBinaryHistoryIo(io) {
  const type = normalizeIoType(io && io.type);
  const key = String(io && io.key || '').toLowerCase();
  const name = String(io && io.name || '').toLowerCase();
  if (BINARY_TYPES.has(type)) return true;
  if (type === 'sensor' || type === '') {
    return key.includes('di_') || key.startsWith('di') || key.includes('_call') ||
      key.includes('switch') || key.includes('button') || key.includes('pir') ||
      name.includes('switch') || name.includes('button') || name.includes('call') ||
      name.includes('pir');
  }
  return false;
}

function isNumericHistoryIo(io) {
  if (!io) return false;
  if (isBinaryHistoryIo(io)) return false;
  const type = normalizeIoType(io.type);
  return NUMERIC_TYPES.has(type);
}

function pickHistoryBucket(hours) {
  const h = Number(hours) || 24;
  if (h <= 2) return null;
  if (h <= 48) return { size: '5m', label: 'rollup_5m' };
  if (h <= 720) return { size: '1h', label: 'rollup_1h' };
  return { size: '1d', label: 'rollup_1d' };
}

module.exports = {
  normalizeIoType,
  isBinaryHistoryIo,
  isNumericHistoryIo,
  pickHistoryBucket,
};
