---
'fetchium': minor
---

Add `QueryClient.reset()`, which empties the client for a new session (for example after a logout) and keeps it usable. It aborts in-flight queries, releases leases, and drops every query, mutation, entity and optimistic layer. Adapters and the store's records are kept. A mutation call started before the reset still resolves or rejects, but applies no effects, invalidations or optimistic rollbacks, so it can't write into the next session. A query promise from before never fetches again: it keeps its last value, or rejects.
