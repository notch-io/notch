# `@notch/cli`

Headless CLI and `127.0.0.1` loopback daemon for running, registering, and monitoring Notch workflows.

## Commands

```bash
# Validate or run a workflow once (or start from a specific node with --from)
bun run src/index.ts validate /abs/path/to/workflow.yaml
bun run src/index.ts run /abs/path/to/workflow.yaml
bun run src/index.ts schema workflow

# Manage registered workflows in ~/.notch/registry.json and control the daemon
bun run src/index.ts workflow add /abs/path/to/workflow.yaml
bun run src/index.ts workflow remove <workflow-name-or-abs-path>
bun run src/index.ts workflow init --port 5679 --concurrency 10
bun run src/index.ts workflow status
bun run src/index.ts workflow stop

# Inspect redacted workflow logs, run journal, health, and manage nodes (~/.notch/nodes & ~/.notch/custom-nodes)
bun run src/index.ts logs <workflow-name-or-abs-log-path>
bun run src/index.ts runs
bun run src/index.ts doctor
bun run src/index.ts nodes install
bun run src/index.ts nodes install /abs/path/to/custom-node
bun run src/index.ts nodes types /abs/path/to/custom-node
bun run src/index.ts nodes update
bun run src/index.ts nodes uninstall
bun run src/index.ts nodes list
bun run src/index.ts nodes info httpRequest
```

## Secrets

Store credentials in `~/.notch/secrets.yaml` and reference them via `={{ $secrets.<service>.<key> }}`. Leaf secret values are automatically masked as `***REDACTED***` in `.jsonl` logs, console output, the run journal, and HTTP error responses.
