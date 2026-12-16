# respondToWebhook

Sends a custom HTTP response back to a `webhook` node configured with `responseMode: responseNode`.

```yaml
nodes:
  - name: Reply
    type: respondToWebhook
    params:
      respondWith: json
      responseCode: 200
      responseBody:
        ok: true
        id: "={{ $json.id }}"
```
