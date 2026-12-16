# exec

Runs a local command via `Bun.spawn` with explicit `args`, optional absolute `cwd`, and `timeoutMs`.

```yaml
nodes:
  - name: Echo
    type: exec
    params:
      command: echo
      args: ["hello"]
```
