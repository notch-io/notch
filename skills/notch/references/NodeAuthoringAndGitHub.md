# Authoring & Fetching Notch v1 Nodes

## 1. Self-Contained Node Package Contract

Every built-in and community v1 node uses this folder layout:

```text
my-node/
├── README.md        # Usage docs & copy-paste YAML example
├── LICENSE          # Apache-2.0 or MIT
├── action.yaml      # Declarative metadata (apiVersion: 1), kind, ports, params, runs.main
└── code/
    └── index.ts     # Default-exported v1 Node (zero Notch runtime imports required)
```

### Minimal `action.yaml` (`apiVersion: 1`)
```yaml
apiVersion: 1
name: myNode
version: 1.0.0
description: Short summary of what the node does.
kind: action # action | trigger | webhook
inputs:
  - main
outputs:
  - main
params:
  greeting:
    type: string
    required: true
    description: Greeting prefix to attach to each item.
runs:
  main: code/index.ts
```

### Minimal `code/index.ts`
Generate standalone TypeScript types for your node directory with:
```bash
notch nodes types /abs/path/to/my-node
```
Then implement `run(ctx)` (for `kind: action`), `start(ctx)` (for `kind: trigger`), or `handle(ctx)` (for `kind: webhook`):

```ts
import type { Node } from "../notch-node.d.ts";

export default {
  async run(ctx) {
    return ctx.each(async (item, index) => ({
      json: { ...item.json, greeting: await ctx.param<string>("greeting", index) },
      idempotencyKey: ctx.idempotencyKey(index),
    }));
  },
} satisfies Node;
```

Install a local custom node with an absolute path (it is validated and copied into `~/.notch/custom-nodes/<name>/`):
```bash
notch nodes install /abs/path/to/my-node
notch nodes info myNode
```

Or install/update the official `notch-io/nodes` pack into `~/.notch/nodes/`:
```bash
notch nodes install
notch nodes update
```

---

## 2. Fetching Notch Nodes Directly via GitHub API

Notch intentionally omits a remote `github:` installer from the CLI to stay lean. You can inspect and fetch a node directly from GitHub using `curl` or `gh api` before registering it locally:

### Option A: Inspect `action.yaml` first via GitHub Contents API
```bash
# List files in a node repo (or subdirectory)
curl -fsSL https://api.github.com/repos/<owner>/<repo>/contents | jq -r '.[].name'

# Inspect action.yaml before downloading code
curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/action.yaml
```

### Option B: Download a standalone node repo and install locally
```bash
NODE_DIR="$HOME/.cache/my-node"
mkdir -p "$NODE_DIR/code"
curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/action.yaml -o "$NODE_DIR/action.yaml"
curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/code/index.ts -o "$NODE_DIR/code/index.ts"
curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/LICENSE -o "$NODE_DIR/LICENSE"

# Validate & install into ~/.notch/custom-nodes/
notch nodes install "$NODE_DIR"
```

### Option C: Inspect a single node folder in `notch-io/nodes` via GitHub Trees API
```bash
# List all files under nodes/<nodeName>/ in notch-io/nodes
gh api repos/notch-io/nodes/git/trees/main?recursive=1 \
  --jq '.tree[] | select(.path | startswith("nodes/<nodeName>/")) | .path'
```
