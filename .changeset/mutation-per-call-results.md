---
'fetchium': minor
---

Each mutation `run()` now settles with its own call's result instead of the latest call's, and a refused overlapping call no longer rejects the first caller. The task's `isPending` stays `true` until every call settles, then `value` and `error` follow the call that started last.
