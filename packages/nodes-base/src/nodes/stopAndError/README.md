# stopAndError

Explicitly halts execution with a structured error so `onWorkflowError` and `.log` alerts fire.

```yaml
nodes:
  - name: FailInvalid
    type: stopAndError
    params:
      errorMessage: "Missing required customer ID"
      errorCode: INVALID_INPUT
```
