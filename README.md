<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme/hero-light.svg" />
    <img src="assets/readme/hero-light.svg" alt="Notch: Headless Bun workflow engine. Zero bloat." width="100%" />
  </picture>
</p>

<p align="center">
  <strong>Deterministic item-streaming workflow engine without UI or database overhead.</strong><br />
  Declarative YAML workflows, zero-retention memory forwarding, compile-time safety checks, and a zero-dependency node contract built on Bun.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache_2.0-F67C9D?style=flat-square&labelColor=1E1F1E" /></a>
  <img alt="Runtime: Bun" src="https://img.shields.io/badge/runtime-Bun_1.4+-F67C9D?style=flat-square&labelColor=1E1F1E&logo=bun&logoColor=white" />
  <img alt="Language: TypeScript" src="https://img.shields.io/badge/TypeScript-strict-F67C9D?style=flat-square&labelColor=1E1F1E&logo=typescript&logoColor=white" />
  <img alt="Dependencies: Zero" src="https://img.shields.io/badge/runtime_deps-zero-F67C9D?style=flat-square&labelColor=1E1F1E" />
</p>

<p align="center">
  <sub><a href="#why-notch">Why Notch</a> · <a href="#creativity">Creativity</a> · <a href="#ai-native">AI-Native</a> · <a href="#under-the-hood">Under the hood</a> · <a href="#quick-start">Quick start</a></sub>
</p>

<br />

<a name="why-notch"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/heading-why-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme/heading-why-light.svg" />
    <img src="assets/readme/heading-why-light.svg" alt="Why Notch, not bloat" width="520" />
  </picture>
</p>

<strong>Notch</strong> is built from the ground up as a minimal, code-first automation engine—no canvas blobs, no V8 heap bloat, no database migrations, and no silent branch failures:

<table>
  <tr>
    <td width="50%"><strong>Zero-retention memory.</strong><br />Compile-time consumer counting &amp; <code>$('Node')</code> back-ref scanning evict upstream outputs from RAM the instant they are consumed.</td>
    <td width="50%"><strong>Compile-time safety &amp; hints.</strong><br />Catches cycles, bad <code>={{ ... }}</code> expressions, duplicate webhook routes, and concurrent file-write collisions before anything runs—with <code>at</code> locations and <code>hint:</code> suggestions.</td>
  </tr>
  <tr>
    <td><strong>No silent failures.</strong><br />Transient exponential-backoff retries, explicit <code>onError</code> routing, <code>onWorkflowError</code> hooks, and secret-redacted rotating <code>.log</code> files.</td>
    <td><strong>Zero database. Zero path ambiguity.</strong><br />Explicit <code>notch workflow add</code> into RAM, plain-text <code>~/.notch/secrets.yaml</code>, and universal <code>path.isAbsolute()</code> enforcement.</td>
  </tr>
</table>

<br />

<a name="creativity"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/heading-creativity-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme/heading-creativity-light.svg" />
    <img src="assets/readme/heading-creativity-light.svg" alt="Your only limitation is your creativity" width="600" />
  </picture>
</p>

<p align="center">
  Notch ships composable primitives via the official <a href="https://github.com/notch-io/nodes"><code>notch-io/nodes</code></a> registry—and writing your own node requires <strong>zero Notch imports</strong>.
</p>

- **Official node pack (`notch-io/nodes`):** Run `notch nodes install` to pull triggers, webhooks, routers, data shaping, HTTP, HTML, RSS, files, crypto, `exec`, and isolated `code` nodes into `~/.notch/nodes/`.
- **Zero-dependency custom nodes:** Drop an `action.yaml` + `code/index.ts` in any folder, run `notch nodes install /abs/path/to/node`, and it's installed into `~/.notch/custom-nodes/`—**your only limitation is your creativity**.

```ts
// code/index.ts — zero Notch runtime imports required
export default {
  async run(ctx) {
    return ctx.each(async (item) => ({ ...item, ok: true }));
  },
};
```

<br />

<a name="ai-native"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/heading-ai-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme/heading-ai-light.svg" />
    <img src="assets/readme/heading-ai-light.svg" alt="Built for your AI" width="460" />
  </picture>
</p>

<p align="center">
  No drag-and-drop canvas for an LLM to fight. Flat YAML, declarative <code>action.yaml</code> schemas, actionable <code>hint:</code> diagnostics, and plain-text <code>.log</code> traces give coding agents a closed-loop workflow engine they can author, run, and self-heal.
</p>

**1. Install the Notch skill** using `npx skills`:

```bash
# Project-local
npx skills add notch-io/notch --skill notch

# Or global across all projects
npx skills add notch-io/notch --skill notch --global
```

**2. Tell your AI what you need:**

> *"Use the `notch` skill to build a workflow that checks my RSS feed every 5 minutes, deduplicates seen links, posts to `$secrets.discord.test`, tests it with `notch run`, and verifies the output in `notch logs`."*

Your agent inspects `notch nodes info`, writes the YAML, validates it with `notch run`, reads `.log` or compile-time `hint:` output on any mistake, and registers it with `notch workflow add`—no manual wiring required.

<br />

<a name="under-the-hood"></a>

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
  core --> cli["@notch/cli<br/>run · validate · workflow · serve · logs · nodes"]
  classDef notch fill:#F67C9D,stroke:#1E1F1E,color:#1E1F1E
  class core notch
```

| Package | Responsibility |
| :--- | :--- |
| **`@notch/node-api`** | Types-only contract (`NODE_API_VERSION = 1`, `Node`, `RunContext`, `TriggerContext`, `WebhookContext`, `Item`, `BinaryRef`, `NodeError`) for Notch v1 nodes. |
| **`@notch/workflow`** | Graph types, `action.yaml` validation, YAML compiler (`notch: 1`) with cycle & collision checks, `hint:` diagnostics, safe AST expressions, `pairedItem` lineage. |
| **`@notch/core`** | Stack-based `WorkflowExecutor`, zero-retention eviction, `RunContext`/`TriggerContext`/`WebhookContext`, `NodeRegistry`, redacted `.jsonl` log writer, `ExecutionQueue`. |
| **`@notch/cli`** | Human-readable CLI (`run`, `validate`, `schema`, `workflow`, `serve`, `runs`, `logs`, `doctor`, `nodes`) and `127.0.0.1` daemon with `~/.notch/secrets.yaml`, `~/.notch/nodes/`, `~/.notch/custom-nodes/`, and hot-reload IPC. |
| **[`notch-io/nodes`](https://github.com/notch-io/nodes)** | Official self-contained node registry (`nodes/<name>/`) installed and updated via `notch nodes install` / `notch nodes update`. |

<br />

<a name="quick-start"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/heading-quickstart-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme/heading-quickstart-light.svg" />
    <img src="assets/readme/heading-quickstart-light.svg" alt="Run in seconds" width="460" />
  </picture>
</p>

See [examples/news.yaml](examples/news.yaml) (5-minute RSS-to-Discord automation), [examples/system-health-audit.yaml](examples/system-health-audit.yaml) (multi-node telemetry pipeline), and [examples/invalid-automation.yaml](examples/invalid-automation.yaml) (compile-time typo & hint demo).

**Install the CLI:**

```bash
# Linux / macOS
curl -fsSL https://raw.githubusercontent.com/notch-io/notch/main/installer/install.sh | sh

# Termux (Android)
curl -fsSL https://raw.githubusercontent.com/notch-io/notch/main/installer/install.termux.sh | sh

# Pin a specific release tag with --version
curl -fsSL https://raw.githubusercontent.com/notch-io/notch/main/installer/install.sh | sh -s -- --version v1.0.0
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/notch-io/notch/main/installer/install.ps1 | iex
```

**Run & manage workflows:**

```bash
notch --version

# Install the official node pack from notch-io/nodes
notch nodes install

# Run a workflow once
notch run /abs/path/to/examples/system-health-audit.yaml

# Register, start the 127.0.0.1 daemon, and inspect running workflows & logs
notch workflow add /abs/path/to/examples/news.yaml
notch serve --port 5679 --concurrency 10
notch workflow
notch logs news-to-discord
```

<details>
<summary>Or run from source with Bun (development only)</summary>

> Running from source via `bun run` autoloads local `.env` and `bunfig.toml` files; use compiled release binaries for production.

```bash
git clone https://github.com/notch-io/notch.git && cd notch
bun install
bun run packages/cli/src/index.ts run /abs/path/to/examples/news.yaml
```

</details>

Want to contribute or build a new node? Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Notch Skill](skills/notch/SKILL.md).

---

<p align="center">
  <sub>Licensed under <a href="LICENSE">Apache-2.0</a> · Copyright 2026 Notch Contributors</sub>
</p>
