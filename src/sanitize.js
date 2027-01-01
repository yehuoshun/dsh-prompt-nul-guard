/**
 * U+0000（NUL）清洗工具。
 *
 * 只对字符串、数组和普通对象的值做处理；对象键与原型保持不变，
 * 没有 NUL 时原样返回输入对象，方便调用方用引用比较判断是否发生变化。
 */

export const NUL = '\u0000';

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 把字符串中的 NUL 替换为 replacement（默认删除）。 */
export function replaceNul(value, replacement = '') {
  if (typeof value !== 'string' || !value.includes(NUL)) return value;
  return value.split(NUL).join(replacement);
}

/** 判断值（递归检查字符串）是否含有 NUL。 */
export function hasNul(value) {
  if (typeof value === 'string') return value.includes(NUL);
  if (Array.isArray(value)) return value.some(hasNul);
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (hasNul(value[key])) return true;
    }
  }
  return false;
}

/** 递归清洗值中的 NUL；无变化时返回原引用。 */
export function sanitizeDeep(value, replacement = '') {
  if (typeof value === 'string') return replaceNul(value, replacement);
  if (Array.isArray(value)) {
    let changed = false;
    const next = new Array(value.length);
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      const cleaned = sanitizeDeep(item, replacement);
      next[i] = cleaned;
      if (cleaned !== item) changed = true;
    }
    return changed ? next : value;
  }
  if (isPlainObject(value)) {
    let changed = false;
    const next = {};
    for (const key of Object.keys(value)) {
      const item = value[key];
      const cleaned = sanitizeDeep(item, replacement);
      next[key] = cleaned;
      if (cleaned !== item) changed = true;
    }
    return changed ? next : value;
  }
  return value;
}

/** 消息的内容块数组清洗；仅当内容变化时复制消息。 */
export function sanitizeMessage(message, replacement = '') {
  if (!isPlainObject(message) || !Array.isArray(message.content)) return message;
  const content = sanitizeDeep(message.content, replacement);
  if (content === message.content) return message;
  return { ...message, content };
}

/** 批量清洗消息数组；无变化时返回原数组。 */
export function sanitizeMessages(messages, replacement = '') {
  if (!Array.isArray(messages)) return messages;
  let changed = false;
  const next = messages.map((message) => {
    const cleaned = sanitizeMessage(message, replacement);
    if (cleaned !== message) changed = true;
    return cleaned;
  });
  return changed ? next : messages;
}

/**
 * 清洗流式块。只处理可能携带模型文本/工具参数的字段，
 * 其余块原样返回（保持引用不变）。
 */
export function sanitizeStreamChunk(chunk, replacement = '') {
  if (!isPlainObject(chunk)) return chunk;
  switch (chunk.type) {
    case 'text-delta':
    case 'reasoning-delta': {
      const text = replaceNul(chunk.text, replacement);
      return text === chunk.text ? chunk : { ...chunk, text };
    }
    case 'tool-call-delta': {
      const argumentsDelta = replaceNul(chunk.argumentsDelta, replacement);
      const name = replaceNul(chunk.name, replacement);
      if (argumentsDelta === chunk.argumentsDelta && name === chunk.name) return chunk;
      const next = { ...chunk, argumentsDelta };
      // name 是可选字段；不能把 name: undefined 写进自有键，宿主会把这种 chunk 判为非 JSON 无损值并抛错。
      if (name === undefined) delete next.name;
      else next.name = name;
      return next;
    }
    case 'block-end': {
      const block = sanitizeDeep(chunk.block, replacement);
      return block === chunk.block ? chunk : { ...chunk, block };
    }
    default:
      return chunk;
  }
}

/** 清洗 system-prompt/assemble 的展示结果（段落、上下文、变量）。 */
export function sanitizePromptPresentation(presentation, replacement = '') {
  if (!isPlainObject(presentation)) return presentation;
  let changed = false;

  const cleanParts = (parts) => {
    if (!Array.isArray(parts)) return parts;
    let partsChanged = false;
    const next = parts.map((part) => {
      if (!isPlainObject(part) || typeof part.text !== 'string') return part;
      const text = replaceNul(part.text, replacement);
      if (text === part.text) return part;
      partsChanged = true;
      return { ...part, text };
    });
    return partsChanged ? next : parts;
  };

  const sections = cleanParts(presentation.sections);
  if (sections !== presentation.sections) changed = true;
  const contexts = cleanParts(presentation.contexts);
  if (contexts !== presentation.contexts) changed = true;

  let variables = presentation.variables;
  if (isPlainObject(variables)) {
    let variablesChanged = false;
    const next = {};
    for (const key of Object.keys(variables)) {
      const value = variables[key];
      if (typeof value === 'string') {
        const cleaned = replaceNul(value, replacement);
        next[key] = cleaned;
        if (cleaned !== value) variablesChanged = true;
      } else {
        next[key] = value;
      }
    }
    if (variablesChanged) {
      variables = next;
      changed = true;
    }
  }

  if (!changed) return presentation;
  return { ...presentation, sections, contexts, variables };
}
