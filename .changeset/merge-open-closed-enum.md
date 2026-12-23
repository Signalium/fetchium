---
'fetchium': patch
---

Entity classes with the same typename can declare a field as `t.openEnum` in one class and `t.enum` in another. Fetchium now merges the field as open, with the values of all classes, and logs a development warning that names the typename and the field.

- Before, development builds threw. In production, the class registered first decided if mutation and stream events could set an unknown value.
- Enums inside arrays, records, results, unions, live values and nested objects merge the same way.
- Other incompatible field types still throw. This includes two `t.enum` definitions with different values when the enum is the field itself or a field of an object.
- Development builds no longer throw when two classes declare the same object inside an array, record or result.
