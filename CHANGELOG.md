# Changelog

## 0.1.2 — 2027-01-01

- 修复流式 `tool-call-delta` 清洗在原始 chunk 不带 `name` 时写出自有键 `name: undefined` 的问题：宿主 `AssistantStreamAccumulator` 会判定该 chunk 非无损 JSON 并抛错，导致含 NUL 的工具调用参数让整次请求失败。

## 0.1.1 — 2026-12-29

- 兼容 DSH 0.4.0-rc.1：恢复逻辑改用 `agent/request-finish`，从 `reason.failure` 读取失败信息，仅在失败结束（`error` / `aborted`）时处理。
- 保留旧版 `agent/request-error` 监听与 `payload.failure` 读取，旧宿主仍可恢复。
- 补充新事件 payload、成功结束不重试、非 NUL 失败不重试的测试。

## 0.1.0 — 2026-12-24

- 首个版本：清除模型可见提示词中的 U+0000（NUL）字符。
- 覆盖工具结果、步骤消息、系统提示词组装、流式块。
- `agent/request-error` 识别 NUL 错误，使用 surface replace 修复可替换节点并按 turn 限额重试。
- 提供中英文插件列表元数据、详情配图与 `node:test` 测试。
