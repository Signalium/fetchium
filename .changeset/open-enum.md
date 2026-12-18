---
'fetchium': minor
---

Add `t.openEnum(...values)` for response enums that may gain values. An unknown string is returned unchanged and reported through `log.warn`, instead of failing the parse like `t.enum`. A value of the wrong type is handled like `t.enum`. The field type is the known values plus the exported `Open` brand, so editors still suggest known values and a `switch` needs a `default` branch. Query and mutation params remove `Open` through the new exported `Closed<T>` type, so only known values can be sent; params types without open enums are unchanged.
