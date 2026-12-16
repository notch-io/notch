---
name: notch
description: >-
  Guide for authoring Notch YAML workflows, using the notch CLI and daemon,
  managing ~/.notch/secrets.yaml, authoring zero-dependency nodes, and fetching
  community nodes via the GitHub API. Use whenever the user asks to create,
  debug, run, or serve a Notch workflow or node.
---

# Notch Workflow & CLI Skill

Use this skill when building, running, or extending **Notch** automations.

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

### Expressions (`={{ ... }}`)
Notch uses a deterministic AST evaluator (no `node:vm` or `eval`):
- `$json` — current item's JSON object
- `$('NodeName').item.json` / `.first().json` / `.last().json` / `.all()` — upstream node lookup via `pairedItem` lineage
- `$env.VAR` — environment variable
- `$secrets.service.key` (alias `$creds.service.key`) — value from `~/.notch/secrets.yaml`
- `$runId`, `$now` — current run ID and ISO timestamp
- Whitelisted helpers: `Math`, `JSON`, `Object.keys/values`, `Date.now()`, `String`/`Array` non-mutating methods

### Multi-Output & Merge Connections
- Routers (`if`: `["true", "false"]`; `switch`: `["case0", "case1", "case2", "fallback"]`) route items via `fromOutput`:
  ```yaml
  - from: Check
    fromOutput: "true"        # Quote "true"/"false" in YAML so they parse as strings
    to: NextNode
  ```
- Multi-input nodes (`merge`: `in0`, `in1`) use `toInput: 0` / `toInput: 1`.

## 2. Using the `notch` CLI

Run via `notch` (or `bun run packages/cli/src/index.ts` in the monorepo):

| Command | Purpose |
| :--- | :--- |
| `notch run <abs-workflow.yaml> [--node <name>]` | Compile and run once (or isolate `--node`), printing human-readable output |
| `notch add <abs-workflow.yaml>` | Validate, save to `~/.notch/registry.json`, and hot-reload running daemon |
| `notch remove <name-or-abs-path>` | Unregister workflow and hot-reload running daemon |
| `notch serve [--port 5679] [--concurrency 10]` | Start `127.0.0.1` daemon for webhooks, schedules, and bounded runs |
| `notch logs <name-or-abs-log-path> [--lines 50]` | Tail secret-redacted plain-text `.log` output |
| `notch nodes list` | List all built-in (`@notch/nodes-base`) and added nodes |
| `notch nodes info <type>` | Inspect a node's `action.yaml` inputs, outputs, and params |
| `notch nodes add <abs-node-dir>` | Validate and register a local custom node directory |

### Secrets (`~/.notch/secrets.yaml`)
Store credentials in `~/.notch/secrets.yaml` (`chmod 600`):
```yaml
discord:
  test: https://discord.com/api/webhooks/...
github:
  token: ghp_...
```
Leaf strings in `secrets.yaml` and `$env` are automatically masked as `***REDACTED***` in `.log` files.

## 3. Custom Nodes & Fetching via GitHub API

Custom nodes require **zero runtime imports** from Notch—just `action.yaml` + `code/index.ts`.
For full node authoring templates and fetching nodes directly via the GitHub API (`gh api` / `curl`), see [NodeAuthoringAndGitHub.md](./references/NodeAuthoringAndGitHub.md).

## 4. Verification Checklist

1. Confirm all file/log paths in YAML and CLI calls are absolute (`path.isAbsolute()`).
2. Run `notch run /abs/path/to/flow.yaml` to test end-to-end execution.
3. Inspect `notch logs <workflow-name>` to verify step timings, item counts, and secret redaction.
