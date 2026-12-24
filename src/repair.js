import { hasNul, isPlainObject, sanitizeDeep } from './sanitize.js';

const MESSAGE_FIELD = {
  'tool/result': (data) => data?.message,
  'system/message': (data) => data?.message,
  'developer/message': (data) => data?.message,
  'user/message': (data) => data,
};

/**
 * 判断 provider 的失败是否在抱怨提示词里的 NUL 字符。
 * 只检查 message/code 字段，不依赖具体错误码。
 */
export function isNulFailure(failure) {
  if (typeof failure === 'string') return mentionsNul(failure);
  if (!isPlainObject(failure)) return false;
  return mentionsNul(failure.message) || mentionsNul(failure.code);
}

function mentionsNul(value) {
  if (typeof value !== 'string') return false;
  if (value.includes('\u0000')) return true;
  return /U\+0000/i.test(value) || /(?<![A-Za-z0-9])NUL(?![A-Za-z0-9])/i.test(value);
}

function collectEvents(session, nodes) {
  const events = new Map();
  let source = null;
  try {
    if (typeof session.snapshotEvents === 'function') {
      const snapshot = session.snapshotEvents();
      if (Array.isArray(snapshot)) source = snapshot;
    }
  } catch {
    // 旧实现或不完整的 fake session：退回 eventAt。
  }
  if (!source && Array.isArray(session.events)) source = session.events;
  if (source) {
    for (const event of source) {
      if (event && Number.isSafeInteger(event.seq)) events.set(event.seq, event);
    }
  }
  if (typeof session.eventAt === 'function') {
    for (const seq of nodes) {
      if (events.has(seq)) continue;
      try {
        const event = session.eventAt(seq);
        if (event) events.set(seq, event);
      } catch {
        // 读取单条失败按缺失处理，由修复报告记录。
      }
    }
  }
  return events;
}

/**
 * 把当前 surface 上含 NUL 的可替换节点处理掉。
 *
 * 可替换：tool/result（只能改 message.content）、user/message、
 * system/message、developer/message。assistant/message 不能带
 * sourceEventSeqs，无法单独替换，记为 unrepaired。
 */
export function repairSession(session, replacement = '') {
  const report = { repaired: [], unrepaired: [], errors: [] };
  if (!session || typeof session.append !== 'function') {
    report.errors.push({ seq: null, type: null, message: 'session.append unavailable' });
    return report;
  }
  const nodes = session.surface?.nodes;
  if (!Array.isArray(nodes)) {
    report.errors.push({ seq: null, type: null, message: 'session.surface.nodes unavailable' });
    return report;
  }
  const events = collectEvents(session, nodes);

  for (const seq of [...nodes]) {
    const event = events.get(seq);
    if (!event) {
      report.errors.push({ seq, type: null, message: 'surface event not found' });
      continue;
    }
    const type = event.type;
    if (!Object.prototype.hasOwnProperty.call(MESSAGE_FIELD, type)) {
      if (type === 'assistant/message') {
        const content = event.data?.message?.content;
        if (Array.isArray(content) && hasNul(content)) {
          report.unrepaired.push({
            seq,
            type,
            reason: 'assistant/message cannot carry sourceEventSeqs and cannot be replaced individually',
          });
        }
      }
      continue;
    }
    const raw = MESSAGE_FIELD[type](event.data);
    if (!isPlainObject(raw) || !Array.isArray(raw.content)) continue;
    const content = sanitizeDeep(raw.content, replacement);
    if (content === raw.content) continue;

    let nextData;
    if (type === 'user/message') {
      nextData = { ...event.data, content };
    } else {
      nextData = { ...event.data, message: { ...raw, content } };
    }
    try {
      session.append(type, nextData, {
        surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
        sourceEventSeqs: [seq],
      });
      report.repaired.push({ seq, type });
    } catch (error) {
      report.errors.push({ seq, type, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return report;
}
