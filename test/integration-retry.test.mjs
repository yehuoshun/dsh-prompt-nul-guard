import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../src/integration.js';
import { makeFakeCtx, silentLogger, FakeSession, toolResultMessage, userMessage } from './helpers.mjs';

const NUL = '\u0000';

function setup(config = {}) {
  const ctx = makeFakeCtx();
  apply(ctx, config, { logger: silentLogger });
  return ctx;
}

test('agent/request-error repairs repairable NUL history and asks the loop to retry', async () => {
  const ctx = setup();
  const handler = ctx.handlers.get('agent/request-error');
  const session = new FakeSession([{ type: 'tool/result', data: { callId: 'c1', message: toolResultMessage(`o${NUL}`) } }]);
  const agent = { session };
  let nextCalled = false;
  const action = await handler(
    {
      agent,
      turn: 1,
      step: 2,
      failure: { message: 'Prompt text cannot contain a NUL (U+0000) character', status: 400 },
    },
    async () => {
      nextCalled = true;
      return undefined;
    }
  );
  assert.deepEqual(action, { kind: 'retry' });
  assert.equal(nextCalled, false);
  assert.deepEqual(session.log[1].data.message.content, [{ type: 'text', text: 'o' }]);
});

test('agent/request-finish repairs repairable NUL history on a failed attempt and asks the loop to retry', async () => {
  const ctx = setup();
  const handler = ctx.handlers.get('agent/request-finish');
  const session = new FakeSession([{ type: 'tool/result', data: { callId: 'c1', message: toolResultMessage(`o${NUL}`) } }]);
  const agent = { session };
  let nextCount = 0;
  const action = await handler(
    {
      agent,
      turn: 1,
      step: 2,
      attemptId: 'attempt-1',
      config: { provider: 'sandbox', model: 'test' },
      reason: {
        kind: 'error',
        failure: {
          message: '400: {"message":"Prompt text cannot contain a NUL (U+0000) character."}',
          code: 'INVALID_REQUEST',
          status: 400,
        },
      },
      signal: new AbortController().signal,
    },
    async () => {
      nextCount += 1;
      return undefined;
    }
  );
  assert.deepEqual(action, { kind: 'retry' });
  assert.equal(nextCount, 0);
  assert.deepEqual(session.log[1].data.message.content, [{ type: 'text', text: 'o' }]);
});

test('agent/request-finish delegates successful finishes even when history contains NUL', async () => {
  const ctx = setup();
  const handler = ctx.handlers.get('agent/request-finish');
  const session = new FakeSession([{ type: 'tool/result', data: { callId: 'c1', message: toolResultMessage(`o${NUL}`) } }]);
  const agent = { session };
  let nextCount = 0;
  const action = await handler(
    {
      agent,
      turn: 1,
      step: 2,
      reason: { kind: 'stop' },
      signal: new AbortController().signal,
    },
    async () => {
      nextCount += 1;
      return undefined;
    }
  );
  assert.equal(action, undefined);
  assert.equal(nextCount, 1);
  assert.equal(session.log.length, 1);
});

test('agent/request-finish leaves non-NUL failures to the host', async () => {
  const ctx = setup();
  const handler = ctx.handlers.get('agent/request-finish');
  const session = new FakeSession([{ type: 'tool/result', data: { callId: 'c1', message: toolResultMessage(`o${NUL}`) } }]);
  const agent = { session };
  let nextCount = 0;
  const action = await handler(
    {
      agent,
      turn: 1,
      step: 2,
      reason: { kind: 'error', failure: { message: 'context length exceeded', code: 'CONTEXT_WINDOW_EXCEEDED' } },
      signal: new AbortController().signal,
    },
    async () => {
      nextCount += 1;
      return undefined;
    }
  );
  assert.equal(action, undefined);
  assert.equal(nextCount, 1);
  assert.equal(session.log.length, 1);
});

test('agent/request-error leaves non-NUL failures and assistant-only NUL history to the host', async () => {
  const ctx = setup();
  const handler = ctx.handlers.get('agent/request-error');

  const session = new FakeSession([
    { type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: `a${NUL}` }] } } },
  ]);
  const agent = { session };
  let nextCount = 0;
  const next = async () => {
    nextCount += 1;
    return undefined;
  };
  const assistantOnly = await handler(
    { agent, turn: 1, step: 1, failure: { message: 'Prompt text cannot contain a NUL (U+0000) character' } },
    next
  );
  assert.equal(assistantOnly, undefined);
  assert.equal(nextCount, 1);
  assert.equal(session.log.length, 1);

  const nonNul = await handler(
    { agent, turn: 1, step: 1, failure: { message: 'context length exceeded' } },
    next
  );
  assert.equal(nonNul, undefined);
  assert.equal(nextCount, 2);
});

test('agent/request-error respects maxRepairRetries per turn', async () => {
  const ctx = setup({ maxRepairRetries: 1 });
  const handler = ctx.handlers.get('agent/request-error');
  const session = new FakeSession([{ type: 'tool/result', data: { callId: 'c1', message: toolResultMessage(`o${NUL}`) } }]);
  const agent = { session };
  let nextCount = 0;
  const next = async () => {
    nextCount += 1;
    return undefined;
  };
  const failure = { message: 'Prompt text cannot contain a NUL (U+0000) character' };

  assert.deepEqual(await handler({ agent, turn: 7, step: 1, failure }, next), { kind: 'retry' });
  assert.equal(nextCount, 0);

  session.append('tool/result', { callId: 'c2', message: toolResultMessage(`o2${NUL}`) });
  assert.equal(await handler({ agent, turn: 7, step: 1, failure }, next), undefined);
  assert.equal(nextCount, 1);

  session.append('tool/result', { callId: 'c3', message: toolResultMessage(`o3${NUL}`) });
  assert.deepEqual(await handler({ agent, turn: 8, step: 1, failure }, next), { kind: 'retry' });
  assert.equal(nextCount, 1);
});

test('agent/request-error does not retry when a provider reports NUL but none is on the surface', async () => {
  const ctx = setup();
  const handler = ctx.handlers.get('agent/request-error');
  const session = new FakeSession([{ type: 'user/message', data: userMessage('clean') }]);
  let nextCount = 0;
  const result = await handler(
    { agent: { session }, turn: 1, step: 1, failure: { message: 'contains NUL (U+0000)' } },
    async () => {
      nextCount += 1;
      return undefined;
    }
  );
  assert.equal(result, undefined);
  assert.equal(nextCount, 1);
  assert.equal(session.log.length, 1);
});
