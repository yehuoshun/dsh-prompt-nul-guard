import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, requestFailure } from '../src/integration.js';
import { makeFakeCtx, silentLogger } from './helpers.mjs';

function setup(config = {}) {
  const ctx = makeFakeCtx();
  apply(ctx, config, { logger: silentLogger });
  return ctx;
}

test('apply registers hooks and skips everything when disabled', () => {
  const ctx = setup();
  for (const name of ['tools/post-execute', 'agent/pre-step', 'system-prompt/assemble', 'llm/stream', 'agent/request-finish', 'agent/request-error']) {
    assert.equal(typeof ctx.handlers.get(name), 'function', name);
  }
  const disabled = setup({ enabled: false });
  assert.equal(disabled.handlers.size, 0);
  const noRetry = setup({ maxRepairRetries: 0 });
  assert.equal(noRetry.handlers.has('agent/request-finish'), false);
  assert.equal(noRetry.handlers.has('agent/request-error'), false);
  assert.equal(noRetry.handlers.has('tools/post-execute'), true);
});

test('requestFailure reads the current reason.failure and supports legacy payloads', () => {
  const failure = { message: 'Prompt text cannot contain a NUL (U+0000) character', code: 'INVALID_REQUEST' };
  assert.equal(requestFailure({ reason: { kind: 'error', failure } }), failure);
  assert.equal(requestFailure({ reason: { kind: 'aborted', failure } }), failure);
  assert.equal(requestFailure({ reason: { kind: 'stop' } }), undefined);
  assert.equal(requestFailure({ reason: { kind: 'tool-calls' } }), undefined);
  assert.equal(requestFailure({ reason: { kind: 'max-tokens' } }), undefined);
  assert.equal(requestFailure({ failure }), failure);
  assert.equal(requestFailure(undefined), undefined);
});
