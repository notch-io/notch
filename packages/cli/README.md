# `@notch/cli`

Human-readable CLI and `127.0.0.1` loopback daemon for running, registering, and monitoring Notch workflows.

## Commands

```bash
# Run a workflow once (or isolate a single node with --node)
bun run src/index.ts run /abs/path/to/workflow.yaml

# Manage registered workflows in ~/.notch/registry.json
bun run src/index.ts add /abs/path/to/workflow.yaml
bun run src/index.ts remove <workflow-name-or-abs-path>

# Start the background daemon on 127.0.0.1
bun run src/index.ts serve --port 5679 --concurrency 10

# Inspect redacted workflow logs and available nodes
bun run src/index.ts logs <workflow-name-or-abs-log-path>
bun run src/index.ts nodes list
bun run src/index.ts nodes info httpRequest
bun run src/index.ts nodes add /abs/path/to/custom-node
```

## Secrets

Store credentials in `~/.notch/secrets.yaml` and reference them via `={{ $secrets.<service>.<key> }}`. All leaf secret values are automatically masked in `.log` files.
