# `@notch/core`

Stack-based `WorkflowExecute` engine, zero-retention memory forwarding, execution/trigger/webhook contexts, `NodeRegistry`, secret-redacted `ExecutionLogWriter`, and bounded `ExecutionQueue`.

## Usage

```ts
import { NodeRegistry, WorkflowExecute } from "@notch/core";
import { loadBaseNodes } from "@notch/nodes-base";
import { compileWorkflowFromFile } from "@notch/workflow";

const registry = new NodeRegistry();
await loadBaseNodes(registry);

const workflow = await compileWorkflowFromFile("/abs/path/to/flow.yaml", (t) =>
  registry.getSchema(t),
);

const engine = new WorkflowExecute(registry);
const result = await engine.run(workflow);
```

## Key Features

- **Zero-retention forwarding**: Evicts upstream node outputs from RAM as soon as all consumers finish.
- **Resilience**: Exponential-backoff retries on transient errors, `onError` routing, `AbortSignal` timeouts, and `workflowCallStack` recursion protection.
- **Observability**: Atomic `[runId]`-prefixed `.log` appends with automatic secret/base64 redaction and size rotation.
