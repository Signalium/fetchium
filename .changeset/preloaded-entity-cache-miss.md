---
'fetchium': patch
---

Treat missing preloaded entities during cache hydration as a clean cache miss instead of throwing or silently dropping array items, and fix entity reference-count ordering on updates so switching from an indirect to a direct reference does not cascade-delete a still-referenced entity.
