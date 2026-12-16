# executeWorkflow

Executes a modular local sub-workflow at an absolute `workflowPath`, enforcing cycle and depth limits.

```yaml
nodes:
  - name: RunSubflow
    type: executeWorkflow
    params:
      workflowPath: /abs/path/to/subflow.yaml
      mode: once
```
