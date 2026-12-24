export const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

export function makeFakeCtx() {
  const handlers = new Map();
  return {
    handlers,
    on(name, handler) {
      handlers.set(name, handler);
    },
  };
}

/**
 * 最小化的会话 fake：只实现 repairSession 用到的 surface / snapshotEvents /
 * eventAt / append，并按宿主规则检查 asset 替换的基本约束。
 */
export class FakeSession {
  constructor(entries = []) {
    this.log = [];
    this._nodes = [];
    for (const entry of entries) {
      const event = this._push(entry.type, entry.data);
      this._nodes.push(event.seq);
    }
  }

  get surface() {
    return { nodes: [...this._nodes] };
  }

  snapshotEvents() {
    return this.log;
  }

  eventAt(seq) {
    return this.log[seq];
  }

  append(type, data, opts) {
    if (opts?.surfaceOp?.op === 'replace') {
      const { startSeq, endSeq } = opts.surfaceOp;
      const index = this._nodes.indexOf(startSeq);
      if (index === -1 || startSeq !== endSeq) throw new Error('surface replacement range is not current');
      const sources = opts.sourceEventSeqs ?? [];
      if (type === 'assistant/message' && sources.length > 0) {
        throw new Error('assistant/message cannot carry sourceEventSeqs');
      }
      if (type === 'tool/result') {
        const original = this.log[startSeq];
        if (original?.type !== 'tool/result') throw new Error('tool/result may replace only tool/result');
        const before = { ...original.data, message: { ...original.data.message, content: null } };
        const after = { ...data, message: { ...data.message, content: null } };
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          throw new Error('tool/result surface replacement may change only message.content');
        }
      }
      const event = this._push(type, data);
      this._nodes.splice(index, 1, event.seq);
      return event.seq;
    }
    const event = this._push(type, data);
    this._nodes.push(event.seq);
    return event.seq;
  }

  _push(type, data) {
    const event = { seq: this.log.length, type, data };
    this.log.push(event);
    return event;
  }
}

export function userMessage(text) {
  return { role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } };
}

export function toolResultMessage(text) {
  return {
    role: 'tool',
    toolCallId: 'call-1',
    messageId: 'msg-1',
    isError: false,
    content: [{ type: 'text', text }],
  };
}
