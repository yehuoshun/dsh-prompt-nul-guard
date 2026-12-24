import { NUL } from './sanitize.js';

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  replacement: '',
  repairHistory: true,
  maxRepairRetries: 2,
  log: true,
});

function toBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function toRetries(value, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(10, Math.trunc(value)));
}

/** 合并默认值并校正非法字段；replacement 里的 NUL 会被去掉。 */
export function resolveConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  let replacement = DEFAULT_CONFIG.replacement;
  if (typeof input.replacement === 'string') {
    replacement = input.replacement.includes(NUL) ? input.replacement.split(NUL).join('') : input.replacement;
  }
  return {
    enabled: toBoolean(input.enabled, DEFAULT_CONFIG.enabled),
    replacement,
    repairHistory: toBoolean(input.repairHistory, DEFAULT_CONFIG.repairHistory),
    maxRepairRetries: toRetries(input.maxRepairRetries, DEFAULT_CONFIG.maxRepairRetries),
    log: toBoolean(input.log, DEFAULT_CONFIG.log),
  };
}
