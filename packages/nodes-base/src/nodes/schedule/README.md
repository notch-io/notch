# schedule

Recurring cron or interval trigger node.

```yaml
nodes:
  # Run every day at 09:00 local time
  - name: DailyMorning
    type: schedule
    params:
      cron: "0 9 * * *"

  # Or run on a fixed millisecond interval
  - name: Every5Minutes
    type: schedule
    params:
      intervalMs: 300000
      emitOnStart: true
```
