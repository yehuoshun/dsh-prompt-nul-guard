# dsh-prompt-nul-guard

A DeepSeek Harness plugin that strips U+0000 (NUL) from model-visible prompts before they reach the provider. When a provider has already rejected a request for containing NUL, it repairs repairable session surface nodes and asks the agent loop to retry the step.

## What it solves

A NUL from tool output, a file read, or pasted text causes providers to answer with something like:

```
Prompt text cannot contain a NUL (U+0000) character
```

The failed turn leaves the NUL in the session, so every later request that includes that history fails again. The plugin works on DSH's prompt-building hooks in two ways:

- **Prevention**: removes NUL from tool results, messages entering a step, assembled system prompt sections, and streamed model output.
- **Recovery**: when the provider still reports a NUL failure, rewrites the current surface's `tool/result`, `user/message`, `system/message`, and `developer/message` nodes that contain NUL via DSH surface replacement, then retries the same request in place.

No commands, tools, API keys, external services, or build step are required. Install and enable it, and it runs automatically.

## Install

This package is not published to npm yet; install it from a local checkout:

1. Clone this repository.
2. Open DSH's **Plugins** page and choose **Add plugin**, pointing at the repository directory containing `package.json`.
3. Enable or restart as the host prompts, then open a new session.

A DSH session can also install the local directory with `plugin_manager`'s `install_bundle`. Do not hand-edit the profile's `package.json` or `cordis.patch.yml`.

## Configuration

Defaults work out of the box. To tune them, edit the `config` of the existing `prompt-nul-guard` row; do not add a duplicate id:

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

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | When false, no hooks are registered. |
| `replacement` | `''` | Text substituted for NUL. Defaults to deletion. NUL inside the configured replacement is stripped. |
| `repairHistory` | `true` | Enables the NUL-failure repair-and-retry path: listens to the current DSH `agent/request-finish` event (0.4+) and keeps legacy `agent/request-error` support. |
| `maxRepairRetries` | `2` | Maximum automatic retries per turn; clamped to 0–10. Zero disables repair retries. |
| `log` | `true` | Plugin log switch. Logs contain node types, seqs, and counts, never prompt text. |

## Hook coverage

| Hook | What is cleaned |
| --- | --- |
| `tools/post-execute` | Tool result `content`, `value`, decision content/value, block feedback, and `additionalContexts`. |
| `agent/pre-step` | Sanitizes newly admitted `enter.messages` while preserving fields such as `startsRequestSeries`. |
| `system-prompt/assemble` | Section text, context text, and string `variables`. |
| `llm/stream` | Text deltas, reasoning deltas, tool-call deltas, and `block-end` payloads before the host consumes them. |
| `agent/request-finish` | Runs only when a failed finish (`reason.kind` is `error` / `aborted`) carries a `reason.failure` whose message or code mentions NUL / U+0000; repairs the current surface and returns `{ kind: 'retry' }`, bounded by `maxRepairRetries`. The legacy `agent/request-error` listener remains for older DSH versions. |

## Known limits

- **Assistant messages already in history cannot be replaced individually.** DSH surface replacement does not allow `assistant/message` to carry `sourceEventSeqs`. If such a message contains NUL, the plugin does not retry automatically; it leaves the original error in place and logs a warning. Start a new session, or compact/rebuild the session after removing the source.
- Only **U+0000** is handled, not other control characters, invalid UTF-8, or unrelated provider errors.
- Repair shadows old nodes with surface replacement; it does not physically delete historical events from the session log, and the plugin never edits session files directly.
- The plugin recognizes failure messages/codes mentioning `NUL` or `U+0000`; it does not interpret provider-specific error codes with other wording.
- When a scope enables a `complete: true` persona section, DSH restores that exact section text as the sole prompt section after `system-prompt/assemble`, so the plugin's cleaning in that hook is overwritten; a NUL in such static text can only be handled by the post-failure repair path.

## Development

Requires Node.js 22.19+:

```sh
npm run check
npm test
```

The `node:test` suite uses a fake host to cover every hook signature and behavior, both `agent/request-finish` and legacy `agent/request-error` payloads, the surface replace payload shape, per-turn retry budget, streaming chunks, and NUL failure detection. There are no third-party runtime dependencies. This version was checked against the DSH 0.4.0-rc.1 event contracts.

```text
index.js                 plugin entry (name / version / apply)
src/config.js            defaults and validation
src/sanitize.js          recursive string/message/stream sanitization
src/repair.js            NUL failure detection and surface node repair
src/integration.js       hook registration and decision cleaning
cordis.patch.yml         bundle install patch
locale/                  plugin list title and description (en / zh)
docs/                    detail page and illustration
test/                    node:test suite
```

## License

[MIT](LICENSE)
