# Adding & Managing Nodes

`@notch/nodes-base` is open to any user or contributor! Every Notch node is self-contained and requires **zero runtime imports** from Notch.

## Node Folder Layout

```text
<nodeName>/
├── README.md        # Usage docs & copy-paste YAML example
├── LICENSE          # Symlink to ../../../../.. /LICENSE (for built-in nodes)
├── action.yaml      # Declarative metadata, kind, ports, params, runs.main
└── code/
    └── index.ts     # Default-exported INodeType
```

## Option A: Add a Personal / Custom Node Locally

Create a folder anywhere on disk with `action.yaml` and `code/index.ts`, then register its absolute path:

```bash
bun run packages/cli/src/index.ts nodes add /abs/path/to/my-node
bun run packages/cli/src/index.ts nodes info myNode
```

## Option B: Contribute a Built-in Node to `@notch/nodes-base`

1. Create `packages/nodes-base/src/nodes/<nodeName>/` with `README.md`, `action.yaml`, `code/index.ts`, and symlink the root Apache-2.0 `LICENSE`:
   ```bash
   ln -sf ../../../../../LICENSE packages/nodes-base/src/nodes/<nodeName>/LICENSE
   ```
2. Export the node from `packages/nodes-base/src/nodes/index.ts`.
3. Add focused tests in `packages/nodes-base/src/__tests__/`.
4. Verify everything passes before opening a PR:
   ```bash
   bun run fmt:check && bun check && bun test && bun run build
   ```

## Managing Nodes via CLI

- `notch nodes list` — List all built-in and added nodes
- `notch nodes info <type>` — Inspect inputs, outputs, and parameters
- `notch nodes add <abs-node-dir>` — Validate and register a local node folder

For full coding conventions, see [CONTRIBUTING.md](../../CONTRIBUTING.md).
