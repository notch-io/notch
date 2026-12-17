# `@notch/workflow`

Graph types, `action.yaml` validation, YAML workflow compiler, safe AST expression evaluator, `LineageStore`-based lineage via `item.from`, and `NotchDiagnosticError` hints.

## Usage

```ts
import { compileWorkflowFromFile } from "@notch/workflow";

const compiled = await compileWorkflowFromFile(
  "/abs/path/to/workflow.yaml",
  (nodeType) => registry.getSchema(nodeType),
);
```

## Key Exports

- `compileWorkflowFromFile` / `compileWorkflowDefinition`: Validates DAGs, enforces absolute/`@data/`/`@workflow/` paths, checks `={{ ... }}` syntax, detects duplicate webhook routes, and computes `consumerCount` + back-references.
- `loadAndValidateActionSchema` / `assertPathContainment`: Validates `action.yaml` and prevents symlink escapes.
- `evaluateExpression` / `validateExpressionSyntax`: Sandbox-free AST evaluator for `={{ ... }}`.
- `NotchDiagnosticError`: Structured `at <location>` and `hint:` errors.
