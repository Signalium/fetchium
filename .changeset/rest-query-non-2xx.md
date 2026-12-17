---
'fetchium': minor
---

`RESTQuery` now rejects a non-2xx response with `RESTResponseError`, as `RESTMutation` does since 1.4.0 and as the error-handling guide documents. Before, a query whose `fetch` returned error responses instead of throwing resolved with the error body when it matched `result`, and cached it. `this.response` is still set, the previous value is kept, and `shouldRetry` gets the status. Queries whose `fetch` already threw are unaffected.
