---
'fetchium': minor
---

Add `QueryClient.peek(QueryClass, params)`, a synchronous read of a query's cached data for code outside a render, such as a tap handler drawing a placeholder or deciding whether to prefetch. It returns `{ value, updatedAt, isStale }` from memory or a synchronous store, or `undefined`, and never fetches, subscribes or activates the query. A miss creates no query instance. A persisted hit is collected after its `gcTime` unless a reader mounts, and a reader that mounts reuses it without loading the store again. With an asynchronous store it returns `undefined`.
