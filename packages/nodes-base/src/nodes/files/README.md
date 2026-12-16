# files

Reads and writes local files as JSON, text, or inline `IBinaryJson`, enforcing `path.isAbsolute()`.

```yaml
nodes:
  - name: SaveReport
    type: files
    params:
      operation: write
      filePath: /tmp/notch-report.json
      data: "={{ $json }}"
```
