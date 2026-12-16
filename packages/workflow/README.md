# `@notch/workflow`

Graph types, `action.yaml` validation, YAML workflow compiler, safe AST expression evaluator, `pairedItem` lineage helpers, and `NotchDiagnosticError` hints.

## Usage

```ts
import { compileWorkflowFromFile } from "@notch/workflow";

const compiled = await compileWorkflowFromFile(
  "/abs/path/to/workflow.yaml",
  (nodeType) => registry.getSchema(nodeType),
);
```

## Key Exports

- `compileWorkflowFromFile` / `compileWorkflowDefinition`: Validates DAGs, enforces `path.isAbsolute()`, checks `={{ ... }}` syntax, detects webhook/file collisions, and computes `consumerCount` + back-references.
- `loadAndValidateActionSchema` / `assertPathContainment`: Validates `action.yaml` and prevents symlink escapes.
- `evaluateExpression` / `validateExpressionSyntax`: Sandbox-free AST evaluator for `={{ ... }}`.
- `NotchDiagnosticError`: Structured `at <location>` and `hint:` errors.
