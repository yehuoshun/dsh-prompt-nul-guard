import test from 'node:test';
import assert from 'node:assert/strict';
import { isNulFailure, repairSession } from '../src/repair.js';
import { FakeSession, toolResultMessage, userMessage } from './helpers.mjs';

const NUL = '\u0000';

test('isNulFailure recognizes provider wording but not unrelated failures', () => {
  assert.equal(isNulFailure({ message: 'Prompt text cannot contain a NUL (U+0000) character' }), true);
  assert.equal(isNulFailure({ message: 'a nul byte was rejected', code: 'invalid_request' }), true);
  assert.equal(isNulFailure({ code: 'NUL_IN_PROMPT' }), true);
  assert.equal(isNulFailure({ message: `contains ${NUL}` }), true);
  assert.equal(isNulFailure({ message: 'context length exceeded (max 128000)' }), false);
  assert.equal(isNulFailure({ message: 'null value is not allowed' }), false);
  assert.equal(isNulFailure(undefined), false);
  assert.equal(isNulFailure('Prompt text cannot contain a NUL (U+0000) character'), true);
});

test('repairSession replaces tool/result through a surface rewrite changing only message.content', () => {
  const original = toolResultMessage(`out${NUL}put`);
  const session = new FakeSession([{ type: 'tool/result', data: { callId: 'c1', message: original } }]);
  const report = repairSession(session);
  assert.equal(report.repaired.length, 1);
  assert.equal(report.unrepaired.length, 0);
  assert.equal(report.errors.length, 0);
  assert.equal(report.repaired[0].type, 'tool/result');
  assert.equal(report.repaired[0].seq, 0);

  const replacement = session.log[1];
  assert.equal(replacement.type, 'tool/result');
  assert.equal(replacement.data.callId, 'c1');
  assert.equal(replacement.data.message.toolCallId, 'call-1');
  assert.equal(replacement.data.message.isError, false);
  assert.deepEqual(replacement.data.message.content, [{ type: 'text', text: 'output' }]);
  assert.equal(original.content[0].text, `out${NUL}put`);
  assert.deepEqual(session.surface.nodes, [1]);
});

test('repairSession sanitizes user, system and developer message nodes', () => {
  const session = new FakeSession([
    { type: 'user/message', data: userMessage(`u${NUL}`) },
    {
      type: 'system/message',
      data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: `s${NUL}` }] } },
    },
    {
      type: 'developer/message',
      data: { turn: 1, step: 1, message: { role: 'developer', content: [{ type: 'text', text: `d${NUL}` }] } },
    },
  ]);
  const report = repairSession(session, '');
  assert.equal(report.repaired.length, 3);
  assert.equal(report.unrepaired.length, 0);
  assert.equal(report.errors.length, 0);
  assert.equal(session.log.length, 6);
  assert.equal(session.log[3].data.content[0].text, 'u');
  assert.equal(session.log[4].data.message.content[0].text, 's');
  assert.equal(session.log[5].data.message.content[0].text, 'd');
  assert.deepEqual(session.surface.nodes, [3, 4, 5]);
});

test('repairSession reports assistant messages as unrepaired and does not touch clean nodes', () => {
  const session = new FakeSession([
    { type: 'user/message', data: userMessage('clean') },
    {
      type: 'assistant/message',
      data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: `bad${NUL}` }] } },
    },
  ]);
  const report = repairSession(session);
  assert.equal(report.repaired.length, 0);
  assert.equal(report.unrepaired.length, 1);
  assert.equal(report.unrepaired[0].seq, 1);
  assert.equal(report.unrepaired[0].type, 'assistant/message');
  assert.equal(session.log.length, 2);
  assert.deepEqual(session.surface.nodes, [0, 1]);
});

test('repairSession repairs repairable nodes alongside an assistant node', () => {
  const session = new FakeSession([
    { type: 'user/message', data: userMessage(`u${NUL}`) },
    { type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: `a${NUL}` }] } } },
    { type: 'tool/result', data: { message: toolResultMessage(`t${NUL}`) } },
  ]);
  const report = repairSession(session, '-');
  assert.equal(report.repaired.length, 2);
  assert.equal(report.unrepaired.length, 1);
  assert.equal(report.errors.length, 0);
  assert.equal(session.log.length, 5);
  assert.equal(session.log[3].data.content[0].text, 'u-');
  assert.equal(session.log[4].data.message.content[0].text, 't-');
});

test('repairSession handles missing session and missing event defensively', () => {
  const noSession = repairSession(null);
  assert.equal(noSession.errors.length, 1);
  assert.equal(noSession.repaired.length, 0);

  const session = new FakeSession([{ type: 'user/message', data: userMessage(`x${NUL}`) }]);
  session.eventAt = () => undefined;
  session.snapshotEvents = () => [];
  const report = repairSession(session);
  assert.equal(report.errors.length, 1);
  assert.equal(report.repaired.length, 0);
});
