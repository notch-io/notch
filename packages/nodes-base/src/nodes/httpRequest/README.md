# httpRequest

Performs HTTP requests using Bun's native `fetch`, supporting JSON, text, and inline `IBinaryJson` responses.

```yaml
nodes:
  - name: FetchUser
    type: httpRequest
    params:
      url: "={{ 'https://api.example.com/users/' + $json.id }}"
      method: GET
```
