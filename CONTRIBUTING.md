# Contributing to Notch

Thank you for contributing to **Notch**! All contributions are licensed under the [Apache License 2.0](LICENSE).

---

## 1. Prerequisites & Tooling

Notch uses **Bun** natively with **zero extra runtime dependencies**:

```bash
bun install          # Link workspace packages
bun run fmt          # Format packages with bun fmt
bun run fmt:check    # Verify formatting
bun check            # Strict TypeScript check
bun test             # Run focused tests in __tests__/ folders
bun run build        # Bundle all workspace packages via bun build
```

> **No extra packages:** Do not add third-party runtime npm dependencies to `@notch/workflow`, `@notch/core`, `@notch/nodes-base`, or `@notch/cli`. Rely on Bun built-ins (`Bun.YAML.parse`, `Bun.file`, `Bun.spawn`, `Bun.CryptoHasher`, `HTMLRewriter`, `fetch`).

---

## 2. Code & Repository Rules

1. **Strict TypeScript & JSDoc:**
   - All packages inherit `tsconfig.base.json` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `noUnusedLocals`, `noUnusedParameters`).
   - Document all exported types, interfaces, classes, functions, and methods with JSDoc comments.
2. **Naming Conventions:**
   - `camelCase` for variables, functions, methods, parameters, and object properties.
   - `PascalCase` for classes, interfaces, type aliases, enums, and multi-word `.ts` filenames (e.g., `WorkflowExecute.ts`, `ActionValidator.ts`).
   - Keep barrel files named `index.ts`.
3. **Barrel-Only Imports & Exports:**
   - Every directory exposes an `index.ts` barrel. Always import from and export through `index.ts` rather than internal file paths, and avoid barrel-to-barrel cycles.
4. **Universal Absolute Paths:**
   - Any file, log, or `type: path` parameter must be validated with `path.isAbsolute()`. Never rely on relative working-directory paths at runtime.
5. **Focused Testing:**
   - Place tests inside each package's `src/__tests__/` directory.
   - Write tests where manual checks cannot prove correctness (path containment, symlink traversal, cycle detection, zero-retention eviction, `pairedItem` lineage, retries/error routing, log redaction, concurrency bounds).
6. **Atomic Conventional Commits:**
   - Keep commits small and logically separated.
   - Use Conventional Commits (`feat(nodes-base): ...`, `fix(core): ...`, `docs(readme): ...`) with a clear commit body explaining **what** changed and **why**.

---

## 3. How to Create a New Node

Every Notch node is self-contained and follows one uniform folder structure:

```text
<nodeName>/
├── README.md        # Usage docs & copy-paste YAML example
├── LICENSE          # Symlink to root LICENSE for built-in nodes
├── action.yaml      # Declarative metadata, kind, ports, params, runs.main
└── code/
    └── index.ts     # Default-exported INodeType implementation
```

### Step 1: Create the Node Folder
- For built-in nodes, place it at `packages/nodes-base/src/nodes/<nodeName>/` and symlink `LICENSE`:
  ```bash
  ln -sf ../../../../../LICENSE packages/nodes-base/src/nodes/<nodeName>/LICENSE
  ```
- For standalone custom nodes, create the folder anywhere and register it with `notch nodes add /abs/path/to/<nodeName>`.

### Step 2: Define `action.yaml`
Choose one of the 4 universal node kinds:
- `action` — implements `execute()`, transforms/fetches data, returns `INodeExecutionData[][] | null`
- `router` — implements `execute()`, routes items across named output ports
- `webhook` — implements `webhook()`, handles HTTP requests on `DaemonServer`
- `trigger` — implements `trigger()`, emits items via `this.emit()` and returns `{ closeFunction }`

```yaml
name: myNode
description: Concise description of what this node does.
kind: action
inputs:
  - main
outputs:
  - main
params:
  targetPath:
    type: path       # Enforces path.isAbsolute() automatically
    required: true
    description: Absolute path to process.
  mode:
    type: enum
    values:
      - fast
      - thorough
    default: fast
runs:
  main: code/index.ts
```

> **YAML gotcha:** Always quote `"true"` and `"false"` in `outputs:` (e.g. `if` router) so `Bun.YAML.parse` reads them as strings instead of booleans.

### Step 3: Implement `code/index.ts`
Nodes require **zero runtime imports** from Notch (`import type` is erased at runtime). Always preserve `pairedItem` lineage and cooperate with `this.getAbortSignal()`:

```ts
/**
 * `myNode` action node — brief summary.
 *
 * @module @notch/nodes-base/myNode
 */

import type { INodeExecutionData, INodeType } from "@notch/workflow";

const myNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const out: INodeExecutionData[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const targetPath = this.getNodeParameter<string>("targetPath", idx);
      const mode = this.getNodeParameter<string>("mode", idx, "fast");

      out.push({
        json: {
          ...items[idx]!.json,
          targetPath,
          mode,
          idempotencyKey: this.getIdempotencyKey(idx),
        },
        pairedItem: { item: idx },
      });
    }

    return [out];
  },
};

export default myNode;
```

- **Binary data:** Use `this.toBinaryJson(bytes, mimeType, fileName)` and `this.fromBinaryJson(binary)` instead of writing temp files to disk.
- **Transient HTTP/network errors:** Tag retryable errors with `err.code` (`429`, `5xx`, `ETIMEDOUT`, `ECONNRESET`) and `err.transient = true` so `WorkflowExecute` applies exponential backoff when `retry.retryOnFail` is enabled.

### Step 4: Export & Verify (Built-in Nodes)
1. Export the node from `packages/nodes-base/src/nodes/index.ts`.
2. Add focused tests in `packages/nodes-base/src/__tests__/`.
3. Run the full verification suite before committing:
   ```bash
   bun run fmt:check && bun check && bun test && bun run build
   ```
