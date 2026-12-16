# code

Runs custom JavaScript inside an isolated `Bun.spawn()` subprocess guarded by `timeoutMs`.

```yaml
nodes:
  - name: Transform
    type: code
    params:
      timeoutMs: 3000
      jsCode: "return items.map(i => ({ json: { doubled: i.json.n * 2 } }));"
```
