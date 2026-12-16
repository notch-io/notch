# htmlExtract

Extracts text or attribute values from HTML using Bun's native `HTMLRewriter`.

```yaml
nodes:
  - name: ParseLinks
    type: htmlExtract
    params:
      html: "={{ $json.body }}"
      selector: a.storylink
      attribute: href
```
