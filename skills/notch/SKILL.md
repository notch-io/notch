---
name: notch
description: >-
  Guide for authoring Notch YAML workflows, using the notch CLI and daemon,
  managing ~/.notch/secrets.yaml, interpreting compile-time diagnostics,
  authoring zero-dependency nodes, and fetching community nodes via the GitHub
  API. Use whenever the user asks to create, debug, run, or serve a Notch
  workflow or node.
---

# Notch Workflow & CLI Skill

Use this skill when building, debugging, running, or extending **Notch** automations.

## 1. Authoring Notch Workflows (`workflow.yaml`)

Every workflow is a declarative YAML file with **universal absolute paths** (`path.isAbsolute()` is enforced on `log`, CLI file arguments, and `type: path` parameters).

```yaml
name: my-automation
log: /tmp/my-automation.log   # Required to be absolute if set
logMaxMB: 25                  # Optional rotation threshold (default 25 MB)
maxBinaryBytes: 10485760      # Optional inline IBinaryJson cap (default 10 MB)
maxNodeExecutions: 1000       # Loop guard (default 1000)

nodes:
  - name: Start
    type: manual              # or schedule / webhook
    params:
      payload:
        user: Ada

  - name: Fetch
    type: httpRequest
    params:
      url: "={{ 'https://api.example.com/users/' + $json.user }}"
      method: GET
      headers:
        authorization: "={{ 'Bearer ' + $secrets.example.token }}"
    retry:
      retryOnFail: true
      maxTries: 3             # Clamped 1..5; exponential backoff on 429/5xx/network
      waitBetweenTries: 1000
    onError: stopWorkflow     # stopWorkflow | continueRegularOutput | continueErrorOutput

connections:
  - from: Start
    to: Fetch
```

### Installed Nodes (`notch-io/nodes` & Custom Nodes)

Nodes are loaded from `~/.notch/nodes/` (the official `notch-io/nodes` pack) and `~/.notch/custom-nodes/` (local custom nodes). Run `notch nodes list` and `notch nodes info <name>` to inspect installed node schemas, inputs, outputs, and parameters:

| Category | Typical Node Types | Key Ports / Notes |
| :--- | :--- | :--- |
| **Triggers** | `manual`, `schedule` | `schedule` uses `intervalMs` + `emitOnStart` |
| **Webhooks** | `webhook`, `respondToWebhook` | `webhook` supports `authType` (`none`/`header`/`bearer`/`hmac`) & `responseMode` (`immediate`/`responseNode`) |
| **Routers** | `if`, `switch`, `filter`, `compareDatasets` | `if`: `["true", "false"]`; `switch`: `["case0", "case1", "case2", "fallback"]`; `filter`: `["kept", "discarded"]`; `compareDatasets`: `["onlyInA", "same", "different", "onlyInB"]` |
| **Shaping** | `set`, `splitOut`, `aggregate`, `removeDuplicates`, `sort`, `limit` | `removeDuplicates` routes to `["kept", "discarded"]` and supports `stateFile` persistence across runs |
| **Flow** | `merge`, `wait`, `stopAndError`, `executeWorkflow` | `merge` takes `in0`/`in1`; `stopAndError` has `outputs: []` and halts with `errorMessage` |
| **Web & I/O** | `httpRequest`, `htmlExtract`, `rssFeedRead`, `files` | `files` (`read`/`write`) enforces `path.isAbsolute()` and supports `IBinaryJson` |
| **Compute** | `crypto`, `exec`, `code` | `crypto` (`hash`/`hmac`/`uuid`); `exec` (`Bun.spawn`); `code` (isolated subprocess with `timeoutMs`) |

> **YAML gotcha:** Always quote `"true"` and `"false"` in `fromOutput:` (e.g. `fromOutput: "true"`) so YAML parses them as strings, not booleans.

### Expressions (`={{ ... }}`)
Notch uses a deterministic AST evaluator (no `node:vm` or `eval`):
- `$json` — current item's JSON object
- `$('NodeName').item.json` / `.first().json` / `.last().json` / `.all()` — upstream node lookup via `pairedItem` lineage
- `$env.VAR` — environment variable
- `$secrets.service.key` (alias `$creds.service.key`) — value from `~/.notch/secrets.yaml`
- `$runId`, `$now` — current run ID and ISO timestamp
- Whitelisted helpers: `Math`, `JSON`, `Object.keys/values`, `Date.now()`, `String`/`Array` non-mutating methods

## 2. Compile-Time Static Checks & Diagnostics

Notch validates workflows **before any node runs** and formats failures with `at <location>` and `hint:` suggestions (no error codes):
- Relative `log:` or `type: path` parameters
- Unknown parameter names, ports, or `$('Node')` back-references (with `Did you mean "..."?` hints)
- Graph cycles (DAG required)
- Invalid `={{ ... }}` syntax or blocked property access (`__proto__`, `constructor`, `prototype`)
- Duplicate `webhook` paths (same-workflow and cross-workflow in `notch serve`)
- Concurrent `files` (`operation: write`) or `removeDuplicates` (`stateFile`) path collisions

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
| `notch serve [--host 127.0.0.1] [--port 5679] [--concurrency 10]` | Start split control + webhook daemon |
| `notch stop` | Gracefully drain and stop the running daemon on any OS |
| `notch runs [--workflow <name>] [--status <status>] [--json]` | Query run journal (`runs show <id>` for details) |
| `notch logs <name-or-abs-log-path> [--lines 50] [--json]` | Tail secret-redacted log output |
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
Leaf strings in `secrets.yaml` and `$env` are automatically masked as `***REDACTED***` in `.log` files.

## 4. Custom Nodes & Fetching via GitHub API

Custom nodes require **zero runtime imports** from Notch—just `action.yaml` + `code/index.ts`.
See [NodeAuthoringAndGitHub.md](./references/NodeAuthoringAndGitHub.md) for node templates and `curl` / `gh api` GitHub fetching commands.

## 5. Verification Checklist

1. Confirm all file, `log`, `stateFile`, and CLI paths are absolute (`path.isAbsolute()`).
2. Run `notch run /abs/path/to/flow.yaml` (see `examples/news.yaml` and `examples/invalid-automation.yaml`).
3. Inspect `notch logs <workflow-name>` to verify step timings, item counts, and `***REDACTED***` masking.
