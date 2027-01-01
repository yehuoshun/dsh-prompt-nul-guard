# dsh-prompt-nul-guard

在模型可见的提示词进入请求前清除 U+0000（NUL）字符的 DeepSeek Harness 插件；当 provider 已经因 NUL 拒绝请求时，修复可替换的会话节点并原地重试同一请求。

## 解决什么问题

工具结果、文件读取或粘贴文本里混入 NUL 后，provider 常会返回类似：

```
Prompt text cannot contain a NUL (U+0000) character
```

这一轮失败后，NUL 仍留在会话里，下一轮重新构造的请求还会继续带上它。本插件在 DSH 的请求组装路径上做两件事：

- **预防**：在工具结果、新进入步骤的消息、系统提示词和流式文本中遇到 NUL 就清掉，避免把它写进新的请求。
- **自修**：provider 仍报告 NUL 错误时，把当前 surface 上含 NUL 的 `tool/result`、`user/message`、`system/message`、`developer/message` 节点用 DSH 的 surface replace 改写，然后让 agent-loop 原地重试请求。

安装并启用后自动工作，不需要命令、工具调用、API Key 或外部服务。

## 安装

本包还没有发布到 npm，需从本地检出目录安装：

1. 克隆本仓库到任意目录。
2. 打开 DSH 的 **Plugins / 插件** 页面，选择 **Add plugin / 添加插件**，指向含 `package.json` 的仓库目录。
3. 按宿主提示启用或重启，然后新开一个会话。

也可以让 DSH 会话中的 agent 使用 `plugin_manager` 的 `install_bundle` 安装这个本地目录。不要手动改 profile 的 `package.json` 或 `cordis.patch.yml`。

## 使用与配置

默认配置即可使用。需要调整时，改已有 `prompt-nul-guard` 条目的 `config`，不要重复添加同一 id：

```yaml
- id: prompt-nul-guard
  name: dsh-prompt-nul-guard
  config:
    enabled: true
    replacement: ''
    repairHistory: true
    maxRepairRetries: 2
    log: true
```

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 关闭后不注册任何 hook。 |
| `replacement` | `''` | 替换 NUL 的文本，默认直接删除。配置里若含 NUL 会被去掉。 |
| `repairHistory` | `true` | 是否启用 NUL 失败自修与重试：监听当前 DSH 的 `agent/request-finish`（0.4+），并保留旧版 `agent/request-error` 兼容。 |
| `maxRepairRetries` | `2` | 每个 turn 最多自动重试几次；合法范围 0–10，0 等于关闭自修重试。 |
| `log` | `true` | 是否写插件日志。日志只记录节点类型、序号和数量，不打印提示词内容。 |

## 它具体拦哪些位置

| DSH hook | 处理内容 |
| --- | --- |
| `tools/post-execute` | 清洗工具结果 `content`、`value`、决策自带的 `content`/`value`、`block` 反馈与 `additionalContexts`。 |
| `agent/pre-step` | 清洗本轮新进入步骤的 `enter.messages`，保留 `startsRequestSeries` 等字段。 |
| `system-prompt/assemble` | 清洗组装后的段落文本、上下文文本和 `variables` 字符串。 |
| `llm/stream` | 在流式文本块、推理块、工具调用增量和 `block-end` 内容交给宿主前清洗。 |
| `agent/request-finish` | 仅在失败结束（`reason.kind` 为 `error` / `aborted`）且 `reason.failure` 的错误信息或错误码提到 NUL / U+0000 时触发；修复当前 surface 节点并返回 `{ kind: 'retry' }`，重试次数受 `maxRepairRetries` 限制。旧版 DSH 的 `agent/request-error` 监听仍保留兼容。 |

## 已知边界

- **历史里的 assistant 消息不能单独替换**。DSH 的 surface replace 规则不允许 `assistant/message` 带 `sourceEventSeqs`。如果这类消息本身含 NUL，插件不会自动重试，会保留原错误并写一条警告；此时请新开会话，或在清理来源后再压缩/新建会话。
- 只处理 **U+0000（NUL）**，不处理其他控制字符、非法 UTF-8 或代理协议错误。
- 修复使用 surface replace 遮蔽旧节点，不物理删除会话日志里的历史事件；插件也不改写会话文件。
- 插件只识别错误消息/错误码里出现 `NUL` 或 `U+0000` 的情况；不解读 provider 的私有错误码含义。
- 当某个作用域启用了 `complete: true` 的人设段落时，DSH 会在 `system-prompt/assemble` 之后把该段原文恢复为唯一提示词段落，插件在该 hook 里的清洗会被覆盖；这类静态文本里的 NUL 只能靠失败后的自修路径处理。

## 开发与测试

需要 Node.js 22.19+：

```sh
npm run check
npm test
```

测试用 fake host 覆盖了上述所有 hook 的签名与行为、`agent/request-finish` 与旧版 `agent/request-error` 的 payload、surface replace 数据形状、重试次数重置，以及流式块与 `U+0000`/`NUL` 错误识别。没有第三方运行时依赖。当前版本已在 DSH 0.4.0-rc.1 上核对事件契约。

```text
index.js                 插件入口（name / version / apply）
src/config.js            配置默认值与校验
src/sanitize.js          字符串/消息/流式块的递归清洗
src/repair.js            NUL 失败判定与 surface 节点修复
src/integration.js       hook 注册与决策清洗
cordis.patch.yml         bundle 安装补丁
locale/                  插件列表的中英文显示名称与说明
docs/                    插件详情页与配图
test/                    node:test 测试
```

## 许可

[MIT](LICENSE)
