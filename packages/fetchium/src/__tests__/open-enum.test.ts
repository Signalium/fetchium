import { describe, it, expect, vi } from 'vitest';
import { hashValue } from 'signalium/utils';
import { t, getEntityDef, isKnownEnumValue, ValidatorDef } from '../typeDefs.js';
import { Entity } from '../proxy.js';
import { RESTMutation, RESTQuery } from '../rest/index.js';
import { fetchQuery } from '../query.js';
import { getMutation } from '../mutation.js';
import { typeToString } from '../errors.js';
import { dataSatisfiesDef, parseValue } from '../parseEntities.js';
import { createTestClient, testWithClient } from './utils.js';
import type { ExtractType, InternalObjectFieldTypeDef, TypeDef } from '../types.js';

const Frequency = t.openEnum('low', 'high');

function parseWithWarn(value: unknown, def: Parameters<typeof parseValue>[1]) {
  const warn = vi.fn();
  const result = parseValue(value, def, 'test', warn);
  return { result, warn };
}

describe('t.openEnum', () => {
  describe('parsing', () => {
    it('returns known values without warning', () => {
      const { result, warn } = parseWithWarn('low', Frequency);
      expect(result).toBe('low');
      expect(warn).not.toHaveBeenCalled();
    });

    it('returns an unknown string unchanged and warns', () => {
      const { result, warn } = parseWithWarn('standard', Frequency);
      expect(result).toBe('standard');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('Unknown open enum value, returning it unchanged', {
        value: 'standard',
        path: 'test',
        expected: '"low" | "high" | string',
      });
    });

    it('throws on a wrong type for a required field', () => {
      expect(() => parseValue(42, Frequency, 'test')).toThrow(TypeError);
      expect(() => parseValue(null, Frequency, 'test')).toThrow(TypeError);
      expect(() => parseValue(undefined, Frequency, 'test')).toThrow(TypeError);
    });

    it('an optional open enum keeps unknown values and returns undefined for a wrong type', () => {
      const def = t.optional(Frequency);
      expect(parseWithWarn(undefined, def)).toEqual({ result: undefined, warn: expect.any(Function) });

      const unknown = parseWithWarn('standard', def);
      expect(unknown.result).toBe('standard');
      expect(unknown.warn).toHaveBeenCalledTimes(1);
      expect(unknown.warn.mock.calls[0][0]).toBe('Unknown open enum value, returning it unchanged');

      const wrongType = parseWithWarn(42, def);
      expect(wrongType.result).toBeUndefined();
      expect(wrongType.warn).toHaveBeenCalledTimes(1);
      expect(wrongType.warn.mock.calls[0][0]).toBe('Invalid value for optional type, defaulting to undefined');
    });

    it('a nullable open enum accepts null and unknown values and throws on a wrong type', () => {
      const def = t.nullable(Frequency);
      expect(parseValue(null, def, 'test')).toBeNull();
      expect(parseValue('high', def, 'test')).toBe('high');

      const { result, warn } = parseWithWarn('standard', def);
      expect(result).toBe('standard');
      expect(warn).toHaveBeenCalledTimes(1);

      expect(() => parseValue(42, def, 'test')).toThrow(TypeError);
    });

    it('a nullish open enum stays open', () => {
      const { result, warn } = parseWithWarn('standard', t.nullish(Frequency));
      expect(result).toBe('standard');
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('warns once per unknown value inside an array', () => {
      const { result, warn } = parseWithWarn(['low', 'standard', 'high', 'daily'], t.array(Frequency));
      expect(result).toEqual(['low', 'standard', 'high', 'daily']);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls.map(call => (call[1] as { value: unknown; path: string }).value)).toEqual([
        'standard',
        'daily',
      ]);
      expect(warn.mock.calls.map(call => (call[1] as { path: string }).path)).toEqual(['test[1]', 'test[3]']);
    });

    it('removes an array item of the wrong type, as t.enum does', () => {
      const { result, warn } = parseWithWarn(['low', 42], t.array(Frequency));
      expect(result).toEqual(['low']);
      expect(warn.mock.calls[0][0]).toBe('Failed to parse array item, filtering out');
    });

    it('does not change t.enum', () => {
      expect(() => parseValue('standard', t.enum('low', 'high'), 'test')).toThrow(TypeError);
      expect(() => parseValue('standard', t.optional(t.enum('low', 'high')), 'test')).not.toThrow();
      expect(parseValue('standard', t.optional(t.enum('low', 'high')), 'test')).toBeUndefined();
    });
  });

  describe('unions', () => {
    it('a union of an open and a closed enum is open', () => {
      const def = t.union(t.enum('a'), t.openEnum('b'));
      expect(parseValue('a', def, 'test')).toBe('a');
      expect(parseValue('b', def, 'test')).toBe('b');

      const { result, warn } = parseWithWarn('c', def);
      expect(result).toBe('c');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(() => parseValue(42, def, 'test')).toThrow(TypeError);
    });

    it('a union of closed enums stays closed', () => {
      expect(() => parseValue('c', t.union(t.enum('a'), t.enum('b')), 'test')).toThrow(TypeError);
    });

    it('a nested union that contains an open enum is open', () => {
      const A = t.object({ __typename: t.typename('A'), a: t.string });
      const B = t.object({ __typename: t.typename('B'), b: t.number });
      const C = t.object({ __typename: t.typename('C'), c: t.number });
      const nested = t.union(t.union(Frequency, A, B), C);
      const nestedTwice = t.union(t.union(t.union(Frequency, A, B), C), t.object({ __typename: t.typename('D') }));

      for (const def of [nested, nestedTwice]) {
        expect(parseValue({ __typename: 'B', b: 1 }, def, 'test')).toEqual({ __typename: 'B', b: 1 });
        const known = parseWithWarn('low', def);
        expect(known.result).toBe('low');
        expect(known.warn).not.toHaveBeenCalled();
        const unknown = parseWithWarn('standard', def);
        expect(unknown.result).toBe('standard');
        expect(unknown.warn).toHaveBeenCalledTimes(1);
        expect(() => parseValue(42, def, 'test')).toThrow(TypeError);

        expect(parseValue('standard', t.optional(def), 'test')).toBe('standard');
        expect(parseValue(null, t.nullable(def), 'test')).toBe(null);
        expect(parseValue('standard', t.nullable(def), 'test')).toBe('standard');

        const warn = vi.fn();
        expect(parseValue(['standard', 'low'], t.array(def), 'test', warn)).toEqual(['standard', 'low']);
        expect(warn).toHaveBeenCalledTimes(1);
      }
    });

    it('a union with several object members is open', () => {
      const def = t.union(
        Frequency,
        t.object({ __typename: t.typename('A'), a: t.string }),
        t.object({ __typename: t.typename('B'), b: t.number }),
      );
      expect(parseValue({ __typename: 'B', b: 1 }, def, 'test')).toEqual({ __typename: 'B', b: 1 });

      const { result, warn } = parseWithWarn('standard', def);
      expect(result).toBe('standard');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(() => parseValue(42, def, 'test')).toThrow(TypeError);
    });

    it('an optional union with object members stays open', () => {
      const def = t.optional(
        t.union(
          Frequency,
          t.object({ __typename: t.typename('A'), a: t.string }),
          t.object({ __typename: t.typename('B'), b: t.number }),
        ),
      );
      expect(parseValue('standard', def, 'test')).toBe('standard');
      expect(parseValue(42, def, 'test')).toBeUndefined();
    });
  });

  describe('isKnownEnumValue', () => {
    it('is true for listed values and false for unknown ones', () => {
      const parse = (value: string) => parseValue(value, Frequency, 'test') as ExtractType<typeof Frequency>;
      expect(isKnownEnumValue(Frequency, parse('low'))).toBe(true);
      expect(isKnownEnumValue(Frequency, parse('standard'))).toBe(false);
    });
  });

  describe('error text and hashing', () => {
    it('error text shows the known values and then string', () => {
      expect(typeToString(Frequency as unknown as InternalObjectFieldTypeDef)).toBe('"low" | "high" | string');
      expect(typeToString(t.optional(Frequency) as unknown as InternalObjectFieldTypeDef)).toBe(
        '"low" | "high" | string | undefined',
      );
      expect(typeToString(t.enum('low', 'high') as unknown as InternalObjectFieldTypeDef)).toBe('"low" | "high"');
    });

    it('hashes differently from a closed enum with the same values', () => {
      expect(hashValue(Frequency)).not.toBe(hashValue(t.enum('low', 'high')));
      expect(hashValue(Frequency)).toBe(hashValue(t.openEnum('low', 'high')));
    });
  });

  describe('entities', () => {
    class Alert extends Entity {
      __typename = t.typename('Alert');
      id = t.id;
      frequency = Frequency;
      channels = t.array(t.openEnum('email', 'push'));
    }

    it('keeps unknown values from a query response and warns once per field', async () => {
      const warn = vi.fn();
      const { client, mockFetch } = createTestClient({ log: { warn } });
      mockFetch.get('/alert', {
        alert: { __typename: 'Alert', id: 1, frequency: 'standard', channels: ['email', 'sms', 'pager'] },
      });

      try {
        await testWithClient(client, async () => {
          class GetAlert extends RESTQuery {
            path = '/alert';
            result = { alert: t.entity(Alert) };
          }
          const { alert } = await fetchQuery(GetAlert);
          expect(alert.frequency).toBe('standard');
          expect(alert.channels).toEqual(['email', 'sms', 'pager']);
        });
      } finally {
        client.destroy();
      }

      const unknownValues = warn.mock.calls
        .filter(call => call[0] === 'Unknown open enum value, returning it unchanged')
        .map(call => (call[1] as { value: unknown }).value);
      expect(unknownValues).toEqual(['standard', 'sms']);
    });

    it('warns once per field for each client, across rows, refetches and mutations', async () => {
      const warn = vi.fn();
      const { client, mockFetch } = createTestClient({ log: { warn } });
      const rows = Array.from({ length: 200 }, () => ({ frequency: 'standard' }));
      mockFetch.get('/rows', { rows: [...rows, { frequency: 'daily' }] });
      mockFetch.get('/rows', { rows });
      mockFetch.post('/rows', { rows });

      try {
        await testWithClient(client, async () => {
          class GetRows extends RESTQuery {
            path = '/rows';
            result = { rows: t.array(t.object({ frequency: Frequency })) };
          }
          class UpdateRows extends RESTMutation {
            readonly path = '/rows';
            readonly method = 'POST' as const;
            readonly result = { rows: t.array(t.object({ frequency: Frequency })) };
          }
          const result = await fetchQuery(GetRows);
          await result.__refetch();
          await getMutation(UpdateRows).run({});
        });
      } finally {
        client.destroy();
      }

      const unknownValues = warn.mock.calls
        .filter(call => call[0] === 'Unknown open enum value, returning it unchanged')
        .map(call => (call[1] as { value: unknown }).value);
      expect(unknownValues).toEqual(['standard']);
    });

    it('warns once per field, whatever the unknown values are', async () => {
      const warn = vi.fn();
      const { client, mockFetch } = createTestClient({ log: { warn } });
      mockFetch.get('/names', { names: Array.from({ length: 150 }, (_, i) => `name-${i}`) });

      try {
        await testWithClient(client, async () => {
          class GetNames extends RESTQuery {
            path = '/names';
            result = { names: t.array(t.openEnum('known')) };
          }
          const { names } = await fetchQuery(GetNames);
          expect(names).toHaveLength(150);
        });
      } finally {
        client.destroy();
      }

      const warnings = warn.mock.calls.filter(call => call[0] === 'Unknown open enum value, returning it unchanged');
      expect(warnings).toHaveLength(1);
    });

    it('accepts cached data with an unknown value for an open enum, not for a closed one', () => {
      class OpenAlert extends Entity {
        __typename = t.typename('TrustAlert');
        id = t.id;
        frequency = t.openEnum('low', 'high');
        optionalFrequency = t.optional(t.openEnum('low', 'high'));
      }
      class ClosedAlert extends Entity {
        __typename = t.typename('TrustAlert');
        id = t.id;
        frequency = t.enum('low', 'high');
      }
      class OptionalClosedAlert extends Entity {
        __typename = t.typename('TrustAlert');
        id = t.id;
        optionalFrequency = t.optional(t.enum('low', 'high'));
      }

      const { client } = createTestClient();
      try {
        const openDef = getEntityDef(OpenAlert) as ValidatorDef<unknown>;
        const data = { __typename: 'TrustAlert', id: 1, frequency: 'standard', optionalFrequency: 'daily' };
        expect(dataSatisfiesDef(data, openDef, client, new Map())).toBe(true);
        expect(dataSatisfiesDef({ ...data, frequency: 42 }, openDef, client, new Map())).toBe(false);
        expect(dataSatisfiesDef({ ...data, optionalFrequency: 42 }, openDef, client, new Map())).toBe(false);

        const closedDef = getEntityDef(ClosedAlert) as ValidatorDef<unknown>;
        expect(dataSatisfiesDef(data, closedDef, client, new Map())).toBe(false);
        expect(dataSatisfiesDef({ ...data, frequency: 'low' }, closedDef, client, new Map())).toBe(true);

        const optionalClosedDef = getEntityDef(OptionalClosedAlert) as ValidatorDef<unknown>;
        expect(dataSatisfiesDef(data, optionalClosedDef, client, new Map())).toBe(false);
      } finally {
        client.destroy();
      }
    });

    describe('open and closed definitions of one field', () => {
      const UNKNOWN_VALUE_WARNING = 'Unknown open enum value, returning it unchanged';

      class LiveSource extends Entity {
        __typename = t.typename('MixedLiveSource');
        id = t.id;
      }
      const OtherMember = t.object({ __typename: t.typename('MixedOther'), a: t.string });

      type FieldKind = {
        name: string;
        define: (e: TypeDef) => TypeDef;
        input: (v: string) => unknown;
      };

      // One case per merge branch. The open side lists 'low' and 'high', the closed side 'low' and 'mid'.
      const fieldKinds: FieldKind[] = [
        { name: 'enum', define: e => e, input: v => v },
        { name: 'optional', define: e => t.optional(e), input: v => v },
        { name: 'nested object', define: e => t.object({ g: e }), input: v => ({ g: v }) },
        { name: 'array', define: e => t.array(e), input: v => [v] },
        { name: 'union with array', define: e => t.union(t.array(e), OtherMember), input: v => [v] },
        {
          name: 'union member',
          define: e => t.union(t.object({ __typename: t.typename('MixedMember'), g: e }), OtherMember),
          input: v => ({ __typename: 'MixedMember', g: v }),
        },
        {
          name: 'variant union member',
          define: e =>
            t.union(
              t.object({ __typename: t.typename('MixedVariant'), kind: t.variant('a'), g: e }),
              t.object({ __typename: t.typename('MixedVariant'), kind: t.variant('b') }),
            ),
          input: v => ({ __typename: 'MixedVariant', kind: 'a', g: v }),
        },
      ];
      const fieldKind = (name: string) => fieldKinds.find(kind => kind.name === name)!;

      function entityDef(typename: string, field: TypeDef) {
        class Def extends Entity {
          __typename = t.typename(typename);
          id = t.id;
          f = field;
        }
        return getEntityDef(Def);
      }

      function mergedField(defs: readonly ValidatorDef<any>[], warn?: (...args: unknown[]) => void) {
        return (ValidatorDef.merge([...defs], warn).shape as unknown as Record<string, TypeDef>).f;
      }

      const permutations = <T>(items: T[]): T[][] =>
        items.length <= 1
          ? [items]
          : items.flatMap((item, i) =>
              permutations([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [item, ...rest]),
            );

      for (const kind of fieldKinds) {
        it(`merges the field as open with the values of both sides, in both orders: ${kind.name}`, () => {
          const typename = `Mixed ${kind.name}`;
          const open = entityDef(typename, kind.define(t.openEnum('low', 'high')));
          const closed = entityDef(typename, kind.define(t.enum('low', 'mid')));

          for (const defs of [
            [open, closed],
            [closed, open],
          ]) {
            const merged = mergedField(defs);
            for (const known of ['low', 'high', 'mid']) {
              const { result, warn } = parseWithWarn(kind.input(known), merged);
              expect(result).toEqual(kind.input(known));
              expect(warn.mock.calls.filter(call => call[0] === UNKNOWN_VALUE_WARNING)).toEqual([]);
            }
            const { result, warn } = parseWithWarn(kind.input('brand-new'), merged);
            expect(result).toEqual(kind.input('brand-new'));
            expect(warn.mock.calls.filter(call => call[0] === UNKNOWN_VALUE_WARNING)).toHaveLength(1);
          }

          // The closed definition alone rejects the unknown value.
          const closedField = (closed.shape as unknown as Record<string, TypeDef>).f;
          expect(() =>
            expect(parseWithWarn(kind.input('brand-new'), closedField).result).toEqual(kind.input('brand-new')),
          ).toThrow();
        });
      }

      it('merges a live value as open with the values of both sides, in both orders', () => {
        const live = (e: TypeDef) =>
          t.liveValue(e as TypeDef<string>, LiveSource, {
            onCreate: (value: string) => value,
            onUpdate: (value: string) => value,
            onDelete: (value: string) => value,
          });
        const open = entityDef('MixedLive', live(t.openEnum('low', 'high')));
        const closed = entityDef('MixedLive', live(t.enum('low', 'mid')));
        for (const defs of [
          [open, closed],
          [closed, open],
        ]) {
          const valueType = (mergedField(defs) as unknown as ValidatorDef<unknown>)._liveConfig!
            .valueType as unknown as TypeDef;
          expect(parseWithWarn('mid', valueType).warn).not.toHaveBeenCalled();
          expect(parseWithWarn('high', valueType).warn).not.toHaveBeenCalled();
          const unknown = parseWithWarn('brand-new', valueType);
          expect(unknown.result).toBe('brand-new');
          expect(unknown.warn).toHaveBeenCalledTimes(1);
        }
      });

      it('warns with the path of an enum inside a nested object, in both orders', () => {
        const nested = fieldKind('nested object');
        const open = entityDef('MixedWarnNested', nested.define(t.openEnum('low')));
        const closed = entityDef('MixedWarnNested', nested.define(t.enum('low')));
        for (const defs of [
          [open, closed],
          [closed, open],
        ]) {
          const warn = vi.fn();
          mergedField(defs, warn);
          expect(warn.mock.calls.map(call => call[1])).toEqual([{ typename: 'MixedWarnNested', field: 'f.g' }]);
          expect(warn.mock.calls[0][0]).toContain("typename 'MixedWarnNested'");
          expect(warn.mock.calls[0][0]).toContain("field 'f.g'");
        }
      });

      it('merges any set of definitions with an open enum as open with all values, in every order', () => {
        const definitionSets: [string, TypeDef[], boolean][] = [
          ['one open, two closed', [t.openEnum('x'), t.enum('x', 'y'), t.enum('x', 'z')], true],
          ['two open', [t.openEnum('x', 'y'), t.openEnum('x', 'z')], false],
          ['two open, one closed', [t.openEnum('x', 'y'), t.openEnum('x', 'z'), t.enum('x')], true],
        ];

        for (const kind of [fieldKind('enum'), fieldKind('array'), fieldKind('union member')]) {
          for (const [setName, enums, warnsOnMerge] of definitionSets) {
            const typename = `MixedSet ${kind.name} ${setName}`;
            const defs = enums.map(e => entityDef(typename, kind.define(e)));
            const label = `${kind.name}, ${setName}`;
            for (const order of permutations(defs)) {
              const warn = vi.fn();
              const merged = mergedField(order, warn);
              for (const known of ['x', 'y', 'z']) {
                const parsed = parseWithWarn(kind.input(known), merged);
                expect(parsed.result, label).toEqual(kind.input(known));
                expect(parsed.warn, label).not.toHaveBeenCalled();
              }
              expect(parseWithWarn(kind.input('brand-new'), merged).result, label).toEqual(kind.input('brand-new'));
              expect(
                warn.mock.calls.map(call => call[1]),
                label,
              ).toEqual(warnsOnMerge ? [{ typename, field: 'f' }] : []);
            }
          }
        }
      });

      it('merges a nested object that a third class lacks as open, in every order', () => {
        class Open extends Entity {
          __typename = t.typename('MixedPartial');
          id = t.id;
          meta = t.object({ s: t.openEnum('low', 'high') });
        }
        class Closed extends Entity {
          __typename = t.typename('MixedPartial');
          id = t.id;
          meta = t.object({ s: t.enum('low', 'mid') });
        }
        class Partial extends Entity {
          __typename = t.typename('MixedPartial');
          id = t.id;
        }
        for (const defs of permutations([getEntityDef(Open), getEntityDef(Closed), getEntityDef(Partial)])) {
          const warn = vi.fn();
          const meta = (ValidatorDef.merge(defs, warn).shape as unknown as Record<string, TypeDef>).meta;
          for (const known of ['low', 'high', 'mid']) {
            const parsed = parseWithWarn({ s: known }, meta);
            expect(parsed.result).toEqual({ s: known });
            expect(parsed.warn).not.toHaveBeenCalled();
          }
          const unknown = parseWithWarn({ s: 'brand-new' }, meta);
          expect(unknown.result).toEqual({ s: 'brand-new' });
          expect(unknown.warn.mock.calls.filter(call => call[0] === UNKNOWN_VALUE_WARNING)).toHaveLength(1);
          expect(parseWithWarn(undefined, meta).result).toBeUndefined();
          expect(warn.mock.calls.map(call => call[1])).toEqual([{ typename: 'MixedPartial', field: 'meta' }]);
        }
      });

      it('does not throw for compatible objects inside an array, record or result, in both orders', () => {
        const wrappers = [t.array, t.record, t.result] as const;
        const objectPairs: [string, TypeDef, TypeDef][] = [
          ['the same object', t.object({ name: t.string }), t.object({ name: t.string })],
          ['an open and a closed enum', t.object({ g: t.openEnum('low') }), t.object({ g: t.enum('low') })],
        ];
        for (const wrap of wrappers) {
          for (const [name, a, b] of objectPairs) {
            const typename = `MixedWrapped ${wrap.name} ${name}`;
            const defA = entityDef(typename, wrap(a));
            const defB = entityDef(typename, wrap(b));
            expect(() => ValidatorDef.merge([defA, defB]), `${wrap.name}, ${name}`).not.toThrow();
            expect(() => ValidatorDef.merge([defB, defA]), `${wrap.name}, ${name}`).not.toThrow();
          }
        }
      });

      it('still throws for other incompatible field types, in both orders', () => {
        const pairs: [string, TypeDef, TypeDef][] = [
          ['string and number', t.string, t.number],
          ['closed enums with other values', t.enum('low'), t.enum('mid')],
          ['enum and optional enum', t.openEnum('low'), t.optional(t.enum('low'))],
          ['arrays of objects', t.array(t.object({ x: t.string })), t.array(t.object({ x: t.number }))],
          ['records of objects', t.record(t.object({ x: t.string })), t.record(t.object({ x: t.number }))],
          ['results of objects', t.result(t.object({ x: t.string })), t.result(t.object({ x: t.number }))],
          [
            'union members',
            t.union(t.object({ __typename: t.typename('MixedThrowMember'), x: t.string }), OtherMember),
            t.union(t.object({ __typename: t.typename('MixedThrowMember'), x: t.number }), OtherMember),
          ],
          ['variant tag and open enum in an array', t.array(t.variant('x')), t.array(t.openEnum('x'))],
          [
            'variant tag and open enum in a union record member',
            t.union(t.record(t.object({ kind: t.variant('x') })), OtherMember),
            t.union(t.record(t.object({ kind: t.openEnum('x') })), OtherMember),
          ],
          [
            'variant tag and open enum in a live value',
            t.liveValue(t.object({ kind: t.variant('x') }), LiveSource, {
              onCreate: (value: unknown) => value,
              onUpdate: (value: unknown) => value,
              onDelete: (value: unknown) => value,
            }),
            t.liveValue(t.object({ kind: t.openEnum('x') }), LiveSource, {
              onCreate: (value: unknown) => value,
              onUpdate: (value: unknown) => value,
              onDelete: (value: unknown) => value,
            }),
          ],
          [
            'objects with an open enum and a number',
            t.object({ g: t.openEnum('low'), x: t.string }),
            t.object({ g: t.enum('low'), x: t.number }),
          ],
        ];
        for (const [name, a, b] of pairs) {
          const defA = entityDef(`MixedThrow ${name}`, a);
          const defB = entityDef(`MixedThrow ${name}`, b);
          const fieldName = name === 'objects with an open enum and a number' ? 'x' : 'f';
          const message = `incompatible type for field '${fieldName}'`;
          expect(() => ValidatorDef.merge([defA, defB]), name).toThrow(message);
          expect(() => ValidatorDef.merge([defB, defA]), name).toThrow(message);
        }
      });

      for (const firstClass of ['open', 'closed'] as const) {
        it(`accepts an unknown value from a mutation event when the ${firstClass} class registers first`, async () => {
          const warn = vi.fn();
          const { client, mockFetch } = createTestClient({ log: { warn } });
          class OpenItem extends Entity {
            __typename = t.typename('MixedEventItem');
            id = t.id;
            status = t.openEnum('low', 'high');
            tags = t.array(t.openEnum('a'));
            meta = t.object({ s: t.openEnum('low', 'high') });
          }
          class ClosedItem extends Entity {
            __typename = t.typename('MixedEventItem');
            id = t.id;
            status = t.enum('low', 'mid');
            tags = t.array(t.enum('a'));
            meta = t.object({ s: t.enum('low', 'mid') });
          }
          // Without the nested object here, the merge takes the object whole, not key by key.
          class PartialItem extends Entity {
            __typename = t.typename('MixedEventItem');
            id = t.id;
          }
          class GetOpen extends RESTQuery {
            path = '/open-item';
            result = { item: t.entity(OpenItem) };
          }
          class GetClosed extends RESTQuery {
            path = '/closed-item';
            result = { item: t.entity(ClosedItem) };
          }
          class GetPartial extends RESTQuery {
            path = '/partial-item';
            result = { item: t.entity(PartialItem) };
          }
          const item = { __typename: 'MixedEventItem', id: 1, status: 'low', tags: ['a'], meta: { s: 'low' } };
          mockFetch.get('/open-item', { item });
          mockFetch.get('/closed-item', { item });
          mockFetch.get('/partial-item', { item: { __typename: 'MixedEventItem', id: 1 } });

          try {
            await testWithClient(client, async () => {
              const results =
                firstClass === 'open'
                  ? [await fetchQuery(GetOpen), await fetchQuery(GetClosed)]
                  : [await fetchQuery(GetClosed), await fetchQuery(GetOpen)];
              await fetchQuery(GetPartial);

              client.applyMutationEvent({
                type: 'update',
                typename: 'MixedEventItem',
                data: { id: 1, status: 'brand-new', tags: ['a', 'b'], meta: { s: 'brand-new' } },
              });

              for (const { item } of results) {
                expect(item.status).toBe('brand-new');
                expect(item.tags).toEqual(['a', 'b']);
                expect(item.meta).toEqual({ s: 'brand-new' });
              }
            });
          } finally {
            client.destroy();
          }

          const mergeWarnings = warn.mock.calls.filter(call =>
            String(call[0]).includes('open enum in one entity definition'),
          );
          // The merge runs again when each class registers, so the third class repeats the warnings.
          expect(mergeWarnings.map(call => call[1])).toEqual([
            { typename: 'MixedEventItem', field: 'status' },
            { typename: 'MixedEventItem', field: 'tags' },
            { typename: 'MixedEventItem', field: 'meta.s' },
            { typename: 'MixedEventItem', field: 'status' },
            { typename: 'MixedEventItem', field: 'tags' },
            { typename: 'MixedEventItem', field: 'meta' },
          ]);
          expect(warn.mock.calls.filter(call => call[0] === 'Failed to apply mutation event')).toEqual([]);
        });
      }
    });

    it('an open enum cannot be a variant tag', () => {
      class Card extends Entity {
        __typename = t.typename('VariantCard');
        id = t.id;
        kind = t.variant('a');
      }
      class OpenCard extends Entity {
        __typename = t.typename('VariantCard');
        id = t.id;
        kind = t.openEnum('a', 'b');
      }
      expect(() => ValidatorDef.merge([getEntityDef(Card), getEntityDef(OpenCard)])).toThrow(
        "incompatible type for field 'kind'",
      );
    });
  });
});
