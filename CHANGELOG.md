# Changelog

## 0.1.0 — 2026-12-24

- 首个版本：清除模型可见提示词中的 U+0000（NUL）字符。
- 覆盖工具结果、步骤消息、系统提示词组装、流式块。
- `agent/request-error` 识别 NUL 错误，使用 surface replace 修复可替换节点并按 turn 限额重试。
- 提供中英文插件列表元数据、详情配图与 `node:test` 测试。
