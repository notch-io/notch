# webhook

HTTP webhook trigger node supporting `none`, `header`, `bearer`, and `hmac` verification.

```yaml
nodes:
  - name: Hook
    type: webhook
    params:
      path: /hooks/events
      authType: bearer
      secret: my-secret
```
