# if

Conditional router node with `true` and `false` output ports.

```yaml
nodes:
  - name: CheckStatus
    type: if
    params:
      condition: "={{ $json.status === 200 }}"
```
