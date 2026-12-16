# filter

Filters incoming items into `kept` (port 0) and `discarded` (port 1).

```yaml
nodes:
  - name: OnlyPassed
    type: filter
    params:
      condition: "={{ $json.score >= 50 }}"
```
