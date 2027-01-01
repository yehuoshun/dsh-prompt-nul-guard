import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, sanitizePostDecision } from '../src/integration.js';
import { makeFakeCtx, silentLogger, userMessage } from './helpers.mjs';

const NUL = '\u0000';

function setup(config = {}) {
  const ctx = makeFakeCtx();
  apply(ctx, config, { logger: silentLogger });
  return ctx;
}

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
    yield { type: 'tool-call-delta', index: 1, id: 'c', argumentsDelta: `{"y":"${NUL}"}` };
    yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'c', name: 'tool', arguments: `x${NUL}` } };
    yield { type: 'finish', reason: 'stop' };
  }
  const chunks = [];
  for await (const chunk of handler({}, () => source())) chunks.push(chunk);
  assert.equal(chunks[0].text, 'a b');
  assert.equal(chunks[1], clean);
  assert.equal(chunks[2].argumentsDelta, '{"x":" "}');
  assert.equal(Object.hasOwn(chunks[3], 'name'), false);
  assert.equal(chunks[3].argumentsDelta, '{"y":" "}');
  assert.equal(chunks[4].block.arguments, 'x ');
  assert.deepEqual(chunks[5], { type: 'finish', reason: 'stop' });

  const promised = [];
  for await (const chunk of handler({}, () => Promise.resolve(source()))) promised.push(chunk);
  assert.deepEqual(promised, chunks);
});
