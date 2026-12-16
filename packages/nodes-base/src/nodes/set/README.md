# set

Shapes and assigns JSON fields on incoming items.

```yaml
nodes:
  - name: Shape
    type: set
    params:
      keepOnlySet: true
      values:
        id: "={{ $json.id }}"
        source: notch
```
