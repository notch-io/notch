# Authoring & Fetching Notch Nodes

## 1. Self-Contained Node Package Contract

Every built-in and community node uses this folder layout:

```text
my-node/
├── README.md        # Usage docs & copy-paste YAML example
├── LICENSE          # Apache-2.0 or MIT
├── action.yaml      # Declarative metadata, kind, ports, params, runs.main
└── code/
    └── index.ts     # Default-exported INodeType (zero Notch runtime imports required)
```

### Minimal `action.yaml`
```yaml
name: myNode
description: Short summary of what the node does.
kind: action # action | router | webhook | trigger
inputs:
  - main
outputs:
  - main
params:
  greeting:
    type: string
    required: true
runs:
  main: code/index.ts
```

### Minimal `code/index.ts`
```ts
export default {
  async execute() {
    const items = this.getInputData(0);
    return [
      items.map((item, idx) => ({
        json: {
          ...item.json,
          greeting: this.getNodeParameter("greeting", idx),
        },
        pairedItem: { item: idx },
      })),
    ];
  },
};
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
mkdir -p /tmp/my-node/code
curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/action.yaml -o /tmp/my-node/action.yaml
curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/code/index.ts -o /tmp/my-node/code/index.ts
curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/LICENSE -o /tmp/my-node/LICENSE

# Validate & install into ~/.notch/custom-nodes/
notch nodes install /tmp/my-node
```

### Option C: Inspect a single node folder in `notch-io/nodes` via GitHub Trees API
```bash
# List all files under nodes/<nodeName>/ in notch-io/nodes
gh api repos/notch-io/nodes/git/trees/main?recursive=1 \
  --jq '.tree[] | select(.path | startswith("nodes/<nodeName>/")) | .path'
```
