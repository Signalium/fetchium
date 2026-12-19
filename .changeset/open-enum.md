---
'fetchium': minor
---

Add `t.openEnum(...values)` for response enums that can get new values. An unknown string is returned unchanged with a `log.warn` warning, and a wrong type fails as in `t.enum`. The field type is the known values plus `UnknownEnumValue`, so a `switch` needs a `default` branch. Query and mutation params accept only known values; use `isKnownEnumValue` to narrow a response value to the known values. New exports: `UnknownEnumValue`, `ExtractParamsType<T>` and `isKnownEnumValue`.
