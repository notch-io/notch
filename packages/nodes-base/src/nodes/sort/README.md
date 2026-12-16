# sort

Sorts incoming items by field or shuffles them randomly.

```yaml
nodes:
  - name: SortByScore
    type: sort
    params:
      type: field
      fieldName: score
      order: descending
```
