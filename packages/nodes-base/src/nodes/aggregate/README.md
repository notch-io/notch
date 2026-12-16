# aggregate

Collects all incoming items into a single JSON array field.

```yaml
nodes:
  - name: Collect
    type: aggregate
    params:
      destinationFieldName: results
```
