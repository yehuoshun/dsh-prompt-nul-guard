import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasNul,
  replaceNul,
  sanitizeDeep,
  sanitizeMessage,
  sanitizeMessages,
  sanitizePromptPresentation,
  sanitizeStreamChunk,
} from '../src/sanitize.js';
import { resolveConfig } from '../src/config.js';

const NUL = '\u0000';

test('replaceNul strips or replaces NUL and preserves clean strings by reference', () => {
  const dirty = `before${NUL}after`;
  assert.equal(replaceNul(dirty), 'beforeafter');
  assert.equal(replaceNul(dirty, ' '), 'before after');
  const clean = 'clean text';
  assert.equal(replaceNul(clean), clean);
  assert.equal(hasNul(clean), false);
  assert.equal(hasNul({ a: ['x', dirty] }), true);
});

test('sanitizeDeep returns original reference when nothing changes', () => {
  const clean = { a: ['x', { text: 'clean' }], n: 1 };
  assert.equal(sanitizeDeep(clean), clean);
  const dirty = { a: ['x', { text: `a${NUL}b` }], keep: 1 };
  const cleaned = sanitizeDeep(dirty, '?');
  assert.deepEqual(cleaned, { a: ['x', { text: 'a?b' }], keep: 1 });
  assert.notEqual(cleaned, dirty);
  assert.equal(dirty.a[1].text, `a${NUL}b`);
});

test('sanitizeMessage only copies content when content changed', () => {
  const clean = { role: 'user', content: [{ type: 'text', text: 'ok' }], meta: 1 };
  assert.equal(sanitizeMessage(clean), clean);
  const dirty = { role: 'tool', toolCallId: 'c', content: [{ type: 'text', text: `x${NUL}y` }], meta: 2 };
  const cleaned = sanitizeMessage(dirty);
  assert.deepEqual(cleaned.content, [{ type: 'text', text: 'xy' }]);
  assert.equal(cleaned.meta, 2);
  assert.equal(cleaned.toolCallId, 'c');
  assert.equal(dirty.content[0].text, `x${NUL}y`);
});

test('sanitizeMessages keeps array identity when clean and cleans nested messages', () => {
  const list = [userMessageClean('a'), userMessageClean('b')];
  assert.equal(sanitizeMessages(list), list);
  const dirtyList = [userMessageClean('a'), userMessageClean(`b${NUL}c`)];
  const cleaned = sanitizeMessages(dirtyList, ' ');
  assert.equal(cleaned[0], dirtyList[0]);
  assert.equal(cleaned[1].content[0].text, 'b c');
});

test('sanitizeStreamChunk cleans deltas and block-end blocks', () => {
  const text = { type: 'text-delta', index: 0, text: `a${NUL}b` };
  const cleaned = sanitizeStreamChunk(text);
  assert.deepEqual(cleaned, { type: 'text-delta', index: 0, text: 'ab' });

  const reasoning = { type: 'reasoning-delta', index: 1, text: `r${NUL}` };
  assert.equal(sanitizeStreamChunk(reasoning, ' ').text, 'r ');

  const tool = { type: 'tool-call-delta', index: 2, id: 'c', name: `to${NUL}ol`, argumentsDelta: `{"a":"${NUL}"}` };
  const cleanedTool = sanitizeStreamChunk(tool);
  assert.equal(cleanedTool.name, 'tool');
  assert.equal(cleanedTool.argumentsDelta, '{"a":""}');

  // 宿主 DeepSeek 适配器在后续 input_json_delta 上不发 name；清洗后不得凭空造出 name: undefined 自有键，
  // 否则 AssistantStreamAccumulator 的 snapshotJsonValue 会拒绝该 chunk 并让整次请求失败。
  const nameless = { type: 'tool-call-delta', index: 2, id: 'c', argumentsDelta: `{"a":"${NUL}"}` };
  const cleanedNameless = sanitizeStreamChunk(nameless);
  assert.equal(Object.hasOwn(cleanedNameless, 'name'), false);
  assert.deepEqual(cleanedNameless, { type: 'tool-call-delta', index: 2, id: 'c', argumentsDelta: '{"a":""}' });
  assert.equal(nameless.argumentsDelta, `{"a":"${NUL}"}`);
  const undefinedName = { type: 'tool-call-delta', index: 2, id: 'c', name: undefined, argumentsDelta: `x${NUL}` };
  assert.equal(Object.hasOwn(sanitizeStreamChunk(undefinedName), 'name'), false);

  const blockEnd = {
    type: 'block-end',
    index: 2,
    block: { type: 'tool-call', id: 'c', name: 'tool', arguments: `{"a":"${NUL}"}` },
  };
  assert.deepEqual(sanitizeStreamChunk(blockEnd, '').block, {
    type: 'tool-call',
    id: 'c',
    name: 'tool',
    arguments: '{"a":""}',
  });

  const cleanChunk = { type: 'usage', inputTokens: 1, outputTokens: 2 };
  assert.equal(sanitizeStreamChunk(cleanChunk), cleanChunk);
});

test('sanitizePromptPresentation cleans sections, contexts and variables', () => {
  const clean = { sections: [{ name: 's', text: 'ok' }], contexts: [], variables: { a: 'v' } };
  assert.equal(sanitizePromptPresentation(clean), clean);
  const dirty = {
    sections: [{ name: 's', text: `s${NUL}1` }],
    contexts: [{ name: 'c', text: 'ok' }, { name: 'd', text: `d${NUL}` }],
    variables: { a: `v${NUL}x`, b: 3, c: undefined },
  };
  const cleaned = sanitizePromptPresentation(dirty, '-');
  assert.equal(cleaned.sections[0].text, 's-1');
  assert.equal(cleaned.contexts[0].text, 'ok');
  assert.equal(cleaned.contexts[1].text, 'd-');
  assert.deepEqual(cleaned.variables, { a: 'v-x', b: 3, c: undefined });
  assert.equal(cleaned.sections[0].name, 's');
});

test('resolveConfig validates fields and strips NUL from replacement', () => {
  assert.deepEqual(resolveConfig(undefined), {
    enabled: true,
    replacement: '',
    repairHistory: true,
    maxRepairRetries: 2,
    log: true,
  });
  assert.deepEqual(resolveConfig({ enabled: false, replacement: `x${NUL}y`, repairHistory: 'yes', maxRepairRetries: 99, log: 0 }), {
    enabled: false,
    replacement: 'xy',
    repairHistory: true,
    maxRepairRetries: 10,
    log: true,
  });
  assert.equal(resolveConfig({ maxRepairRetries: -1 }).maxRepairRetries, 0);
  assert.equal(resolveConfig({ maxRepairRetries: 2.9 }).maxRepairRetries, 2);
});

function userMessageClean(text) {
  return { role: 'user', content: [{ type: 'text', text }] };
}
