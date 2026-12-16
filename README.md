<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme/hero-light.svg" />
    <img src="assets/readme/hero-light.svg" alt="Notch: Headless Bun workflow engine. Zero bloat." width="100%" />
  </picture>
</p>

<p align="center">
  <strong>Deterministic item-streaming workflow engine without UI or database overhead.</strong><br />
  Declarative YAML workflows, zero-retention memory forwarding, and a plug-and-play node contract built on Bun.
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
    <td width="50%"><strong>Git-native &amp; AI-native YAML.</strong><br />Clean, diffable YAML workflows with deterministic AST expressions (<code>={{ ... }}</code>)—no <code>node:vm</code> hangs or <code>eval()</code> escapes.</td>
  </tr>
  <tr>
    <td><strong>No silent failures.</strong><br />Transient exponential-backoff retries, explicit <code>onError</code> routing, <code>onWorkflowError</code> hooks, and secret-redacted <code>.log</code> files.</td>
    <td><strong>Zero database. Zero path ambiguity.</strong><br />Explicit <code>notch add</code> into RAM, plain-text rotating logs, and universal <code>path.isAbsolute()</code> enforcement.</td>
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
  Notch ships <strong>15 composable primitives</strong> instead of 6,000 brittle integrations—and writing your own node requires <strong>zero Notch imports</strong>.
</p>

- **Triggers & Webhooks:** `manual`, `schedule` (interval), `webhook` (with `none`, `header`, `bearer`, and `hmac` auth)
- **Flow & Shaping:** `if`, `switch`, `merge`, `wait`, `set`, `splitOut`, `aggregate`
- **Execution & Web/I/O:** `httpRequest` (with inline `IBinaryJson`), `htmlExtract` (`HTMLRewriter`), `rssFeedRead`, `exec` (`Bun.spawn`), and `code` (isolated subprocess with hard `timeoutMs`)
- **Zero-dependency custom nodes:** Drop an `action.yaml` + `code/index.ts` in any folder, run `notch nodes add /abs/path/to/node`, and you're live. Any API, any local binary, any AI pipeline—**your only limitation is your creativity**.

```ts
// code/index.ts — zero Notch runtime imports required
export default {
  async execute() {
    const items = this.getInputData(0);
    return [items.map((item, i) => ({ json: { ...item.json, ok: true }, pairedItem: { item: i } }))];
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
  No drag-and-drop canvas for an LLM to fight. Flat YAML, declarative <code>action.yaml</code> schemas, and plain-text <code>.log</code> traces give coding agents a closed-loop workflow engine they can author, run, and self-heal.
</p>

**1. Install the Notch skill** into your project or global agent skills directory:

```bash
# Project-local (.agents/skills)
mkdir -p .agents/skills && cp -r /abs/path/to/notch/skills/notch .agents/skills/notch

# Or global (~/.gemini/config/skills)
mkdir -p ~/.gemini/config/skills && cp -r /abs/path/to/notch/skills/notch ~/.gemini/config/skills/notch
```

**2. Tell your AI what you need:**

> *"Use the `notch` skill to build a workflow that checks my RSS feed every 5 minutes, filters for AI releases, posts to `$secrets.discord.test`, tests it with `notch run`, and verifies the output in `notch logs`."*

Your agent inspects `notch nodes info`, writes the YAML, validates it with `notch run`, reads `.log` on any failure, and registers it with `notch add`—no manual wiring required.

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
  yaml["workflow.yaml + action.yaml"] --> wf["@notch/workflow<br/>Compiler · AST Expr · Lineage"]
  wf --> core["@notch/core<br/>Stack Engine · Queue · Logs"]
  nodes["@notch/nodes-base<br/>15 Primitives"] --> core
  core --> cli["@notch/cli<br/>run · add · remove · serve · logs"]
  classDef notch fill:#F67C9D,stroke:#1E1F1E,color:#1E1F1E
  class core notch
```

| Package | Responsibility |
| :--- | :--- |
| **`@notch/workflow`** | Graph types, `action.yaml` validation, YAML compiler with cycle & `consumerCount` analysis, safe AST expressions, `pairedItem` lineage. |
| **`@notch/core`** | Stack-based `WorkflowExecute`, zero-retention eviction, `ExecuteContext`/`TriggerContext`/`WebhookContext`, `NodeRegistry`, redacted `.log` writer, `ExecutionQueue`. |
| **`@notch/nodes-base`** | 15 self-contained primitive nodes (`manual`, `schedule`, `webhook`, `if`, `switch`, `merge`, `wait`, `set`, `splitOut`, `aggregate`, `code`, `exec`, `httpRequest`, `htmlExtract`, `rssFeedRead`). |
| **`@notch/cli`** | Human-readable CLI (`run`, `add`, `remove`, `serve`, `logs`, `nodes`) and loopback `127.0.0.1` daemon with hot-reload IPC. |

<br />

<a name="quick-start"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/heading-quickstart-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme/heading-quickstart-light.svg" />
    <img src="assets/readme/heading-quickstart-light.svg" alt="Run in seconds" width="460" />
  </picture>
</p>

```yaml
# /abs/path/to/hello.yaml
name: hello-notch
log: /tmp/hello-notch.log
nodes:
  - name: Start
    type: manual
    params:
      payload:
        user: Ada
  - name: Greet
    type: set
    params:
      values:
        message: "={{ 'Hello, ' + $json.user + '!' }}"
connections:
  - from: Start
    to: Greet
```

```bash
bun install
bun run packages/cli/src/index.ts run /abs/path/to/hello.yaml

# Register & serve webhooks/schedules in the background
bun run packages/cli/src/index.ts add /abs/path/to/hello.yaml
bun run packages/cli/src/index.ts serve --port 5679 --concurrency 10
bun run packages/cli/src/index.ts logs hello-notch
```

---

<p align="center">
  <sub>Licensed under <a href="LICENSE">Apache-2.0</a> · Copyright 2026 Nolan Stark</sub>
</p>
