# `@notch/nodes-base`

Self-contained primitive nodes for Notch (25 built-in nodes covering triggers, webhooks, flow routing, data shaping, files, crypto, HTTP, HTML, RSS, `exec`, `code`, and `executeWorkflow`).

## Usage

```ts
import { NodeRegistry } from "@notch/core";
import { loadBaseNodes } from "@notch/nodes-base";

const registry = new NodeRegistry();
await loadBaseNodes(registry);
```

## Adding or Managing Nodes

This package is open to everyone! See [ADDING-NODES.md](ADDING-NODES.md) for how to create new built-in or standalone custom nodes.
