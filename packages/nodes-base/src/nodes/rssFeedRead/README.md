# rssFeedRead

Fetches an RSS 2.0 or Atom feed and emits each entry as a JSON item.

```yaml
nodes:
  - name: ReadFeed
    type: rssFeedRead
    params:
      url: https://news.ycombinator.com/rss
      limit: 10
```
