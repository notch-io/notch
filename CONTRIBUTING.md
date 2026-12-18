# Contributing to Notch

Thank you for contributing to **Notch**! All contributions are licensed under the [Apache License 2.0](LICENSE).

---

## 1. Prerequisites & Tooling

Notch uses **Bun** natively with minimal external dependencies:

```bash
bun install          # Link workspace packages
bun run fmt          # Format packages with bun fmt
bun run fmt:check    # Verify formatting
bun check            # Strict TypeScript check
bun test             # Run focused tests in __tests__/ folders
bun run build        # Bundle all workspace packages via bun build
```

> **Minimal runtime dependencies:** Keep `@notch/node-api`, `@notch/workflow`, and `@notch/core` free of third-party runtime npm dependencies, relying on Bun built-ins (`Bun.YAML.parse`, `Bun.file`, `Bun.spawn`, `Bun.CryptoHasher`, `HTMLRewriter`, `fetch`). `@notch/cli` uses `commander` for CLI command parsing.

---

## 2. Code & Repository Rules

1. **Strict TypeScript & JSDoc:**
   - All packages inherit `tsconfig.base.json` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `noUnusedLocals`, `noUnusedParameters`).
   - Document all exported types, interfaces, classes, functions, and methods with JSDoc comments.
2. **Naming Conventions:**
   - `camelCase` for variables, functions, methods, parameters, and object properties.
   - `PascalCase` for classes, interfaces, type aliases, enums, and multi-word `.ts` filenames (e.g., `WorkflowExecutor.ts`, `SchemaTable.ts`).
   - Keep barrel files named `index.ts`.
3. **Barrel-Only Imports & Exports:**
   - Every directory exposes an `index.ts` barrel. Always import from and export through `index.ts` rather than internal file paths, and avoid barrel-to-barrel cycles.
4. **Universal Path Safety:**
   - Any file, log, or `type: path` parameter must be an absolute path (`path.isAbsolute()`), `@data/...`, or `@workflow/...` (with no `..` traversal). Never rely on relative working-directory paths at runtime.
5. **Focused Testing:**
   - Place tests inside each package's `src/__tests__/` directory.
   - Write tests where manual checks cannot prove correctness (path containment, symlink traversal, cycle detection, zero-retention eviction, retries/error routing, log redaction, concurrency bounds).
6. **Atomic Conventional Commits:**
   - Keep commits small and logically separated.
   - Use Conventional Commits (`feat(core): ...`, `fix(cli): ...`, `docs(readme): ...`) with a clear commit body explaining **what** changed and **why**.

---

## 3. Contributing Nodes

All official Notch nodes live in the dedicated **[notch-io/nodes](https://github.com/notch-io/nodes)** repository (`nodes/<nodeName>/`). See that repository for node authoring guidelines, `action.yaml` conventions, and PR instructions.

To test a local custom node against the CLI, install it into `~/.notch/custom-nodes/` with:

```bash
notch nodes install /abs/path/to/<nodeName>
```

Before opening a PR on `notch-io/notch`, run the full verification suite:

```bash
bun run fmt:check && bun check && bun test && bun run build
```
