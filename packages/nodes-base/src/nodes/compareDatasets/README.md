# compareDatasets

Compares `in0` (A) and `in1` (B) by `matchField` and routes items to `onlyInA`, `same`, `different`, and `onlyInB`.

```yaml
nodes:
  - name: DiffUsers
    type: compareDatasets
    params:
      matchField: id
```
