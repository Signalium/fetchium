// Compile-time type tests for `t.openEnum` and `Closed<T>`. Validated by
// `tsc --noEmit` (via `check-types`); not executed at runtime.

import { expectTypeOf } from 'vitest';
import { t } from '../typeDefs.js';
import { Entity } from '../proxy.js';
import { fetchQuery, type ExtractQueryParams } from '../query.js';
import { getMutation } from '../mutation.js';
import { RESTQuery } from '../rest/index.js';
import { RESTMutation } from '../rest/index.js';
import { QueryClient } from '../QueryClient.js';
import { useQuery, useQueries, useSuspenseQuery } from '../react/index.js';
import type { Closed, ExtractType, Open } from '../types.js';

const Frequency = t.openEnum('low', 'high');
type Frequency = ExtractType<typeof Frequency>;

// ============================================================
// Result types: known values suggested, unknown values accepted
// ============================================================

expectTypeOf<Frequency>().toEqualTypeOf<'low' | 'high' | Open>();
expectTypeOf<Exclude<Frequency, Open>>().toEqualTypeOf<'low' | 'high'>();
expectTypeOf<'low'>().toExtend<Frequency>();
expectTypeOf<Open>().toExtend<Frequency>();
expectTypeOf<Frequency>().toExtend<string>();
// A plain string is not a known value, so it needs a check or cast to narrow.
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
  expectTypeOf(result.alert.frequency).toEqualTypeOf<'low' | 'high' | Open>();
  expectTypeOf(result.alert.optionalFrequency).toEqualTypeOf<'low' | 'high' | Open | undefined>();
}
void resultChecks;

const OptionalFrequency = t.optional(Frequency);
expectTypeOf<ExtractType<typeof OptionalFrequency>>().toEqualTypeOf<'low' | 'high' | Open | undefined>();

const Mixed = t.union(t.enum('a'), t.openEnum('b'));
expectTypeOf<ExtractType<typeof Mixed>>().toEqualTypeOf<'a' | 'b' | Open>();

const FrequencyList = t.array(Frequency);
expectTypeOf<ExtractType<typeof FrequencyList>>().toEqualTypeOf<('low' | 'high' | Open)[]>();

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

declare const unknownValue: Open;

function paramChecks(client: QueryClient): void {
  fetchQuery(GetAlerts, { frequency: 'low' });
  fetchQuery(GetAlerts, { frequency: 'high', items: [{ f: 'low' }], filter: { f: 'high' } });
  // @ts-expect-error unknown value in query params
  fetchQuery(GetAlerts, { frequency: 'daily' });
  // @ts-expect-error unknown value nested in an array
  fetchQuery(GetAlerts, { frequency: 'low', items: [{ f: 'daily' }] });
  // @ts-expect-error unknown value nested in an object
  fetchQuery(GetAlerts, { frequency: 'low', filter: { f: 'daily' } });
  // A value read from a result is not sendable without narrowing.
  // @ts-expect-error Open value in query params
  fetchQuery(GetAlerts, { frequency: unknownValue });
  // @ts-expect-error Open value nested in an array
  fetchQuery(GetAlerts, { frequency: 'low', items: [{ f: unknownValue }] });
  // @ts-expect-error Open value nested in an object
  fetchQuery(GetAlerts, { frequency: 'low', filter: { f: unknownValue } });

  client.peek(GetAlerts, { frequency: 'low' });
  // @ts-expect-error unknown value in peek params
  client.peek(GetAlerts, { frequency: 'daily' });
  // @ts-expect-error Open value in peek params
  client.peek(GetAlerts, { frequency: unknownValue });
  client.prefetch(GetAlerts, { frequency: 'low' });
  // @ts-expect-error unknown value in prefetch params
  client.prefetch(GetAlerts, { frequency: 'daily' });
  // @ts-expect-error Open value in prefetch params
  client.prefetch(GetAlerts, { frequency: unknownValue });

  const updateAlert = getMutation(UpdateAlert);
  updateAlert.run({ frequency: 'low' });
  // @ts-expect-error unknown value in mutation params
  updateAlert.run({ frequency: 'daily' });
  // @ts-expect-error Open value in mutation params
  updateAlert.run({ frequency: unknownValue });
  const updateAlertItems = getMutation(UpdateAlertItems);
  updateAlertItems.run({ items: [{ f: 'low' }] });
  // @ts-expect-error unknown value nested in mutation params
  updateAlertItems.run({ items: [{ f: 'daily' }] });
  // @ts-expect-error Open value nested in mutation params
  updateAlertItems.run({ items: [{ f: unknownValue }] });
}
void paramChecks;

function useHookParamChecks(): void {
  useQuery(GetAlerts, { frequency: 'low' });
  // @ts-expect-error unknown value in useQuery params
  useQuery(GetAlerts, { frequency: 'daily' });
  // @ts-expect-error unknown value nested in useQuery params
  useQuery(GetAlerts, { frequency: 'low', items: [{ f: 'daily' }] });
  // @ts-expect-error Open value in useQuery params
  useQuery(GetAlerts, { frequency: unknownValue });
  // @ts-expect-error Open value nested in useQuery params
  useQuery(GetAlerts, { frequency: 'low', filter: { f: unknownValue } });

  useSuspenseQuery(GetAlerts, { frequency: 'low' });
  // @ts-expect-error unknown value in useSuspenseQuery params
  useSuspenseQuery(GetAlerts, { frequency: 'daily' });
  // @ts-expect-error Open value in useSuspenseQuery params
  useSuspenseQuery(GetAlerts, { frequency: unknownValue });

  useQueries([{ query: GetAlerts, params: { frequency: 'low' } }]);
  // @ts-expect-error unknown value in useQueries params
  useQueries([{ query: GetAlerts, params: { frequency: 'daily' } }]);
  // @ts-expect-error Open value in useQueries params
  useQueries([{ query: GetAlerts, params: { frequency: unknownValue } }]);
}
void useHookParamChecks;

// ============================================================
// Closed<T>: removes Open deeply, otherwise returns T unchanged
// ============================================================

expectTypeOf<Closed<'low' | 'high' | Open>>().toEqualTypeOf<'low' | 'high'>();
expectTypeOf<Closed<{ a: { b: ('x' | Open)[] } }>>().toEqualTypeOf<{ a: { b: 'x'[] } }>();
expectTypeOf<Closed<{ a?: 'x' | Open }>>().toEqualTypeOf<{ a?: 'x' }>();
expectTypeOf<Closed<readonly ('x' | Open)[]>>().toEqualTypeOf<readonly 'x'[]>();
expectTypeOf<Closed<['x' | Open, number]>>().toEqualTypeOf<['x', number]>();
type DeepOpen = { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: { k: { l: 'x' | Open } } } } } } } } } } } };
type DeepClosed = { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: { k: { l: 'x' } } } } } } } } } } } };
expectTypeOf<Closed<DeepOpen>>().toEqualTypeOf<DeepClosed>();
interface OpenTreeNode {
  value: 'x' | Open;
  children: OpenTreeNode[];
}
expectTypeOf<Closed<OpenTreeNode>['children'][number]['children'][number]['value']>().toEqualTypeOf<'x'>();
// Anything carrying the brand is removed, not only the string form.
type OtherOpen = number & Pick<Open, Exclude<keyof Open, keyof string>>;
expectTypeOf<Closed<'x' | OtherOpen>>().toEqualTypeOf<'x'>();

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

expectTypeOf<Closed<Unchanged>>().toEqualTypeOf<Unchanged>();
expectTypeOf<Closed<Unchanged['optional']>>().toEqualTypeOf<number | undefined>();
expectTypeOf<Closed<readonly string[]>>().toEqualTypeOf<readonly string[]>();
expectTypeOf<Closed<[string, number]>>().toEqualTypeOf<[string, number]>();
expectTypeOf<Closed<Date>>().toEqualTypeOf<Date>();
expectTypeOf<Closed<Point>>().toEqualTypeOf<Point>();
expectTypeOf<Closed<(value: string) => void>>().toEqualTypeOf<(value: string) => void>();
expectTypeOf<Closed<Branded>>().toEqualTypeOf<Branded>();
expectTypeOf<Closed<'a' | 1 | null>>().toEqualTypeOf<'a' | 1 | null>();
class User extends Entity {
  __typename = t.typename('User');
  id = t.id;
  name = t.string;
  friends = t.array(t.entity(User));
}
expectTypeOf<Closed<User>>().toEqualTypeOf<User>();
expectTypeOf<Closed<unknown>>().toEqualTypeOf<unknown>();
expectTypeOf<Closed<never>>().toEqualTypeOf<never>();

// Params without open enums keep their exact type.
class GetUser extends RESTQuery {
  path = '/user';
  params = { id: t.string, tags: t.optional(t.array(t.enum('a', 'b'))), since: t.optional(t.format('date')) };
  result = { name: t.string };
}
expectTypeOf<Closed<ExtractType<GetUser['params']>>>().toEqualTypeOf<ExtractType<GetUser['params']>>();
