import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, sanitizePostDecision, requestFailure } from '../src/integration.js';
import { makeFakeCtx, silentLogger, FakeSession, toolResultMessage, userMessage } from './helpers.mjs';

const NUL = '\u0000';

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

test('tools/post-execute sanitizes default accept result content', async () => {
  const ctx = setup();
  const handler = ctx.handlers.get('tools/post-execute');
  const result = {
    isError: false,
    value: { stdout: `hello${NUL}` },
    content: [{ type: 'text', text: `hello${NUL}` }],
  };
  const decision = await handler({ name: 'bash', callId: 'c1' }, result, async () => ({ kind: 'accept' }));
  assert.equal(decision.kind, 'accept');
  assert.deepEqual(decision.content, [{ type: 'text', text: 'hello' }]);
  assert.equal(result.content[0].text, `hello${NUL}`);
  assert.equal(decision.additionalContexts, undefined);
});

test('tools/post-execute keeps explicit content/value decisions and cleans their payloads', async () => {
  const ctx = setup({ replacement: '-' });
  const handler = ctx.handlers.get('tools/post-execute');

  const explicitContent = await handler({}, { content: [], value: 1 }, async () => ({
    kind: 'accept',
    content: [{ type: 'text', text: `a${NUL}b` }],
    additionalContexts: [{ role: 'user', content: [{ type: 'text', text: `q${NUL}` }] }],
  }));
  assert.deepEqual(explicitContent.content, [{ type: 'text', text: 'a-b' }]);
  assert.equal(explicitContent.additionalContexts[0].content[0].text, 'q-');

  const explicitValue = await handler({}, { content: [{ type: 'text', text: `raw${NUL}` }] }, async () => ({
    kind: 'accept',
    value: { log: `v${NUL}` },
  }));
  assert.deepEqual(explicitValue.value, { log: 'v-' });
  assert.equal(explicitValue.content, undefined);

  const cleanDecision = { kind: 'accept', content: [{ type: 'text', text: 'clean' }] };
  const untouched = await handler({}, { content: [] }, async () => cleanDecision);
  assert.equal(untouched, cleanDecision);

  const cleanResult = { isError: false, value: 'ok', content: [{ type: 'text', text: 'ok' }] };
  const defaultDecision = { kind: 'accept' };
  const same = await handler({}, cleanResult, async () => defaultDecision);
  assert.equal(same, defaultDecision);
});

test('tools/post-execute sanitizes block feedback and cleans a dirty value when content is clean', async () => {
  const ctx = setup();
  const handler = ctx.handlers.get('tools/post-execute');
  const blocked = await handler({}, { content: [] }, async () => ({
    kind: 'block',
    feedback: [{ type: 'text', text: `blocked${NUL}` }],
    additionalContexts: [{ role: 'user', content: [{ type: 'text', text: `note${NUL}` }] }],
  }));
  assert.equal(blocked.kind, 'block');
  assert.deepEqual(blocked.feedback, [{ type: 'text', text: 'blocked' }]);
  assert.equal(blocked.additionalContexts[0].content[0].text, 'note');

  const valueOnly = await handler(
    {},
    { content: [{ type: 'text', text: 'clean' }], value: `v${NUL}` },
    async () => ({ kind: 'accept' })
  );
  assert.equal(valueOnly.value, 'v');
  assert.equal(valueOnly.content, undefined);
});

test('sanitizePostDecision leaves unknown decisions alone', () => {
  const decision = { kind: 'future' };
  assert.equal(sanitizePostDecision(decision, null), decision);
});

test('agent/pre-step sanitizes enter messages and preserves the rest of the decision', async () => {
  const ctx = setup();
  const handler = ctx.handlers.get('agent/pre-step');
  const clean = userMessage('clean');
  const dirty = userMessage(`dirty${NUL}`);
  const original = { kind: 'enter', messages: [clean, dirty], startsRequestSeries: true, extra: 42 };
  const decision = await handler({}, async () => original);
  assert.equal(decision.kind, 'enter');
  assert.equal(decision.startsRequestSeries, true);
  assert.equal(decision.extra, 42);
  assert.equal(decision.messages[0], clean);
  assert.equal(decision.messages[1].content[0].text, 'dirty');
  assert.notEqual(decision, original);
  assert.equal(original.messages[1].content[0].text, `dirty${NUL}`);

  const reject = { kind: 'reject' };
  assert.equal(await handler({}, async () => reject), reject);
});

test('system-prompt/assemble sanitizes sections, contexts and variables', async () => {
  const ctx = setup();
  const handler = ctx.handlers.get('system-prompt/assemble');
  const presentation = {
    sections: [{ name: 'sys', text: `s${NUL}` }],
    contexts: [{ name: 'ctx', text: `c${NUL}`, interpolate: false }],
    variables: { name: `n${NUL}` },
  };
  const cleaned = await handler({}, {}, async () => presentation);
  assert.equal(cleaned.sections[0].text, 's');
  assert.equal(cleaned.contexts[0].text, 'c');
  assert.equal(cleaned.contexts[0].interpolate, false);
  assert.equal(cleaned.variables.name, 'n');
  assert.equal(presentation.sections[0].text, `s${NUL}`);
});

test('llm/stream yields sanitized chunks for both direct iterables and promise-wrapped iterables', async () => {
  const ctx = setup({ replacement: ' ' });
  const handler = ctx.handlers.get('llm/stream');
  const clean = { type: 'usage', inputTokens: 1, outputTokens: 2 };
  async function* source() {
    yield { type: 'text-delta', index: 0, text: `a${NUL}b` };
    yield clean;
    yield { type: 'tool-call-delta', index: 1, id: 'c', name: 'tool', argumentsDelta: `{"x":"${NUL}"}` };
    yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'c', name: 'tool', arguments: `x${NUL}` } };
    yield { type: 'finish', reason: 'stop' };
  }
  const chunks = [];
  for await (const chunk of handler({}, () => source())) chunks.push(chunk);
  assert.equal(chunks[0].text, 'a b');
  assert.equal(chunks[1], clean);
  assert.equal(chunks[2].argumentsDelta, '{"x":" "}');
  assert.equal(chunks[3].block.arguments, 'x ');
  assert.deepEqual(chunks[4], { type: 'finish', reason: 'stop' });

  const promised = [];
  for await (const chunk of handler({}, () => Promise.resolve(source()))) promised.push(chunk);
  assert.deepEqual(promised, chunks);
});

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
    { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: `a${NUL}` }] } } },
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
