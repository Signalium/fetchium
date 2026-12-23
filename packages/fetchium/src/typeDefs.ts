import {
  APITypes,
  ARRAY_KEY,
  ComplexTypeDef,
  EntityConfig,
  EntityDef,
  EntityMethods,
  ExtractType,
  InternalTypeDef,
  InternalObjectShape,
  LiveArrayOptions,
  LiveFieldConfig,
  LiveValueOptions,
  Mask,
  ObjectDef,
  UnknownEnumValue,
  RECORD_KEY,
  TypeDef,
  UnionDef,
  UnionTypeDefs,
} from './types.js';
import { Prettify } from './type-utils.js';
import { hashValue, registerCustomHash } from 'signalium/utils';
import type { Notifier } from 'signalium';
import type { WarnFn } from './proxy.js';

const entries = Object.entries;
const isArray = Array.isArray;
const keys = Object.keys;

let assertFieldTypesCompatible: (typename: string, field: string, a: unknown, b: unknown) => void = () => {};

if (IS_DEV) {
  const SHIFT = 16;

  const setsEqual = (a: Set<unknown>, b: Set<unknown>): boolean => {
    if (a.size !== b.size) return false;
    for (const v of a) {
      if (!b.has(v)) return false;
    }
    return true;
  };

  // Whether one definition has a variant tag where the other has an open enum, at any depth.
  const variantTagConflictsWithOpenEnum = (a: unknown, b: unknown, visited: Map<object, Set<object>>): boolean => {
    if (a === b) return false;
    if (a instanceof Set && b instanceof Set) {
      return (
        (a instanceof VariantSet && b instanceof OpenEnumSet) || (a instanceof OpenEnumSet && b instanceof VariantSet)
      );
    }
    if (a instanceof VariantGroup && b instanceof VariantGroup)
      return anyChildVariantTagConflicts(a.defs, b.defs, visited);
    if (!(a instanceof ValidatorDef) || !(b instanceof ValidatorDef)) return false;
    // Track pairs: one def can be compared with several others, and entities can reference themselves.
    let seen = visited.get(a);
    if (seen === undefined) visited.set(a, (seen = new Set()));
    if (seen.has(b)) return false;
    seen.add(b);
    const aLiveValue = a._liveConfig?.valueType;
    const bLiveValue = b._liveConfig?.valueType;
    if (
      aLiveValue !== undefined &&
      bLiveValue !== undefined &&
      variantTagConflictsWithOpenEnum(aLiveValue, bLiveValue, visited)
    ) {
      return true;
    }
    if (isFieldMap(a.shape) && isFieldMap(b.shape)) return anyChildVariantTagConflicts(a.shape, b.shape, visited);
    return variantTagConflictsWithOpenEnum(a.shape, b.shape, visited);
  };

  // A union keeps its array and record members under symbol keys, which `Object.keys` skips.
  const anyChildVariantTagConflicts = (
    a: Record<string | symbol, unknown>,
    b: Record<string | symbol, unknown>,
    visited: Map<object, Set<object>>,
  ): boolean => {
    for (const key of Reflect.ownKeys(a)) {
      if (key in b && variantTagConflictsWithOpenEnum(a[key], b[key], visited)) return true;
    }
    return false;
  };

  const fieldTypesCompatible = (a: unknown, b: unknown): boolean => {
    if (a === b) return true;
    if (typeof a !== typeof b) return false;

    if (typeof a === 'number') {
      const bNum = b as number;
      if ((a & 0xffff) !== (bNum & 0xffff)) return false;
      const aFormat = a >> SHIFT;
      const bFormat = bNum >> SHIFT;
      if (aFormat !== 0 && bFormat !== 0 && aFormat !== bFormat) return false;
      return true;
    }

    if (typeof a === 'string') return a === b;

    if (a instanceof Set && b instanceof Set) {
      const aIsOpen = a instanceof OpenEnumSet;
      const bIsOpen = b instanceof OpenEnumSet;
      // An open and a closed enum merge as open with the values of both.
      if (aIsOpen !== bIsOpen) return true;
      // `a` is the merged definition, which holds every value when it is open.
      if (aIsOpen) return [...b].every(v => a.has(v));
      return setsEqual(a, b);
    }

    // Union shape entries: every union owns fresh VariantGroups, so compare
    // structurally rather than by reference.
    if (a instanceof VariantGroup && b instanceof VariantGroup) {
      if (a.variantField !== b.variantField) return false;
      const aKeys = Object.keys(a.defs);
      const bKeys = Object.keys(b.defs);
      if (aKeys.length !== bKeys.length) return false;
      for (const key of aKeys) {
        const bDef = b.defs[key];
        if (bDef === undefined || !fieldTypesCompatible(a.defs[key], bDef)) return false;
      }
      return true;
    }

    if (a instanceof ValidatorDef && b instanceof ValidatorDef) {
      const aMask = a.mask as number;
      const bMask = b.mask as number;
      if ((aMask & 0xffff) !== (bMask & 0xffff)) return false;
      const aFormat = aMask >> SHIFT;
      const bFormat = bMask >> SHIFT;
      if (aFormat !== 0 && bFormat !== 0 && aFormat !== bFormat) return false;

      if (a.shape === b.shape) return true;

      if (
        a.shape !== undefined &&
        b.shape !== undefined &&
        typeof a.shape === 'object' &&
        typeof b.shape === 'object'
      ) {
        const aShape = a.shape as Record<string, unknown>;
        const bShape = b.shape as Record<string, unknown>;
        for (const key of Object.keys(aShape)) {
          if (key in bShape && !fieldTypesCompatible(aShape[key], bShape[key])) return false;
        }
        for (const key of Object.keys(bShape)) {
          if (key in aShape && !fieldTypesCompatible(aShape[key], bShape[key])) return false;
        }
      }

      return true;
    }

    // Compares field maps, such as the shape of an array element, on the fields both have.
    if (isFieldMap(a) && isFieldMap(b)) {
      for (const key of Object.keys(a)) {
        if (key in b && !fieldTypesCompatible(a[key], b[key])) return false;
      }
      return true;
    }

    return false;
  };

  assertFieldTypesCompatible = (typename: string, field: string, a: unknown, b: unknown) => {
    if (!fieldTypesCompatible(a, b) || variantTagConflictsWithOpenEnum(a, b, new Map())) {
      throw new Error(
        `[fetchium] Entity typename '${typename}' has incompatible type for field '${field}' across different entity definitions`,
      );
    }
  };
}

const isFieldMap = (shape: unknown): shape is Record<string | symbol, unknown> =>
  typeof shape === 'object' && shape !== null && !(shape instanceof Set) && !(shape instanceof ValidatorDef);

/**
 * Returns `a` with each enum open, with the values of both, where either side is open.
 * Calls `onClosedEnumOpened` when it opens a closed enum of `a`.
 * Leaves entity references as they are, because each typename merges separately.
 */
function mergeOpenEnums(a: unknown, b: unknown, onClosedEnumOpened?: () => void): unknown {
  if (a === b) return a;

  if (a instanceof Set && b instanceof Set) {
    if (a instanceof VariantSet || b instanceof VariantSet) return a;
    const aIsOpen = a instanceof OpenEnumSet;
    if (!aIsOpen && !(b instanceof OpenEnumSet)) return a;
    if (aIsOpen && [...b].every(v => a.has(v))) return a;
    if (!aIsOpen) onClosedEnumOpened?.();
    return new OpenEnumSet([...a, ...b]);
  }

  if (a instanceof VariantGroup && b instanceof VariantGroup) {
    const defs = mergeOpenEnumsByKey(a.defs, b.defs, onClosedEnumOpened);
    if (defs === a.defs) return a;
    const group = new VariantGroup(a.variantField);
    Object.assign(group.defs, defs);
    return group;
  }

  if (!(a instanceof ValidatorDef) || !(b instanceof ValidatorDef)) return a;
  if ((a.mask & Mask.ENTITY) !== 0 || (b.mask & Mask.ENTITY) !== 0) return a;

  const values =
    a.values !== undefined && b.values !== undefined
      ? (mergeOpenEnums(a.values, b.values, onClosedEnumOpened) as typeof a.values)
      : a.values;
  const shape =
    isFieldMap(a.shape) && isFieldMap(b.shape)
      ? mergeOpenEnumsByKey(a.shape, b.shape, onClosedEnumOpened)
      : a.shape !== undefined && b.shape !== undefined
        ? mergeOpenEnums(a.shape, b.shape, onClosedEnumOpened)
        : a.shape;

  let liveConfig = a._liveConfig;
  const aLiveValue = liveConfig?.valueType;
  const bLiveValue = b._liveConfig?.valueType;
  if (liveConfig !== undefined && aLiveValue !== undefined && bLiveValue !== undefined) {
    const valueType = mergeOpenEnums(aLiveValue, bLiveValue, onClosedEnumOpened) as InternalTypeDef;
    if (valueType !== aLiveValue) {
      liveConfig = new LiveFieldConfig(
        liveConfig.type,
        liveConfig.entityDefs,
        liveConfig.constraintFieldRefs,
        liveConfig.sort,
        valueType,
        liveConfig.onCreate,
        liveConfig.onUpdate,
        liveConfig.onDelete,
      );
    }
  }

  if (values === a.values && shape === a.shape && liveConfig === a._liveConfig) return a;

  const merged = ValidatorDef.cloneWith(a, 0 as Mask);
  merged.values = values;
  merged.shape = shape as typeof a.shape;
  merged._liveConfig = liveConfig;
  return merged;
}

/** Merges open enums key by key, including the symbol keys that hold union array and record members. */
function mergeOpenEnumsByKey<T extends Record<string | symbol, unknown>>(
  a: T,
  b: Record<string | symbol, unknown>,
  onClosedEnumOpened: (() => void) | undefined,
): T {
  let merged: T | undefined;
  for (const key of Reflect.ownKeys(a)) {
    if (!(key in b)) continue;
    const value = mergeOpenEnums(a[key], b[key], onClosedEnumOpened);
    if (value === a[key]) continue;
    if (merged === undefined) {
      merged = Object.create(Object.getPrototypeOf(a)) as T;
      for (const k of Reflect.ownKeys(a)) (merged as Record<string | symbol, unknown>)[k] = a[k];
    }
    (merged as Record<string | symbol, unknown>)[key] = value;
  }
  return merged ?? a;
}

function makeOptional(fieldDef: unknown): unknown {
  if (typeof fieldDef === 'number') {
    return fieldDef | Mask.UNDEFINED;
  }
  if (fieldDef instanceof ValidatorDef) {
    if ((fieldDef.mask & Mask.UNDEFINED) !== 0) return fieldDef;
    return ValidatorDef.cloneWith(fieldDef, Mask.UNDEFINED);
  }
  return fieldDef;
}

function isPlainObjectDef(fieldDef: unknown): fieldDef is ValidatorDef<any> {
  return (
    fieldDef instanceof ValidatorDef &&
    (fieldDef.mask & Mask.OBJECT) !== 0 &&
    (fieldDef.mask & (Mask.ENTITY | Mask.ARRAY | Mask.UNION | Mask.RECORD | Mask.LIVE)) === 0
  );
}

function mergeObjectShapes(
  shapes: (Record<string, unknown> | undefined)[],
  count: number,
  typename: string,
  warn: WarnFn | undefined,
  variantField?: string,
  pathPrefix = '',
): Record<string, unknown> {
  const allKeys = new Set<string>();
  for (const shape of shapes) {
    if (shape !== undefined) {
      for (const key of Object.keys(shape)) {
        allKeys.add(key);
      }
    }
  }

  const merged: Record<string, unknown> = {};

  for (const key of allKeys) {
    // The variant field intentionally differs across defs (one literal per
    // variant), so merge it to the union of the values instead of asserting
    // field-type compatibility.
    if (key === variantField) {
      let allSets = true;
      let variantPresent = 0;
      for (const shape of shapes) {
        const fieldDef = shape?.[key];
        if (fieldDef === undefined) continue;
        variantPresent++;
        if (!(fieldDef instanceof Set) || fieldDef instanceof OpenEnumSet) allSets = false;
      }

      if (allSets && variantPresent > 0) {
        const values = new Set<string | boolean | number>();
        for (const shape of shapes) {
          const fieldDef = shape?.[key];
          if (fieldDef instanceof Set) {
            for (const v of fieldDef) values.add(v as string | boolean | number);
          }
        }
        merged[key] =
          variantPresent < count ? new ValidatorDef(Mask.UNDEFINED, undefined, values) : (values as unknown);
        continue;
      }
    }

    const presentDefs: unknown[] = [];
    const nestedShapes: (Record<string, unknown> | undefined)[] = [];
    let allPlainObjects = true;
    const path = pathPrefix + key;

    for (const shape of shapes) {
      const fieldDef = shape?.[key];
      if (fieldDef !== undefined) {
        presentDefs.push(fieldDef);
        if (isPlainObjectDef(fieldDef)) {
          nestedShapes.push(fieldDef.shape as Record<string, unknown>);
        } else {
          allPlainObjects = false;
          nestedShapes.push(undefined);
        }
      } else {
        allPlainObjects = false;
        nestedShapes.push(undefined);
      }
    }

    const presentCount = presentDefs.length;
    if (allPlainObjects && presentCount > 0) {
      const innerMerged = mergeObjectShapes(nestedShapes, count, typename, warn, undefined, `${path}.`);
      const newDef = new ValidatorDef(Mask.OBJECT, innerMerged as any);
      merged[key] = presentCount < count ? makeOptional(newDef) : newDef;
    } else {
      const firstDef = presentDefs[0];
      // The first pass opens each enum that any definition has open.
      // The second pass then adds the values of all definitions, in any order.
      let mergedDef = firstDef;
      for (const fieldDef of presentDefs) mergedDef = mergeOpenEnums(mergedDef, fieldDef);
      for (const fieldDef of presentDefs) mergedDef = mergeOpenEnums(mergedDef, fieldDef);

      if (IS_DEV) {
        for (const fieldDef of presentDefs) {
          if (fieldDef !== firstDef && !isPlainObjectDef(fieldDef)) {
            assertFieldTypesCompatible(typename, key, mergedDef, fieldDef);
          }
        }
        let closedEnumOpened = false;
        for (const fieldDef of presentDefs) mergeOpenEnums(fieldDef, mergedDef, () => (closedEnumOpened = true));
        if (closedEnumOpened) {
          warn?.(
            `[fetchium] Entity typename '${typename}' declares field '${path}' as an open enum in one entity definition and a closed enum in another. Fetchium merges it as open.`,
            { typename, field: path },
          );
        }
      }
      merged[key] = presentCount < count ? makeOptional(mergedDef) : mergedDef;
    }
  }

  return merged;
}

export class ValidatorDef<T> {
  public mask: Mask;
  public shape: InternalTypeDef | InternalObjectShape | UnionTypeDefs | ComplexTypeDef[] | undefined;
  public typenameField: string | undefined = undefined;
  public typenameValue: string | undefined = undefined;
  public variantField: string | undefined = undefined;
  public variantValue: string | undefined = undefined;
  public idField: string | symbol | undefined = undefined;
  public values: Set<string | boolean | number> | undefined = undefined;

  /**
   * Methods object for entity definitions.
   * Shared across all proxies, but each proxy binds its own reactive method wrappers.
   */
  public _methods: EntityMethods | undefined = undefined;

  /**
   * Entity configuration including stream options.
   */
  public _entityConfig: EntityConfig | undefined = undefined;

  /**
   * The original Entity class for this definition.
   * Used by createEntityProxy to set the proxy prototype so `instanceof` works.
   */
  public _entityClass: (new () => any) | undefined = undefined;

  /**
   * Entity cache options (e.g. gcTime for in-memory eviction).
   */
  public _entityCache: { gcTime?: number } | undefined = undefined;

  /**
   * Live data configuration (shared by LiveArray and LiveValue).
   */
  public _liveConfig: LiveFieldConfig | undefined = undefined;

  constructor(
    mask: Mask,
    shape: InternalTypeDef | InternalObjectShape | UnionTypeDefs | ComplexTypeDef[] | undefined,
    values?: Set<string | boolean | number>,
    typenameField?: string,
    typenameValue?: string,
    idField?: string | symbol,
  ) {
    this.mask = mask;
    this.shape = shape;
    this.values = values;
    this.typenameField = typenameField;
    this.typenameValue = typenameValue;
    this.idField = idField;
  }

  /** In development, `warn` gets each field that is an open enum in one definition and a closed enum in another. */
  static merge(defs: ValidatorDef<any>[], warn?: WarnFn): ValidatorDef<any> {
    if (defs.length === 1) return defs[0];

    const count = defs.length;
    const shapes = defs.map(d => d.shape as Record<string, unknown> | undefined);
    const typename = defs[0].typenameValue ?? '(unknown)';

    let variantField: string | undefined;

    for (const def of defs) {
      if (variantField === undefined) {
        variantField = def.variantField;
      } else if (def.variantField !== undefined && def.variantField !== variantField) {
        throw new Error(
          `[fetchium] Entity typename '${def.typenameValue}' has conflicting variant fields: '${variantField}' vs '${def.variantField}'`,
        );
      }
    }

    const mergedShape = mergeObjectShapes(shapes, count, typename, warn, variantField);

    let idField: string | symbol | undefined;
    let typenameField: string | undefined;
    let typenameValue: string | undefined;

    for (const def of defs) {
      if (idField === undefined && def.idField !== undefined) {
        idField = def.idField;
      } else if (idField !== undefined && def.idField !== undefined && def.idField !== idField) {
        throw new Error(
          `[fetchium] Entity typename '${def.typenameValue}' has conflicting id fields: '${String(idField)}' vs '${String(def.idField)}'`,
        );
      }

      if (typenameField === undefined) typenameField = def.typenameField;
      if (typenameValue === undefined) typenameValue = def.typenameValue;
    }

    const merged = new ValidatorDef(
      Mask.ENTITY | Mask.OBJECT,
      mergedShape as any,
      undefined,
      typenameField,
      typenameValue,
      idField,
    );
    // The merged def spans all variants, so it carries the field but no value.
    merged.variantField = variantField;
    return merged;
  }

  static cloneWith(def: ValidatorDef<any>, mask: Mask): ValidatorDef<any> {
    const newDef = new ValidatorDef(
      mask | def.mask,
      def.shape,
      def.values,
      def.typenameField,
      def.typenameValue,
      def.idField,
    );
    newDef.variantField = def.variantField;
    newDef.variantValue = def.variantValue;
    newDef._methods = def._methods;
    newDef._entityConfig = def._entityConfig;
    newDef._entityClass = def._entityClass;
    newDef._entityCache = def._entityCache;
    newDef._liveConfig = def._liveConfig;
    return newDef;
  }
}

// -----------------------------------------------------------------------------
// Case-Insensitive Enum Set
// -----------------------------------------------------------------------------

/**
 * A Set-like class for enum values that matches string values case-insensitively.
 * Non-string values (numbers, booleans) are matched exactly.
 * Returns the canonical (originally defined) casing when a match is found.
 */
export class CaseInsensitiveSet<T extends string | boolean | number> extends Set<T> {
  private readonly lowercaseMap: Map<string, T>; // lowercase -> canonical (strings only)

  constructor(values: readonly T[]) {
    super(values);

    this.lowercaseMap = new Map<string, T>();

    for (const value of values) {
      if (typeof value === 'string') {
        const lowercase = value.toLowerCase();
        const existing = this.lowercaseMap.get(lowercase);

        if (existing !== undefined) {
          throw new Error(
            `Case-insensitive enum cannot have multiple values with the same lowercase form: '${existing}' and '${value}' both become '${lowercase}'`,
          );
        }

        this.lowercaseMap.set(lowercase, value);
      }
    }
  }

  /**
   * Check if a value exists in the set (case-insensitively for strings).
   * Used for backwards compatibility with Set-based checks.
   */
  has(value: unknown): boolean {
    return this.get(value) !== undefined;
  }

  /**
   * Get the canonical value for a given input.
   * For strings, performs case-insensitive lookup and returns the canonical casing.
   * For numbers/booleans, performs exact match.
   * Returns undefined if no match is found.
   */
  get(value: unknown): T | undefined {
    if (typeof value === 'string') {
      return this.lowercaseMap.get(value.toLowerCase());
    }

    if (super.has(value as T)) {
      return value as T;
    }

    return undefined;
  }
}

const CASE_INSENSITIVE_SET_SEED = 0x43494553;

registerCustomHash(CaseInsensitiveSet, set => {
  let sum = CASE_INSENSITIVE_SET_SEED;
  for (const value of set) {
    sum += hashValue(value);
  }
  return sum >>> 0;
});

// -----------------------------------------------------------------------------
// Open Enum Set
// -----------------------------------------------------------------------------

/** Values of a `t.openEnum`. Parsing keeps unknown strings and warns. */
export class OpenEnumSet extends Set<string | boolean | number> {}

const OPEN_ENUM_SET_SEED = 0x4f50454e;

registerCustomHash(OpenEnumSet, set => {
  let sum = OPEN_ENUM_SET_SEED;
  for (const value of set) {
    sum += hashValue(value);
  }
  return sum >>> 0;
});

// -----------------------------------------------------------------------------
// Variants
// -----------------------------------------------------------------------------

/**
 * A single-value Set marking its field as the owning type's variant tag.
 * Validates exactly like `t.const(value)`; additionally records the
 * (field, value) pair on the def so unions can dispatch on it when several
 * members share a typename. Unlike the typename, the variant is not part of
 * entity identity.
 */
export class VariantSet<T extends string> extends Set<T> {
  readonly value: T;

  constructor(value: T) {
    super([value]);
    this.value = value;
  }
}

const VARIANT_SET_SEED = 0x56415254;

registerCustomHash(VariantSet, set => (VARIANT_SET_SEED + hashValue(set.value)) >>> 0);

/**
 * Union shape entry for members that share a typename: a second-level
 * dispatch table keyed by each member's variant value.
 */
export class VariantGroup {
  readonly variantField: string;
  readonly defs: Record<string, ObjectDef | EntityDef> = Object.create(null);

  constructor(variantField: string) {
    this.variantField = variantField;
  }
}

// -----------------------------------------------------------------------------
// Complex Type Definitions
// -----------------------------------------------------------------------------

function defineWrapperType(mask: Mask, shape: InternalTypeDef): ValidatorDef<any> {
  return new ValidatorDef(mask, shape);
}

export function defineArray<T extends TypeDef>(shape: T): TypeDef<ExtractType<T>[]> {
  return defineWrapperType(Mask.ARRAY, shape as unknown as InternalTypeDef) as unknown as TypeDef<ExtractType<T>[]>;
}

export function defineRecord<T extends TypeDef>(shape: T): TypeDef<Record<string, ExtractType<T>>> {
  return defineWrapperType(Mask.RECORD | Mask.OBJECT, shape as unknown as InternalTypeDef) as unknown as TypeDef<
    Record<string, ExtractType<T>>
  >;
}

export function defineParseResult<T extends TypeDef>(
  innerType: T,
): TypeDef<import('./types.js').ParseResult<ExtractType<T>>> {
  return defineWrapperType(Mask.PARSE_RESULT, innerType as unknown as InternalTypeDef) as unknown as TypeDef<
    import('./types.js').ParseResult<ExtractType<T>>
  >;
}

function defineObjectOrEntity(baseMask: Mask, shape: InternalObjectShape): ValidatorDef<any> {
  let mask = baseMask;
  let idField: string | undefined = undefined;
  let typenameField: string | undefined = undefined;
  let typenameValue: string | undefined = undefined;
  let variantField: string | undefined = undefined;
  let variantValue: string | undefined = undefined;

  for (const [key, value] of entries(shape)) {
    switch (typeof value) {
      case 'number':
        if ((value & Mask.ID) !== 0) {
          if (idField !== undefined) {
            throw new Error(`Duplicate id field: ${key}`);
          }

          idField = key;
        }
        break;
      case 'string':
        if (typenameField !== undefined && typenameField !== key) {
          throw new Error(`Duplicate typename field: ${key}`);
        }

        typenameField = key;
        typenameValue = value;
        break;
      case 'object':
        if (value instanceof VariantSet) {
          if (variantField !== undefined) {
            throw new Error(`Duplicate variant field: ${key}`);
          }

          variantField = key;
          variantValue = value.value;
          break;
        }

        if (value instanceof CaseInsensitiveSet || value instanceof Set) {
          break;
        }

        if (value.mask & Mask.LIVE) {
          mask |= Mask.LIVE;
        }
        break;
    }
  }

  const def = new ValidatorDef(mask, shape, undefined, typenameField, typenameValue, idField);
  def.variantField = variantField;
  def.variantValue = variantValue;
  return def;
}

export function defineObject<T extends Record<string, TypeDef>>(shape: T): TypeDef<ExtractType<T>> {
  return defineObjectOrEntity(Mask.OBJECT, shape as unknown as InternalObjectShape) as unknown as TypeDef<
    ExtractType<T>
  >;
}

function duplicateTypenameError(typename: string): Error {
  return new Error(
    `Duplicate typename value '${typename}' in union. Union members must be unique by typename, or by (typename, variant) when members sharing a typename declare a t.variant(...) field`,
  );
}

/**
 * Add one variant def under `typename`, creating or extending its
 * VariantGroup. The group is always owned by `unionShape` (never a caller's),
 * so nested unions can be merged without aliasing.
 */
function addVariantDefToUnion(
  unionShape: UnionTypeDefs,
  typename: string,
  variantField: string,
  variantValue: string,
  def: ObjectDef | EntityDef,
): void {
  const existing = unionShape[typename];

  if (existing === undefined) {
    const group = new VariantGroup(variantField);
    group.defs[variantValue] = def;
    unionShape[typename] = group;
  } else if (existing instanceof VariantGroup) {
    if (existing.variantField !== variantField) {
      throw new Error(
        `Union variant field conflict: typename '${typename}' has variants keyed on '${existing.variantField}' and '${variantField}'`,
      );
    }

    const duplicate = existing.defs[variantValue];
    if (duplicate !== undefined && duplicate !== def) {
      throw new Error(`Duplicate variant value '${variantValue}' for typename '${typename}' in union`);
    }

    existing.defs[variantValue] = def;
  } else {
    throw duplicateTypenameError(typename);
  }
}

function addDefToUnion(
  def: ComplexTypeDef,
  unionShape: UnionTypeDefs,
  unionTypenameField: string | undefined,
): string | undefined {
  const nestedMask = def.mask;

  if ((nestedMask & Mask.UNION) !== 0) {
    const nestedUnion = def as UnionDef;

    if (nestedUnion.typenameField !== undefined) {
      if (unionTypenameField !== undefined && unionTypenameField !== nestedUnion.typenameField) {
        throw new Error(
          `Union typename field conflict: Cannot merge unions with different typename fields ('${unionTypenameField}' vs '${nestedUnion.typenameField}')`,
        );
      }
      unionTypenameField = nestedUnion.typenameField;
    }

    const nestedShape = nestedUnion.shape;

    if (nestedShape !== undefined) {
      for (const key of [...keys(nestedShape), ARRAY_KEY, RECORD_KEY] as const) {
        const value = nestedShape[key];
        if (value === undefined) continue;

        if (value instanceof VariantGroup) {
          for (const variantKey of keys(value.defs)) {
            addVariantDefToUnion(unionShape, key as string, value.variantField, variantKey, value.defs[variantKey]);
          }
          continue;
        }

        const existing = unionShape[key];

        if (existing !== undefined && existing !== value) {
          throw new Error(
            `Union merge conflict: Duplicate typename value '${String(key)}' found when merging nested unions`,
          );
        }

        unionShape[key] = value as any;
      }
    }
  } else if ((nestedMask & Mask.ARRAY) !== 0) {
    if (unionShape[ARRAY_KEY] !== undefined) {
      throw new Error('Array shape already defined');
    }

    unionShape[ARRAY_KEY] = def.shape as InternalTypeDef;
  } else if ((nestedMask & Mask.RECORD) !== 0) {
    if (unionShape[RECORD_KEY] !== undefined) {
      throw new Error('Record shape already defined');
    }

    unionShape[RECORD_KEY] = def.shape as InternalTypeDef;
  } else {
    const typenameField = (def as ObjectDef).typenameField;
    const typename = (def as ObjectDef).typenameValue;

    if (typename === undefined) {
      throw new Error(
        'Object definitions must have a typename to be in a union with other objects, records, or arrays',
      );
    }

    if (unionTypenameField !== undefined && typenameField !== unionTypenameField) {
      throw new Error('Object definitions must have the same typename field to be in the same union');
    }

    unionTypenameField = typenameField;

    const variantValue = (def as ObjectDef).variantValue;

    if (variantValue !== undefined) {
      addVariantDefToUnion(unionShape, typename, (def as ObjectDef).variantField!, variantValue, def as ObjectDef);
    } else {
      const existing = unionShape[typename];

      if (existing !== undefined && existing !== def) {
        throw duplicateTypenameError(typename);
      }

      unionShape[typename] = def as ObjectDef;
    }
  }

  return unionTypenameField;
}

function mergeUnionValues(
  values: Set<string | boolean | number> | undefined,
  added: Set<string | boolean | number>,
): Set<string | boolean | number> {
  if (values === undefined) {
    return added instanceof OpenEnumSet ? new OpenEnumSet(added) : new Set(added);
  }
  if (added instanceof OpenEnumSet && !(values instanceof OpenEnumSet)) {
    values = new OpenEnumSet(values);
  }
  for (const val of added) {
    values.add(val);
  }
  return values;
}

function defineUnion<T extends readonly TypeDef[]>(...types: T): TypeDef<ExtractType<T[number]>> {
  type R = TypeDef<ExtractType<T[number]>>;
  const internalTypes = types as unknown as readonly InternalTypeDef[];

  let mask = 0;
  let defCount = 0;
  let firstDef: ComplexTypeDef | undefined;
  let values: Set<string | boolean | number> | undefined;
  let unionShape: UnionTypeDefs | undefined;
  let unionTypenameField: string | undefined;
  let defMask = 0;

  for (const type of internalTypes) {
    if (typeof type === 'number') {
      mask |= type;
      continue;
    }

    if (type instanceof Set) {
      values = mergeUnionValues(values, type);
      continue;
    }

    defCount++;
    defMask |= type.mask;

    // Keep the open enum values of a nested union.
    const nestedValues = (type as ValidatorDef<any>).values;
    if (nestedValues instanceof OpenEnumSet) {
      values = mergeUnionValues(values, nestedValues);
    }

    if (defCount === 1) {
      firstDef = type;
      continue;
    }

    if (defCount === 2) {
      unionShape = Object.create(null);
      unionTypenameField = addDefToUnion(firstDef!, unionShape!, unionTypenameField);
    }

    unionTypenameField = addDefToUnion(type, unionShape!, unionTypenameField);
  }

  if (defCount === 0) {
    if (values === undefined) {
      return mask as unknown as R;
    }

    if (mask === 0) {
      return values as unknown as R;
    }

    return new ValidatorDef(mask | Mask.UNION, undefined, values) as unknown as R;
  }

  if (defCount === 1) {
    return ValidatorDef.cloneWith(firstDef as ValidatorDef<any>, mask) as unknown as R;
  }

  const finalMask = mask | defMask | Mask.UNION;
  return new ValidatorDef(finalMask, unionShape!, values, unionTypenameField) as unknown as R;
}

function defineWithMask(type: TypeDef, mask: Mask, cache: WeakMap<ValidatorDef<any>, ValidatorDef<any>>): TypeDef {
  const t = type as unknown as InternalTypeDef;

  if (typeof t === 'number') {
    return (t | mask) as unknown as TypeDef;
  }

  if (t instanceof Set) {
    return defineUnion(type, mask as unknown as TypeDef);
  }

  let cached = cache.get(t as ValidatorDef<any>);
  if (cached === undefined) {
    cached = ValidatorDef.cloneWith(t as ValidatorDef<any>, mask);
    cache.set(t as ValidatorDef<any>, cached);
  }
  return cached as unknown as TypeDef;
}

const optionalCache = new WeakMap<ValidatorDef<any>, ValidatorDef<any>>();
const nullableCache = new WeakMap<ValidatorDef<any>, ValidatorDef<any>>();
const nullishCache = new WeakMap<ValidatorDef<any>, ValidatorDef<any>>();

function defineNullish<T extends TypeDef>(type: T): TypeDef<ExtractType<T> | undefined | null> {
  return defineWithMask(type, Mask.UNDEFINED | Mask.NULL, nullishCache) as TypeDef<ExtractType<T> | undefined | null>;
}

function defineOptional<T extends TypeDef>(type: T): TypeDef<ExtractType<T> | undefined> {
  return defineWithMask(type, Mask.UNDEFINED, optionalCache) as TypeDef<ExtractType<T> | undefined>;
}

function defineNullable<T extends TypeDef>(type: T): TypeDef<ExtractType<T> | null> {
  return defineWithMask(type, Mask.NULL, nullableCache) as TypeDef<ExtractType<T> | null>;
}

// -----------------------------------------------------------------------------
// Marker Functions
// -----------------------------------------------------------------------------

function defineTypename<T extends string>(value: T): TypeDef<T> {
  return value as unknown as TypeDef<T>;
}

function defineVariant<T extends string>(value: T): TypeDef<T> {
  return new VariantSet(value) as unknown as TypeDef<T>;
}

function defineConst<T extends string | boolean | number>(value: T): TypeDef<T> {
  return new Set([value]) as unknown as TypeDef<T>;
}

const defineEnum = (<T extends readonly (string | boolean | number)[]>(...values: T): TypeDef<T[number]> => {
  return new Set(values as unknown as T[number][]) as unknown as TypeDef<T[number]>;
}) as unknown as APITypes['enum'];

(defineEnum as any).caseInsensitive = <T extends readonly (string | boolean | number)[]>(
  ...values: T
): TypeDef<T[number]> => {
  return new CaseInsensitiveSet(values as unknown as T[number][]) as unknown as TypeDef<T[number]>;
};

const defineOpenEnum = <T extends readonly string[]>(...values: T): TypeDef<T[number] | UnknownEnumValue> => {
  return new OpenEnumSet(values) as unknown as TypeDef<T[number] | UnknownEnumValue>;
};

/**
 * Whether `value` is one of the values listed in the `t.openEnum` definition
 * `def`. Narrows out `UnknownEnumValue`, which `===` and `switch` cannot do.
 * Pass the `t.openEnum(...)` definition itself, not a union or `t.optional(...)`.
 */
export function isKnownEnumValue<T extends string>(
  def: TypeDef<T>,
  // NoInfer: T comes from `def` only, so a value of another enum is a type error.
  value: NoInfer<T>,
): value is Exclude<T, UnknownEnumValue> {
  const values = def as unknown;
  return values instanceof Set && values.has(value);
}

// -----------------------------------------------------------------------------
// Formatted Values
// -----------------------------------------------------------------------------

export const FORMAT_MASK_SHIFT = 16;

let nextFormatId = 0;
const FORMAT_PARSERS: ((value: unknown) => unknown)[] = [];
const FORMAT_SERIALIZERS: ((value: unknown) => unknown)[] = [];
const FORMAT_MAP = new Map<string, number>();
const FORMAT_ID_TO_NAME: Map<number, string> | undefined = IS_DEV ? new Map<number, string>() : undefined;

/** A value read through `getValue()`: a formatted value or a live collection binding. */
export abstract class WrappedValue {
  /** A live collection's value changes under its own notifier. */
  declare readonly _valueOwner?: Notifier;
  abstract getValue(): unknown;
}

export class FormattedValue extends WrappedValue {
  _raw: unknown;
  private _formatted: unknown;
  private _parsed: boolean;
  private _formatId: number;

  constructor(raw: unknown, formatId: number, eager: boolean) {
    super();
    this._raw = raw;
    this._formatId = formatId;
    if (eager) {
      this._formatted = FORMAT_PARSERS[formatId](raw);
      this._parsed = true;
    } else {
      this._parsed = false;
    }
  }

  getValue(): unknown {
    if (!this._parsed) {
      this._formatted = FORMAT_PARSERS[this._formatId](this._raw);
      this._parsed = true;
    }
    return this._formatted;
  }

  toJSON(): unknown {
    if (this._parsed) {
      return FORMAT_SERIALIZERS[this._formatId](this._formatted);
    }
    return this._raw;
  }
}

function defineFormatted<K extends keyof SignaliumQuery.FormatRegistry>(
  format: K,
): TypeDef<SignaliumQuery.FormatRegistry[K]> {
  const mask = FORMAT_MAP.get(format);

  if (mask === undefined) {
    throw new Error(`Format ${format} not registered`);
  }

  return mask as unknown as TypeDef<SignaliumQuery.FormatRegistry[K]>;
}

export function getFormat(mask: number): (value: unknown) => unknown {
  const formatId = mask >> FORMAT_MASK_SHIFT;
  return FORMAT_PARSERS[formatId];
}

export function getSerializer(mask: number): (value: unknown) => unknown {
  const formatId = mask >> FORMAT_MASK_SHIFT;
  return FORMAT_SERIALIZERS[formatId];
}

export function getFormatName(mask: number): string | undefined {
  if (!IS_DEV) return undefined;
  const formatId = mask >> FORMAT_MASK_SHIFT;
  return FORMAT_ID_TO_NAME!.get(formatId);
}

export function registerFormat<Input extends Mask.STRING | Mask.NUMBER, T>(
  name: string,
  type: Input,
  parse: (value: Input extends Mask.STRING ? string : number) => T,
  serialize: (value: T) => Input extends Mask.STRING ? string : number,
  options?: { eager?: boolean },
) {
  const maskId = nextFormatId++;
  FORMAT_PARSERS[maskId] = parse as (value: unknown) => unknown;
  FORMAT_SERIALIZERS[maskId] = serialize as (value: unknown) => unknown;
  if (IS_DEV) FORMAT_ID_TO_NAME!.set(maskId, name);

  const eager = options?.eager ?? true;
  const shiftedId = maskId << FORMAT_MASK_SHIFT;
  const mask = shiftedId | type | Mask.HAS_FORMAT | (eager ? Mask.IS_EAGER_FORMAT : 0);

  FORMAT_MAP.set(name, mask);
}

// -----------------------------------------------------------------------------
// Built-in Formats
// -----------------------------------------------------------------------------

// Register 'date' format: ISO date string (YYYY-MM-DD) ↔ Date
registerFormat(
  'date',
  Mask.STRING,
  value => {
    // Parse YYYY-MM-DD as UTC date to avoid timezone issues
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) {
      throw new Error(`Invalid date string: ${value}. Expected YYYY-MM-DD format.`);
    }
    const [, year, month, day] = match;
    const date = new Date(Date.UTC(parseInt(year, 10), parseInt(month, 10) - 1, parseInt(day, 10)));
    if (isNaN(date.getTime())) {
      throw new Error(`Invalid date string: ${value}`);
    }
    return date;
  },
  value => {
    // Format as YYYY-MM-DD using UTC to avoid timezone issues
    const year = value.getUTCFullYear();
    const month = String(value.getUTCMonth() + 1).padStart(2, '0');
    const day = String(value.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  },
);

// Register 'date-time' format: ISO datetime string (ISO 8601) ↔ Date
registerFormat(
  'date-time',
  Mask.STRING,
  value => {
    const date = new Date(value);
    if (isNaN(date.getTime())) {
      throw new Error(`Invalid date-time string: ${value}`);
    }
    return date;
  },
  value => {
    // Format as ISO 8601 string
    return value.toISOString();
  },
);

// -----------------------------------------------------------------------------
// Entity Definitions
// -----------------------------------------------------------------------------

import { Entity } from './proxy.js';

const entityDefCache = new WeakMap<new () => Entity, ValidatorDef<any>>();

/**
 * Gets or creates a ValidatorDef for an Entity class. Instantiates the class once,
 * extracts field values as the shape and prototype methods, then caches the result.
 */
export function getEntityDef(cls: new () => Entity): ValidatorDef<any> {
  let def = entityDefCache.get(cls);

  if (def === undefined) {
    const instance = new cls();

    const raw = (instance as any)[DEFINITION_TARGET] ?? instance;
    if ((instance as any)[CANCEL_PROXY]) {
      (instance as any)[CANCEL_PROXY]();
    }

    const shape: InternalObjectShape = {};
    for (const [key, value] of entries(raw as Record<string, unknown>)) {
      if (IS_DEV) {
        const isValidDef =
          typeof value === 'number' ||
          typeof value === 'string' ||
          value instanceof Set ||
          value instanceof ValidatorDef ||
          value instanceof CaseInsensitiveSet;

        if (!isValidDef) {
          throw new Error(
            `[fetchium] Entity '${cls.name}' field '${key}' has an invalid type definition. ` +
              `All entity fields must be type definitions (e.g. t.string, t.number, t.entity(...), etc). ` +
              `Got: ${typeof value === 'object' ? (value?.constructor?.name ?? typeof value) : typeof value}`,
          );
        }
      }
      shape[key] = value as any;
    }

    // Throw when subclass redefines a field that exists on a parent Entity.
    // Only throw when the subclass provides a different value for a parent key (shadowing), not for inherited keys.
    const parentProto = Object.getPrototypeOf(cls.prototype);
    if (parentProto != null) {
      const ParentClass = parentProto.constructor as new () => Entity;
      if (ParentClass !== Entity && typeof ParentClass === 'function') {
        const parentDef = getEntityDef(ParentClass);
        const parentShape = parentDef.shape as InternalObjectShape;
        for (const key of keys(parentShape)) {
          if (key in shape && shape[key] !== parentShape[key]) {
            throw new Error(`Cannot extend: field '${key}' already exists in type definition`);
          }
        }
      }
    }

    const methods: EntityMethods = {};
    const proto = cls.prototype;
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (key !== 'constructor' && typeof proto[key] === 'function') {
        methods[key] = proto[key];
      }
    }

    def = defineObjectOrEntity(Mask.ENTITY | Mask.OBJECT, shape);

    def._entityClass = cls;

    if (keys(methods).length > 0) {
      def._methods = methods;
    }

    if (typeof methods['__subscribe'] === 'function') {
      def._entityConfig = { hasSubscribe: true };
    }

    const staticCls = cls as typeof Entity;

    if (staticCls.cache) {
      def._entityCache = staticCls.cache;
    }

    entityDefCache.set(cls, def);
  }

  return def;
}

function defineEntityType(cls: new () => Entity): TypeDef<any> {
  return getEntityDef(cls) as unknown as TypeDef<any>;
}

// -----------------------------------------------------------------------------
// LiveArray / LiveValue Definitions
// -----------------------------------------------------------------------------

import { isFieldRef, DEFINITION_TARGET, CANCEL_PROXY } from './fieldRef.js';

function buildConstraintFieldRefs(
  entityDefs: ValidatorDef<any>[],
  constraints: unknown,
): Map<string, Array<[string, unknown]>> | undefined {
  if (constraints === undefined || constraints === null) return undefined;

  const result = new Map<string, Array<[string, unknown]>>();

  if (Array.isArray(constraints)) {
    for (const entry of constraints) {
      const [cls, constraintMap] = entry as [new () => Entity, Record<string, unknown>];
      const def = getEntityDef(cls);
      const typename = def.typenameValue;
      if (typename === undefined) continue;
      const pairs: Array<[string, unknown]> = [];
      for (const [field, ref] of Object.entries(constraintMap)) {
        pairs.push([field, ref]);
      }
      if (pairs.length > 0) {
        result.set(typename, pairs);
      }
    }
  } else {
    const constraintMap = constraints as Record<string, unknown>;
    const constraintEntries = Object.entries(constraintMap);
    if (constraintEntries.length === 0) return undefined;

    const pairs: Array<[string, unknown]> = constraintEntries.map(([field, ref]) => [field, ref]);

    for (const def of entityDefs) {
      const typename = def.typenameValue;
      if (typename !== undefined) {
        result.set(typename, pairs);
      }
    }
  }

  return result.size > 0 ? result : undefined;
}

function resolveEntityDefs(entityOrArray: unknown): ValidatorDef<any>[] {
  if (Array.isArray(entityOrArray)) {
    return entityOrArray.map(cls => getEntityDef(cls as new () => Entity));
  }
  return [getEntityDef(entityOrArray as new () => Entity)];
}

function defineLiveArray(entityOrArray: unknown, opts?: LiveArrayOptions<any>): TypeDef<any> {
  const entityDefs = resolveEntityDefs(entityOrArray);

  const innerDef =
    entityDefs.length === 1
      ? entityDefs[0]
      : (defineUnion(...entityDefs.map(d => d as unknown as TypeDef)) as unknown as ValidatorDef<any>);

  const mask = Mask.ARRAY | Mask.LIVE;
  const def = new ValidatorDef(mask, innerDef as unknown as InternalTypeDef);

  def._liveConfig = LiveFieldConfig.array(
    entityDefs,
    buildConstraintFieldRefs(entityDefs, opts?.constraints),
    opts?.sort as ((a: unknown, b: unknown) => number) | undefined,
  );

  return def as unknown as TypeDef<any>;
}

function defineLiveValue(valueType: TypeDef, entityOrArray: unknown, opts: LiveValueOptions<any, any>): TypeDef<any> {
  const entityDefs = resolveEntityDefs(entityOrArray);

  const valueInternalType = valueType as unknown as InternalTypeDef;

  const mask = Mask.LIVE;
  const def = new ValidatorDef(mask, undefined);

  def._liveConfig = LiveFieldConfig.value(
    entityDefs,
    buildConstraintFieldRefs(entityDefs, opts?.constraints),
    valueInternalType,
    opts.onCreate,
    opts.onUpdate,
    opts.onDelete,
  );

  return def as unknown as TypeDef<any>;
}

export const t: APITypes = {
  format: defineFormatted,
  typename: defineTypename,
  variant: defineVariant,
  const: defineConst,
  enum: defineEnum,
  openEnum: defineOpenEnum,
  id: (Mask.ID | Mask.STRING | Mask.NUMBER) as unknown as TypeDef<string | number>,
  string: Mask.STRING as unknown as TypeDef<string>,
  number: Mask.NUMBER as unknown as TypeDef<number>,
  boolean: Mask.BOOLEAN as unknown as TypeDef<boolean>,
  null: Mask.NULL as unknown as TypeDef<null>,
  undefined: Mask.UNDEFINED as unknown as TypeDef<undefined>,
  array: defineArray,
  object: defineObject as APITypes['object'],
  record: defineRecord,
  union: defineUnion,
  nullish: defineNullish,
  optional: defineOptional,
  nullable: defineNullable,
  result: defineParseResult,
  entity: defineEntityType,
  liveArray: defineLiveArray as APITypes['liveArray'],
  liveValue: defineLiveValue as APITypes['liveValue'],
};
