// Type tests for `t.openEnum` and `ClosedEnums<T>`. `npm run check-types` checks
// them; vitest does not run them.

import { expectTypeOf } from 'vitest';
import { t } from '../typeDefs.js';
import { Entity } from '../proxy.js';
import { fetchQuery, type ExtractQueryParams } from '../query.js';
import { getMutation } from '../mutation.js';
import { RESTQuery } from '../rest/index.js';
import { RESTMutation } from '../rest/index.js';
import { QueryClient } from '../QueryClient.js';
import { useQuery, useQueries, useSuspenseQuery } from '../react/index.js';
import type { ClosedEnums, ExtractType, UnknownEnumValue } from '../types.js';

const Frequency = t.openEnum('low', 'high');
type Frequency = ExtractType<typeof Frequency>;

// ============================================================
// Result types: known values suggested, unknown values accepted
// ============================================================

expectTypeOf<Frequency>().toEqualTypeOf<'low' | 'high' | UnknownEnumValue>();
expectTypeOf<Exclude<Frequency, UnknownEnumValue>>().toEqualTypeOf<'low' | 'high'>();
expectTypeOf<'low'>().toExtend<Frequency>();
expectTypeOf<UnknownEnumValue>().toExtend<Frequency>();
expectTypeOf<Frequency>().toExtend<string>();
// A plain `string` must be checked or cast before it can be used as this type.
expectTypeOf<string>().not.toExtend<Frequency>();

class Alert extends Entity {
  __typename = t.typename('Alert');
  id = t.id;
  frequency = Frequency;
  optionalFrequency = t.optional(Frequency);
}

class GetAlert extends RESTQuery {
  path = '/alert';
  result = { alert: t.entity(Alert) };
}

function resultChecks(): void {
  const result = fetchQuery(GetAlert).value;
  if (result === undefined) return;
  expectTypeOf(result.alert.frequency).toEqualTypeOf<'low' | 'high' | UnknownEnumValue>();
  expectTypeOf(result.alert.optionalFrequency).toEqualTypeOf<'low' | 'high' | UnknownEnumValue | undefined>();
}
void resultChecks;

const OptionalFrequency = t.optional(Frequency);
expectTypeOf<ExtractType<typeof OptionalFrequency>>().toEqualTypeOf<'low' | 'high' | UnknownEnumValue | undefined>();

const MixedEnum = t.union(t.enum('a'), t.openEnum('b'));
expectTypeOf<ExtractType<typeof MixedEnum>>().toEqualTypeOf<'a' | 'b' | UnknownEnumValue>();

const FrequencyList = t.array(Frequency);
expectTypeOf<ExtractType<typeof FrequencyList>>().toEqualTypeOf<('low' | 'high' | UnknownEnumValue)[]>();

function describeFrequency(value: Frequency): string {
  switch (value) {
    case 'low':
      return 'Low';
    case 'high':
      return 'High';
    default:
      return value;
  }
}
void describeFrequency;

// ============================================================
// Params: only known values, also when nested
// ============================================================

class GetAlerts extends RESTQuery {
  path = '/alerts';
  params = {
    frequency: Frequency,
    items: t.optional(t.array(t.object({ f: Frequency }))),
    filter: t.optional(t.object({ f: Frequency })),
  };
  result = { alerts: t.array(t.entity(Alert)) };
}

class UpdateAlert extends RESTMutation {
  readonly path = '/alerts';
  readonly method = 'POST' as const;
  readonly params = { frequency: Frequency };
  readonly result = { alert: t.entity(Alert) };
}

class UpdateAlertItems extends RESTMutation {
  readonly path = '/alerts/items';
  readonly method = 'POST' as const;
  readonly params = { items: t.array(t.object({ f: Frequency })) };
  readonly result = { ok: t.boolean };
}

expectTypeOf<ExtractQueryParams<GetAlerts>['frequency']>().toEqualTypeOf<'low' | 'high'>();

declare const unknownValue: UnknownEnumValue;

function paramChecks(client: QueryClient): void {
  fetchQuery(GetAlerts, { frequency: 'low' });
  fetchQuery(GetAlerts, { frequency: 'high', items: [{ f: 'low' }], filter: { f: 'high' } });
  // @ts-expect-error 'daily' in query params
  fetchQuery(GetAlerts, { frequency: 'daily' });
  // @ts-expect-error 'daily' nested in an array
  fetchQuery(GetAlerts, { frequency: 'low', items: [{ f: 'daily' }] });
  // @ts-expect-error 'daily' nested in an object
  fetchQuery(GetAlerts, { frequency: 'low', filter: { f: 'daily' } });
  // A value from a result must be narrowed before it can be sent.
  // @ts-expect-error UnknownEnumValue in query params
  fetchQuery(GetAlerts, { frequency: unknownValue });
  // @ts-expect-error UnknownEnumValue nested in an array
  fetchQuery(GetAlerts, { frequency: 'low', items: [{ f: unknownValue }] });
  // @ts-expect-error UnknownEnumValue nested in an object
  fetchQuery(GetAlerts, { frequency: 'low', filter: { f: unknownValue } });

  client.peek(GetAlerts, { frequency: 'low' });
  // @ts-expect-error 'daily' in peek params
  client.peek(GetAlerts, { frequency: 'daily' });
  // @ts-expect-error UnknownEnumValue in peek params
  client.peek(GetAlerts, { frequency: unknownValue });
  client.prefetch(GetAlerts, { frequency: 'low' });
  // @ts-expect-error 'daily' in prefetch params
  client.prefetch(GetAlerts, { frequency: 'daily' });
  // @ts-expect-error UnknownEnumValue in prefetch params
  client.prefetch(GetAlerts, { frequency: unknownValue });

  const updateAlert = getMutation(UpdateAlert);
  updateAlert.run({ frequency: 'low' });
  // @ts-expect-error 'daily' in mutation params
  updateAlert.run({ frequency: 'daily' });
  // @ts-expect-error UnknownEnumValue in mutation params
  updateAlert.run({ frequency: unknownValue });
  const updateAlertItems = getMutation(UpdateAlertItems);
  updateAlertItems.run({ items: [{ f: 'low' }] });
  // @ts-expect-error 'daily' nested in mutation params
  updateAlertItems.run({ items: [{ f: 'daily' }] });
  // @ts-expect-error UnknownEnumValue nested in mutation params
  updateAlertItems.run({ items: [{ f: unknownValue }] });
}
void paramChecks;

function useHookParamChecks(): void {
  useQuery(GetAlerts, { frequency: 'low' });
  // @ts-expect-error 'daily' in useQuery params
  useQuery(GetAlerts, { frequency: 'daily' });
  // @ts-expect-error 'daily' nested in useQuery params
  useQuery(GetAlerts, { frequency: 'low', items: [{ f: 'daily' }] });
  // @ts-expect-error UnknownEnumValue in useQuery params
  useQuery(GetAlerts, { frequency: unknownValue });
  // @ts-expect-error UnknownEnumValue nested in useQuery params
  useQuery(GetAlerts, { frequency: 'low', filter: { f: unknownValue } });

  useSuspenseQuery(GetAlerts, { frequency: 'low' });
  // @ts-expect-error 'daily' in useSuspenseQuery params
  useSuspenseQuery(GetAlerts, { frequency: 'daily' });
  // @ts-expect-error UnknownEnumValue in useSuspenseQuery params
  useSuspenseQuery(GetAlerts, { frequency: unknownValue });

  useQueries([{ query: GetAlerts, params: { frequency: 'low' } }]);
  // @ts-expect-error 'daily' in useQueries params
  useQueries([{ query: GetAlerts, params: { frequency: 'daily' } }]);
  // @ts-expect-error UnknownEnumValue in useQueries params
  useQueries([{ query: GetAlerts, params: { frequency: unknownValue } }]);
}
void useHookParamChecks;

// ============================================================
// ClosedEnums<T>: removes UnknownEnumValue at every depth, otherwise returns T unchanged
// ============================================================

expectTypeOf<ClosedEnums<'low' | 'high' | UnknownEnumValue>>().toEqualTypeOf<'low' | 'high'>();
expectTypeOf<ClosedEnums<{ a: { b: ('x' | UnknownEnumValue)[] } }>>().toEqualTypeOf<{ a: { b: 'x'[] } }>();
expectTypeOf<ClosedEnums<{ a?: 'x' | UnknownEnumValue }>>().toEqualTypeOf<{ a?: 'x' }>();
expectTypeOf<ClosedEnums<readonly ('x' | UnknownEnumValue)[]>>().toEqualTypeOf<readonly 'x'[]>();
expectTypeOf<ClosedEnums<['x' | UnknownEnumValue, number]>>().toEqualTypeOf<['x', number]>();
type DeepOpen = {
  a: { b: { c: { d: { e: { f: { g: { h: { i: { j: { k: { l: 'x' | UnknownEnumValue } } } } } } } } } } };
};
type DeepClosed = { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: { k: { l: 'x' } } } } } } } } } } } };
expectTypeOf<ClosedEnums<DeepOpen>>().toEqualTypeOf<DeepClosed>();
interface OpenTreeNode {
  value: 'x' | UnknownEnumValue;
  children: OpenTreeNode[];
}
expectTypeOf<ClosedEnums<OpenTreeNode>['children'][number]['children'][number]['value']>().toEqualTypeOf<'x'>();
// Any type with the brand is removed, not only a string.
type BrandedNumber = number & { readonly __fetchiumUnknownEnum: true };
expectTypeOf<ClosedEnums<'x' | BrandedNumber>>().toEqualTypeOf<'x'>();

type Branded = string & { readonly __brand: 'UserId' };
class Point {
  constructor(
    public x: number,
    public y: number,
  ) {}
  length(): number {
    return Math.hypot(this.x, this.y);
  }
}
interface TreeNode {
  value: string;
  children: TreeNode[];
}
type Unchanged = {
  name: string;
  optional?: number;
  maybe: string | undefined;
  nullable: 'a' | 'b' | null;
  list: readonly string[];
  tuple: [string, number];
  readonlyTuple: readonly [string, ...number[]];
  date: Date;
  point: Point;
  callback: (value: string) => void;
  id: Branded;
  union: { kind: 'a'; a: string } | { kind: 'b'; b: Date };
  record: Record<string, number>;
  tree: TreeNode;
};

expectTypeOf<ClosedEnums<Unchanged>>().toEqualTypeOf<Unchanged>();
expectTypeOf<ClosedEnums<Unchanged['optional']>>().toEqualTypeOf<number | undefined>();
expectTypeOf<ClosedEnums<readonly string[]>>().toEqualTypeOf<readonly string[]>();
expectTypeOf<ClosedEnums<[string, number]>>().toEqualTypeOf<[string, number]>();
expectTypeOf<ClosedEnums<Date>>().toEqualTypeOf<Date>();
expectTypeOf<ClosedEnums<Point>>().toEqualTypeOf<Point>();
expectTypeOf<ClosedEnums<(value: string) => void>>().toEqualTypeOf<(value: string) => void>();
expectTypeOf<ClosedEnums<Branded>>().toEqualTypeOf<Branded>();
expectTypeOf<ClosedEnums<'a' | 1 | null>>().toEqualTypeOf<'a' | 1 | null>();
class User extends Entity {
  __typename = t.typename('User');
  id = t.id;
  name = t.string;
  friends = t.array(t.entity(User));
}
expectTypeOf<ClosedEnums<User>>().toEqualTypeOf<User>();
expectTypeOf<ClosedEnums<unknown>>().toEqualTypeOf<unknown>();
// An `any` inside a type is not an open enum.
class RichDate extends Date {
  private token = 1;
  metadata: any;
}
expectTypeOf<ClosedEnums<RichDate>>().toEqualTypeOf<RichDate>();
expectTypeOf<ClosedEnums<{ date: RichDate; extra: any }>>().toEqualTypeOf<{ date: RichDate; extra: any }>();
expectTypeOf<ClosedEnums<{ extra: any; f: 'x' | UnknownEnumValue }>>().toEqualTypeOf<{ extra: any; f: 'x' }>();
expectTypeOf<ClosedEnums<never>>().toEqualTypeOf<never>();

// Params without open enums keep their exact type.
class GetUser extends RESTQuery {
  path = '/user';
  params = { id: t.string, tags: t.optional(t.array(t.enum('a', 'b'))), since: t.optional(t.format('date')) };
  result = { name: t.string };
}
expectTypeOf<ClosedEnums<ExtractType<GetUser['params']>>>().toEqualTypeOf<ExtractType<GetUser['params']>>();
