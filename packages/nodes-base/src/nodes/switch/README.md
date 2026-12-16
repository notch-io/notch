# switch

Multi-branch router with `case0`, `case1`, `case2`, and `fallback` output ports.

```yaml
nodes:
  - name: RouteEvent
    type: switch
    params:
      value: "={{ $json.type }}"
      cases: ["created", "updated", "deleted"]
```
