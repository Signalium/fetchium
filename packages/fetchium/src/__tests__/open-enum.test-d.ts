// Type tests for `t.openEnum` and `ExtractParamsType<T>`.
// `npm run check-types` checks them; vitest does not run them.

import { expectTypeOf } from 'vitest';
import { isKnownEnumValue, t } from '../typeDefs.js';
import { Entity } from '../proxy.js';
import { fetchQuery, type ExtractQueryParams } from '../query.js';
import { getMutation } from '../mutation.js';
import { RESTQuery } from '../rest/index.js';
import { RESTMutation } from '../rest/index.js';
import { QueryClient } from '../QueryClient.js';
import { useQuery, useQueries, useSuspenseQuery } from '../react/index.js';
import type { ExtractParamsType, ExtractType, UnknownEnumValue } from '../types.js';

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
// ExtractParamsType<T>: removes UnknownEnumValue at every depth
// ============================================================

expectTypeOf<ExtractParamsType<'low' | 'high' | UnknownEnumValue>>().toEqualTypeOf<'low' | 'high'>();
expectTypeOf<ExtractParamsType<{ a: { b: ('x' | UnknownEnumValue)[] } }>>().toEqualTypeOf<{ a: { b: 'x'[] } }>();
expectTypeOf<ExtractParamsType<{ a?: 'x' | UnknownEnumValue }>>().toEqualTypeOf<{ a?: 'x' }>();
expectTypeOf<ExtractParamsType<['x' | UnknownEnumValue, number]>>().toEqualTypeOf<['x', number]>();
expectTypeOf<ExtractParamsType<[metadata: any, f: 'x' | UnknownEnumValue]>>().toEqualTypeOf<[metadata: any, f: 'x']>();

// Params without open enums keep their exact type.
class GetUser extends RESTQuery {
  path = '/user';
  params = { id: t.string, tags: t.optional(t.array(t.enum('a', 'b'))), since: t.optional(t.format('date')) };
  result = { name: t.string };
}
expectTypeOf<ExtractParamsType<GetUser['params']>>().toEqualTypeOf<ExtractType<GetUser['params']>>();

// ============================================================
// ExtractParamsType: params of these types compile as they do without open enums
// ============================================================

expectTypeOf<ExtractParamsType<typeof Frequency>>().toEqualTypeOf<'low' | 'high'>();

interface Growing<T> {
  value: T;
  next?: Growing<T[]>;
}
interface Node0 {
  tag: 0;
  n1?: Node1;
  n2?: Node2;
  n3?: Node3;
  n4?: Node4;
  n5?: Node5;
  n6?: Node6;
  n7?: Node7;
}
interface Node1 {
  tag: 1;
  n0?: Node0;
  n2?: Node2;
  n3?: Node3;
  n4?: Node4;
  n5?: Node5;
  n6?: Node6;
  n7?: Node7;
}
interface Node2 {
  tag: 2;
  n0?: Node0;
  n1?: Node1;
  n3?: Node3;
  n4?: Node4;
  n5?: Node5;
  n6?: Node6;
  n7?: Node7;
}
interface Node3 {
  tag: 3;
  n0?: Node0;
  n1?: Node1;
  n2?: Node2;
  n4?: Node4;
  n5?: Node5;
  n6?: Node6;
  n7?: Node7;
}
interface Node4 {
  tag: 4;
  n0?: Node0;
  n1?: Node1;
  n2?: Node2;
  n3?: Node3;
  n5?: Node5;
  n6?: Node6;
  n7?: Node7;
}
interface Node5 {
  tag: 5;
  n0?: Node0;
  n1?: Node1;
  n2?: Node2;
  n3?: Node3;
  n4?: Node4;
  n6?: Node6;
  n7?: Node7;
}
interface Node6 {
  tag: 6;
  n0?: Node0;
  n1?: Node1;
  n2?: Node2;
  n3?: Node3;
  n4?: Node4;
  n5?: Node5;
  n7?: Node7;
}
interface Node7 {
  tag: 7;
  n0?: Node0;
  n1?: Node1;
  n2?: Node2;
  n3?: Node3;
  n4?: Node4;
  n5?: Node5;
  n6?: Node6;
}
class PrivateDate extends Date {
  #token = 1;
  token(): number {
    return this.#token;
  }
}
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace SignaliumQuery {
    interface FormatRegistry {
      openEnumTestGrowing: Growing<number>;
      openEnumTestGraph: Node0;
      openEnumTestDateOrOpen: PrivateDate | { frequency: 'low' | UnknownEnumValue };
    }
  }
}
class GetRecursive extends RESTQuery {
  path = '/recursive';
  params = {
    growing: t.format('openEnumTestGrowing'),
    graph: t.format('openEnumTestGraph'),
    dateOrOpen: t.format('openEnumTestDateOrOpen'),
  };
  result = { ok: t.boolean };
}
function recursiveParamChecks(date: PrivateDate): void {
  fetchQuery(GetRecursive, { growing: { value: 1, next: { value: [2] } }, graph: { tag: 0 }, dateOrOpen: date });
  fetchQuery(GetRecursive, { growing: { value: 1 }, graph: { tag: 0 }, dateOrOpen: { frequency: 'low' } });
  // @ts-expect-error a plain Date is not a PrivateDate
  fetchQuery(GetRecursive, { growing: { value: 1 }, graph: { tag: 0 }, dateOrOpen: new Date() });
  // @ts-expect-error UnknownEnumValue in a union member
  fetchQuery(GetRecursive, { growing: { value: 1 }, graph: { tag: 0 }, dateOrOpen: { frequency: unknownValue } });
}
void recursiveParamChecks;

// ============================================================
// isKnownEnumValue: narrows a response value so it can be used as a known value
// ============================================================

const Channel = t.openEnum('email', 'push');

function knownValueChecks(frequency: Frequency, channel: ExtractType<typeof Channel>): void {
  const labels: Record<'low' | 'high', string> = { low: 'Low', high: 'High' };
  if (frequency === 'low') {
    // @ts-expect-error `===` does not remove UnknownEnumValue
    getMutation(UpdateAlert).run({ frequency });
  }
  if (isKnownEnumValue(Frequency, frequency)) {
    expectTypeOf(frequency).toEqualTypeOf<'low' | 'high'>();
    getMutation(UpdateAlert).run({ frequency });
    void labels[frequency];
  }
  // @ts-expect-error a value of another enum
  isKnownEnumValue(Frequency, channel);
}
void knownValueChecks;
