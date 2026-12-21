---
'fetchium': minor
---

Add `t.openEnum(...values)` for response enums that can get new values. An unknown value is returned unchanged and logged once per field. Params accept only known values. Use `isKnownEnumValue` to check a response value before you send it.

Generic code that types params as `ExtractType<T['params']>` no longer type-checks with `fetchQuery` or the hooks. Use the new `ExtractParamsType<T['params']>`.
