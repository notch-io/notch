<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme/hero-light.svg" />
    <img src="assets/readme/hero-light.svg" alt="Notch — Headless YAML workflow automation engine" width="100%" />
  </picture>
</p>

<p align="center">
  <strong>Declarative YAML workflow automation engine built on Bun.</strong><br />
  Run triggers, webhooks, and multi-step automations from the CLI or as a local background daemon.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache_2.0-F67C9D?style=flat-square&labelColor=1E1F1E" /></a>
  <img alt="Runtime: Bun" src="https://img.shields.io/badge/runtime-Bun_1.4+-F67C9D?style=flat-square&labelColor=1E1F1E&logo=bun&logoColor=white" />
  <img alt="Language: TypeScript" src="https://img.shields.io/badge/TypeScript-strict-F67C9D?style=flat-square&labelColor=1E1F1E&logo=typescript&logoColor=white" />
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/heading-why-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme/heading-why-light.svg" />
    <img src="assets/readme/heading-why-light.svg" alt="Key Capabilities" width="520" />
  </picture>
</p>

- **Declarative YAML Workflows (`notch: 1`)**: Define triggers, actions, conditional routing, retries, and error branches in plain YAML files.
- **Compile-Time Validation**: Catches graph cycles, unknown node parameters, invalid `={{ ... }}` expressions, duplicate webhook routes, and file-write collisions before execution—with `at` locations and `hint:` suggestions.
- **Reliable Execution**: Supports exponential-backoff retries, `onError` routing (`stop`, `continue`, `error`), `onWorkflowError` hooks, bounded concurrency, and graceful daemon draining.
- **Secrets & Redacted Logging**: Store credentials in `~/.notch/secrets.yaml` and reference them via `={{ $secrets.<service>.<key> }}`. Secret values are masked as `***REDACTED***` in rotating JSONL logs, console output, and the run journal.
- **Official & Custom Nodes**: Pull the official node pack from [`notch-io/nodes`](https://github.com/notch-io/nodes) or install local custom nodes (`action.yaml` + `code/index.ts`, with optional `package.json` dependencies installed via `bun install`).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/heading-quickstart-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme/heading-quickstart-light.svg" />
    <img src="assets/readme/heading-quickstart-light.svg" alt="Run in seconds" width="460" />
  </picture>
</p>

### Install the CLI

```bash
# Linux / macOS
curl -fsSL https://raw.githubusercontent.com/notch-io/notch/main/installer/install.sh | sh

# Termux (Android)
curl -fsSL https://raw.githubusercontent.com/notch-io/notch/main/installer/install.termux.sh | sh

# Pin a specific release tag with --version
curl -fsSL https://raw.githubusercontent.com/notch-io/notch/main/installer/install.sh | sh -s -- --version v1.0.1
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/notch-io/notch/main/installer/install.ps1 | iex
```

### Run & Manage Workflows

```bash
notch --version

# Install the official node pack from notch-io/nodes
notch nodes install

# Validate or run a workflow once
notch validate /abs/path/to/examples/system-health-audit.yaml
notch run /abs/path/to/examples/system-health-audit.yaml

# Register a workflow, start the daemon, and inspect status & logs
notch workflow add /abs/path/to/examples/news.yaml
notch workflow init --port 5679 --concurrency 10
notch workflow status
notch logs news-to-discord
notch workflow stop
```

<details>
<summary>Run from source with Bun (development)</summary>

> Running from source via `bun run` autoloads local `.env` and `bunfig.toml` files; use compiled release binaries in production.

```bash
git clone https://github.com/notch-io/notch.git && cd notch
bun install
bun run packages/cli/src/index.ts run /abs/path/to/examples/news.yaml
```

</details>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/heading-architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme/heading-architecture-light.svg" />
    <img src="assets/readme/heading-architecture-light.svg" alt="Under the hood" width="460" />
  </picture>
</p>

```mermaid
flowchart LR
  yaml["workflow.yaml + action.yaml"] --> api["@notch/node-api<br/>v1 Node Contract"]
  api --> wf["@notch/workflow<br/>Compiler · Diagnostics · AST Expr"]
  wf --> core["@notch/core<br/>WorkflowExecutor · Queue · Logs"]
  nodes["notch-io/nodes + custom-nodes<br/>~/.notch/nodes · ~/.notch/custom-nodes"] --> core
  core --> cli["@notch/cli<br/>run · validate · workflow · logs · nodes"]
  classDef notch fill:#F67C9D,stroke:#1E1F1E,color:#1E1F1E
  class core notch
```

| Package | Responsibility |
| :--- | :--- |
| **`@notch/node-api`** | Types-only v1 node contract (`NODE_API_VERSION = 1`, `Node`, `RunContext`, `TriggerContext`, `WebhookContext`, `Item`, `BinaryRef`, `NodeError`). |
| **`@notch/workflow`** | Graph types, `action.yaml` validation, YAML compiler (`notch: 1`), `hint:` diagnostics, AST expression evaluator, and item lineage. |
| **`@notch/core`** | `WorkflowExecutor`, payload eviction, `RunContext`/`TriggerContext`/`WebhookContext`, `NodeRegistry`, redacted JSONL log writer, and `ExecutionQueue`. |
| **`@notch/cli`** | CLI (`run`, `validate`, `schema`, `workflow`, `runs`, `logs`, `doctor`, `nodes`) and loopback daemon with `~/.notch/secrets.yaml`, `~/.notch/nodes/`, and `~/.notch/custom-nodes/`. |
| **[`notch-io/nodes`](https://github.com/notch-io/nodes)** | Official node registry (`nodes/<name>/`) installed and updated via `notch nodes install` / `notch nodes update`. |

## Examples & Agent Skill

- [examples/news.yaml](examples/news.yaml) — Scheduled RSS-to-Discord workflow
- [examples/system-health-audit.yaml](examples/system-health-audit.yaml) — Multi-node system audit workflow
- [examples/invalid-automation.yaml](examples/invalid-automation.yaml) — Compile-time validation and `hint:` output example
- [skills/notch/SKILL.md](skills/notch/SKILL.md) — Agent skill (`npx skills add notch-io/notch --skill notch`)

## Contributing & License

- Read [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, code conventions, and testing guidelines.
- Read [SECURITY.md](SECURITY.md) for reporting vulnerabilities.
- Licensed under [Apache-2.0](LICENSE).
