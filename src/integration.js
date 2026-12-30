import { resolveConfig } from './config.js';
import {
  isPlainObject,
  sanitizeDeep,
  sanitizeMessages,
  sanitizePromptPresentation,
  sanitizeStreamChunk,
} from './sanitize.js';
import { isNulFailure, repairSession } from './repair.js';

const PREFIX = '[dsh-prompt-nul-guard]';

function makeLogger(ctx, override) {
  const write = (level, ...args) => {
    if (override) {
      if (typeof override[level] === 'function') {
        override[level](...args);
        return;
      }
      if (typeof override.log === 'function') {
        override.log(...args);
        return;
      }
    }
    const base = ctx?.logger;
    try {
      if (base && typeof base[level] === 'function') {
        base[level](PREFIX, ...args);
        return;
      }
      if (typeof base === 'function') {
        const scoped = base('dsh-prompt-nul-guard');
        if (scoped && typeof scoped[level] === 'function') {
          scoped[level](...args);
          return;
        }
      }
    } catch {
      // 日志服务异常不能影响提示词清洗。
    }
    const writeConsole = level === 'warn' ? console.warn : level === 'error' ? console.error : console.info;
    writeConsole(PREFIX, ...args);
  };
  return {
    info: (...args) => write('info', ...args),
    warn: (...args) => write('warn', ...args),
    error: (...args) => write('error', ...args),
    debug: (...args) => write('debug', ...args),
  };
}

/**
 * 清洗 tools/post-execute 的决策。
 * - accept 带 content/value：清洗决策自带内容；
 * - accept 无 content/value：默认内容来自 result，改成显式 content/value；
 * - block：清洗反馈与额外上下文。
 * 清洗后若需要从 result 派生新 content/value，用显式值覆盖，避免宿主
 * 继续把原始（带 NUL 的）结果写进工具结果。
 */
export function sanitizePostDecision(decision, result, replacement = '') {
  if (!isPlainObject(decision)) return decision;
  let next = decision;
  let changed = false;

  const cleanContexts = () => {
    if (!Array.isArray(decision.additionalContexts)) return;
    const contexts = sanitizeMessages(decision.additionalContexts, replacement);
    if (contexts !== decision.additionalContexts) {
      next = { ...next, additionalContexts: contexts };
      changed = true;
    }
  };

  if (decision.kind === 'block') {
    if (Array.isArray(decision.feedback)) {
      const feedback = sanitizeDeep(decision.feedback, replacement);
      if (feedback !== decision.feedback) {
        next = { ...next, feedback };
        changed = true;
      }
    }
    cleanContexts();
    return changed ? next : decision;
  }

  if (decision.kind !== 'accept') return decision;
  cleanContexts();

  if (decision.content !== undefined) {
    const content = sanitizeDeep(decision.content, replacement);
    if (content !== decision.content) {
      next = { ...next, content };
      changed = true;
    }
    return changed ? next : decision;
  }

  if (decision.value !== undefined) {
    const value = sanitizeDeep(decision.value, replacement);
    if (value !== decision.value) {
      next = { ...next, value };
      changed = true;
    }
    return changed ? next : decision;
  }

  if (result && Array.isArray(result.content)) {
    const content = sanitizeDeep(result.content, replacement);
    if (content !== result.content) {
      next = { ...next, content };
      changed = true;
    }
  }
  if (!changed && result && result.value !== undefined) {
    const value = sanitizeDeep(result.value, replacement);
    if (value !== result.value) {
      next = { ...next, value };
      changed = true;
    }
  }
  return changed ? next : decision;
}

/**
 * Extract the failure from either the current `agent/request-finish` payload
 * or the legacy `agent/request-error` payload.
 *
 * Current DSH delivers failed attempts as `reason: { kind: 'error' | 'aborted',
 * failure }`. A successful finish (`stop`, `tool-calls`, `max-tokens`) has no
 * failure and must never trigger a retry. Older DSH versions used a top-level
 * `failure` field instead.
 */
export function requestFailure(payload) {
  if (!payload || typeof payload !== 'object') return undefined;
  if (isPlainObject(payload.reason)) {
    const { kind, failure } = payload.reason;
    return kind === 'error' || kind === 'aborted' ? failure : undefined;
  }
  return payload.failure;
}

/** 把异步可迭代的流逐块清洗后吐给宿主。 */
function sanitizeStream(stream, replacement) {
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') return stream;
  return (async function* sanitizeChunks() {
    for await (const chunk of stream) {
      yield sanitizeStreamChunk(chunk, replacement);
    }
  })();
}

/** 注册所有宿主 hook。导出供测试用假 ctx 验证。 */
export function registerHooks(ctx, config, logger) {
  if (!ctx || typeof ctx.on !== 'function') throw new Error('dsh-prompt-nul-guard: ctx.on is unavailable');

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    return sanitizePostDecision(decision, result, config.replacement);
  });

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision;
    const messages = sanitizeMessages(decision.messages, config.replacement);
    if (messages === decision.messages) return decision;
    return { ...decision, messages };
  });

  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const result = await next();
    return sanitizePromptPresentation(result, config.replacement);
  });

  ctx.on('llm/stream', (options, next) => {
    const stream = next();
    if (stream && typeof stream.then === 'function') {
      return (async function* sanitizeResolvedStream() {
        const resolved = await stream;
        for await (const chunk of resolved) {
          yield sanitizeStreamChunk(chunk, config.replacement);
        }
      })();
    }
    return sanitizeStream(stream, config.replacement);
  });

  if (config.repairHistory && config.maxRepairRetries > 0) {
    const retryStates = new WeakMap();
    const repairOnNulFailure = async (payload, next) => {
      if (!isNulFailure(requestFailure(payload))) return next();
      const session = payload.agent?.session;
      if (!session) return next();
      const key = payload.agent && typeof payload.agent === 'object' ? payload.agent : session;
      if (typeof key !== 'object') return next();
      let state = retryStates.get(key);
      if (!state || state.turn !== payload.turn) {
        state = { turn: payload.turn, attempts: 0 };
        retryStates.set(key, state);
      }
      if (state.attempts >= config.maxRepairRetries) {
        if (config.log) logger.warn(`NUL failure persisted after ${state.attempts} retry attempt(s); leaving it to the host`);
        return next();
      }

      let report;
      try {
        report = repairSession(session, config.replacement);
      } catch (error) {
        if (config.log) logger.warn(`session repair failed: ${error instanceof Error ? error.message : String(error)}`);
        return next();
      }

      if (report.repaired.length > 0 && report.unrepaired.length === 0 && report.errors.length === 0) {
        state.attempts += 1;
        if (config.log) {
          logger.info(
            `stripped NUL from ${report.repaired.length} session surface node(s); retrying turn ${payload.turn} step ${payload.step}`
          );
        }
        return { kind: 'retry' };
      }

      if (config.log) {
        if (report.unrepaired.length > 0) {
          const nodes = report.unrepaired.map((item) => `${item.type}@${item.seq}`).join(', ');
          logger.warn(
            `cannot retry: assistant message(s) still contain NUL (${nodes}); start a new session or compact after removing the source of the character`
          );
        }
        if (report.errors.length > 0) {
          const first = report.errors[0];
          logger.warn(`cannot retry: session repair error at ${first.type ?? 'unknown'}@${first.seq ?? 'unknown'}: ${first.message}`);
        }
        if (report.repaired.length === 0 && report.unrepaired.length === 0 && report.errors.length === 0) {
          logger.warn('provider reported a NUL failure but no NUL was found on the current surface');
        }
      }
      return next();
    };
    // Current DSH: agent/request-finish runs for every finished attempt.
    ctx.on('agent/request-finish', repairOnNulFailure);
    // Legacy DSH (< 0.3.0-rc.4): kept so older hosts still recover.
    ctx.on('agent/request-error', repairOnNulFailure);
  }
}

/** 插件入口：读取配置、注册 hook。 */
export function apply(ctx, rawConfig = {}, dependencies = {}) {
  const config = resolveConfig(rawConfig);
  const logger = makeLogger(ctx, dependencies.logger);
  if (!config.enabled) {
    if (config.log) logger.info('disabled; no hooks registered');
    return;
  }
  registerHooks(ctx, config, logger);
  if (config.log) {
    const repair = config.repairHistory && config.maxRepairRetries > 0 ? 'history repair enabled' : 'history repair disabled';
    logger.info(`armed: strips U+0000 from model-visible prompts; ${repair}`);
  }
}
