/**
 * dsh-prompt-nul-guard — 在模型可见的提示词进入请求前清除 U+0000（NUL）字符，
 * 并在 provider 因 NUL 拒绝请求时修复可替换的会话节点后原地重试。
 */
import { apply as applyPlugin } from './src/integration.js';

export const name = 'dsh-prompt-nul-guard';
export const version = '0.1.0';

export { registerHooks, sanitizePostDecision } from './src/integration.js';
export { repairSession, isNulFailure } from './src/repair.js';

/** @param {any} ctx @param {any} [rawConfig] @param {any} [dependencies] */
export function apply(ctx, rawConfig = {}, dependencies = {}) {
  return applyPlugin(ctx, rawConfig, dependencies);
}
