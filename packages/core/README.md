# `@notch/core`

Static-order v1 `WorkflowExecutor` engine (topological DAG execution via `entryPlans`), zero-retention memory forwarding, `RunContext`/`TriggerContext`/`WebhookContext` builders, `NodeRegistry`, secret-redacted `ExecutionLogWriter`, and bounded `ExecutionQueue`.

## Usage

```ts
import { NodeRegistry, WorkflowExecutor } from "@notch/core";
import { compileWorkflowFromFile } from "@notch/workflow";

const registry = new NodeRegistry();
await registry.loadNodesDirectory("/abs/path/to/nodes");

const workflow = await compileWorkflowFromFile("/abs/path/to/flow.yaml", (t) =>
  registry.getSchema(t),
);

const executor = new WorkflowExecutor(registry);
const result = await executor.run(workflow);
```

## Key Features

- **Zero-retention forwarding**: Evicts upstream node outputs from RAM as soon as all consumers finish.
- **Resilience**: Exponential-backoff retries on transient errors, `onError` routing, `AbortSignal` timeouts, and `workflowCallStack` recursion protection.
- **Observability**: Structured JSONL log lines with a `runId` JSON field, automatic secret/base64 redaction, and size rotation via `ExecutionLogWriter`.
