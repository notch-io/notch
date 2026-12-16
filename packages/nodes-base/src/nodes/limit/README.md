# limit

Slices incoming items to at most `maxItems` from the start or end.

```yaml
nodes:
  - name: Top3
    type: limit
    params:
      maxItems: 3
      keep: firstItems
```
