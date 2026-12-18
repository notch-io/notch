---
name: notch
description: >-
  Guide for authoring Notch v1 YAML workflows, using the notch CLI and daemon,
  managing ~/.notch/secrets.yaml, interpreting compile-time diagnostics,
  authoring v1 nodes, and fetching community nodes via the GitHub API. Use whenever the user asks to create, debug, run, or serve a Notch
  workflow or node.
---

# Notch Workflow & CLI Skill (v1)

Use this skill when building, debugging, running, or extending **Notch** automations.

## 1. Authoring Notch Workflows (`notch: 1`)

Every workflow is a declarative YAML file with **portable path safety**: `log` and `type: path` parameters accept absolute paths (`path.isAbsolute()`), `@data/...` (inside Notch's data directory), or `@workflow/...` (relative to the workflow file, no `..` traversal).

```yaml
notch: 1
name: my-automation
log: "@data/logs/my-automation.jsonl"  # Absolute, @data/..., or @workflow/...
logMaxMB: 25                           # Optional rotation threshold (default 25 MB)
maxBinaryBytes: 10485760               # Optional per-binary cap (default 10 MB)
maxRunBinaryBytes: 268435456           # Optional per-run binary cap (default 256 MB)
timeoutMs: 3600000                     # Optional workflow timeout (default 3600000 ms)

nodes:
  - name: Start
    type: manual                        # or schedule / webhook
    params:
      payload:
        user: Ada

  - name: Fetch
    type: httpRequest
    timeoutMs: 15000                    # Optional node-level timeout
    params:
      url: "={{ 'https://api.example.com/users/' + $json.user }}"
      method: GET
      headers:
        authorization: "={{ 'Bearer ' + $secrets.example.token }}"
    retry:
      maxTries: 3                       # Clamped 1..5; exponential backoff on retryable errors
      delayMs: 1000
    onError: stop                       # stop | continue | error

connections:
  - from: Start
    to: Fetch
```

### Installed Nodes (`notch-io/nodes` & Custom Nodes)

Nodes are loaded dynamically from `~/.notch/nodes/` (the official `notch-io/nodes` pack) and `~/.notch/custom-nodes/` (local custom nodes). Always inspect installed schemas rather than assuming a fixed node list:

```bash
notch nodes list
notch nodes info <name>
```

Common patterns across installed nodes:
- **Triggers & Webhooks:** `manual`, `schedule` (`intervalMs`, `emitOnStart`), `webhook` (`path`, `methods`, `authType`, `responseMode`, `responseStatus`, `responseTimeoutMs`), `respondToWebhook`.
- **Routers & Shaping:** `if` (`"true"` / `"false"`), `switch` (dynamic output ports matching `cases` + `fallback`), `filter` (`kept` / `discarded`), `compareDatasets`, `set`, `splitOut`, `aggregate`, `removeDuplicates` (`ctx.state` persistence), `sort`, `limit`, `merge`, `wait`, `stopAndError`, `executeWorkflow`.
- **Web, I/O & Compute:** `httpRequest`, `htmlExtract`, `rssFeedRead`, `files` (`@data/...` or absolute path, `BinaryRef`), `crypto`, `exec` (`ctx.process.run`), `code` (isolated subprocess with node-level `timeoutMs`).

> **YAML gotcha:** Always quote `"true"` and `"false"` in `fromOutput:` (e.g. `fromOutput: "true"`) so YAML parses them as strings, not booleans.

### Expressions (`={{ ... }}`)
Notch uses a deterministic AST evaluator (no `node:vm` or `eval`):
- `$json` — current item object
- `$('NodeName').item.json` / `.first().json` / `.last().json` / `.all()` — upstream node lookup via `pairedItem` lineage
- `$env.VAR` — environment variable
- `$secrets.service.key` (alias `$creds.service.key`) — value from `~/.notch/secrets.yaml`
- `$runId`, `$now` — current run ID and ISO timestamp
- Whitelisted helpers: `Math`, `JSON`, `Object.keys/values`, `Date.now()`, `String`/`Array` non-mutating methods

## 2. Compile-Time Static Checks & Diagnostics

Notch validates workflows **before any node runs** and formats failures with `at <location>` and `hint:` suggestions:
- Missing `notch: 1` version marker or unknown workflow/node fields
- Relative `log:` or `type: path` parameters (not absolute, `@data/...`, or `@workflow/...`)
- Unknown parameter names, output ports, or `$('Node')` back-references (with `Did you mean "..."?` hints)
- Graph cycles (DAG required)
- Invalid `={{ ... }}` syntax or blocked property access (`__proto__`, `constructor`, `prototype`)
- Duplicate `webhook` paths (same-workflow and cross-workflow in `notch workflow init`)
- Concurrent `files` (`operation: write`) path collisions

## 3. Using the `notch` CLI

Install this skill via `npx skills add notch-io/notch --skill notch`.
Run CLI commands via `notch` (or `bun run packages/cli/src/index.ts` in the repo):

| Command | Purpose |
| :--- | :--- |
| `notch validate <abs-workflow.yaml> [--json]` | Compile-check without executing or importing node code (exit 0 ok, 2 invalid) |
| `notch schema <workflow \| action>` | Print JSON Schema for `workflow.yaml` or `action.yaml` v1 |
| `notch run <abs-workflow.yaml> [--from <node>] [--input <abs.json>] [--timeout <ms>]` | Compile and run once (exit 0 ok, 1 run failed, 2 invalid) |
| `notch workflow add <abs-workflow.yaml>` | Validate, save to `~/.notch/registry.json`, and hot-reload running daemon |
| `notch workflow remove <name-or-abs-path>` | Unregister workflow and hot-reload running daemon |
| `notch workflow [status \| info <name>]` | Inspect workflows loaded on the running daemon (exit 3 if offline) |
| `notch workflow init [--host 127.0.0.1] [--port 5679] [--concurrency 10]` | Start split control + webhook daemon (`notch serve` is deprecated) |
| `notch workflow stop` | Gracefully drain and stop the running daemon (`notch stop` is deprecated) |
| `notch runs [--workflow <name>] [--status <status>] [--json]` | Query run journal (`runs show <id>` for details) |
| `notch logs <name-or-abs-log-path> [--lines 50] [--json]` | Tail secret-redacted `.jsonl` log output |
| `notch doctor [--json]` | Check home permissions, broken nodes, and daemon health |
| `notch nodes list` | List installed official and custom nodes |
| `notch nodes info <name> [--json]` | Inspect a node's `action.yaml` inputs, outputs, and params |
| `notch nodes types <abs-node-dir>` | Write standalone `notch-node.d.ts` for custom node authoring |
| `notch nodes install [--ref <ref>] [--sha256 <hex>]` | Download & verify official `notch-io/nodes` pack into `~/.notch/nodes/` |
| `notch nodes install <abs-node-dir> [--replace]` | Validate and install a local custom node into `~/.notch/custom-nodes/` |
| `notch nodes update [--ref <ref>] [--sha256 <hex>]` | Refresh the official `notch-io/nodes` pack |
| `notch nodes uninstall [<custom-name>]` | Remove the official pack (no args) or a specific custom node (`<name>`) |

### Secrets (`~/.notch/secrets.yaml`)
Store credentials in `~/.notch/secrets.yaml` (`chmod 600`):
```yaml
discord:
  test: https://discord.com/api/webhooks/...
github:
  token: ghp_...
```
Leaf strings in `secrets.yaml` and `$env` are automatically masked as `***REDACTED***` in `.jsonl` logs.

## 4. Custom Nodes & Fetching via GitHub API

Custom v1 nodes require **zero runtime imports** from Notch—just `action.yaml` (`apiVersion: 1`) + `code/index.ts` (`run(ctx)`, `start(ctx)`, or `handle(ctx)`), with optional `package.json` dependencies installed automatically by `notch nodes install`.
Generate local types anytime with `notch nodes types /abs/path/to/my-node`.
See [NodeAuthoringAndGitHub.md](./references/NodeAuthoringAndGitHub.md) for node templates and `curl` / `gh api` GitHub fetching commands.

## 5. Verification Checklist

1. Confirm `notch: 1` is set and all file/`log` paths are absolute, `@data/...`, or `@workflow/...`.
2. Run `notch validate /abs/path/to/flow.yaml` and `notch run /abs/path/to/flow.yaml` (see `examples/news.yaml` and `examples/invalid-automation.yaml`).
3. Inspect `notch logs <workflow-name>` to verify step timings, item counts, and `***REDACTED***` masking.
