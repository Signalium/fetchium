---
'fetchium': minor
---

A `TopicQuery` whose topic was fulfilled with `fulfillTopic` before it activated now has the value on its first read or render instead of resolving a tick later. The fulfilled data wins over the persistent store's value, and the query doesn't call `send()` for it. The topic subscription still starts right after activation. Rejected and pending topics are unchanged.
