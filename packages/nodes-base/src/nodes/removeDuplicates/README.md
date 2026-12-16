# removeDuplicates

Deduplicates items within the current batch or across executions using an absolute `stateFile`.

```yaml
nodes:
  - name: DedupeNews
    type: removeDuplicates
    params:
      operation: previousExecutions
      compareField: link
      stateFile: /tmp/notch-seen-news.json
```
