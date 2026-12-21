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
import type { ExtractType, InternalObjectFieldTypeDef } from '../types.js';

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

    it('throws in dev when entities that share a typename declare a field as both open and closed', () => {
      class OpenA extends Entity {
        __typename = t.typename('MixA');
        id = t.id;
        frequency = t.openEnum('low', 'high');
      }
      class ClosedA extends Entity {
        __typename = t.typename('MixA');
        id = t.id;
        frequency = t.enum('low', 'high');
      }
      class OptionalOpenB extends Entity {
        __typename = t.typename('MixB');
        id = t.id;
        frequency = t.optional(t.openEnum('low', 'high'));
      }
      class OptionalClosedB extends Entity {
        __typename = t.typename('MixB');
        id = t.id;
        frequency = t.optional(t.enum('low', 'high'));
      }
      class OtherOpenA extends Entity {
        __typename = t.typename('MixA');
        id = t.id;
        frequency = t.openEnum('low', 'high');
      }
      class OtherOptionalOpenB extends Entity {
        __typename = t.typename('MixB');
        id = t.id;
        frequency = t.optional(t.openEnum('low', 'high'));
      }

      const incompatible = "incompatible type for field 'frequency'";
      expect(() => ValidatorDef.merge([getEntityDef(OpenA), getEntityDef(ClosedA)])).toThrow(incompatible);
      expect(() => ValidatorDef.merge([getEntityDef(OptionalOpenB), getEntityDef(OptionalClosedB)])).toThrow(
        incompatible,
      );
      expect(() => ValidatorDef.merge([getEntityDef(OpenA), getEntityDef(OtherOpenA)])).not.toThrow();
      expect(() => ValidatorDef.merge([getEntityDef(OptionalOpenB), getEntityDef(OtherOptionalOpenB)])).not.toThrow();
    });

    it('throws in dev when open and closed enums are inside an array, record or result', () => {
      const wrappers = [t.array, t.record, t.result] as const;
      for (const [i, wrap] of wrappers.entries()) {
        const typename = `Wrapped${i}`;
        class Open extends Entity {
          __typename = t.typename(typename);
          id = t.id;
          channels = wrap(t.openEnum('email', 'push'));
        }
        class Closed extends Entity {
          __typename = t.typename(typename);
          id = t.id;
          channels = wrap(t.enum('email', 'push'));
        }
        expect(() => ValidatorDef.merge([getEntityDef(Closed), getEntityDef(Open)])).toThrow(
          "incompatible type for field 'channels'",
        );
      }

      class ClosedA extends Entity {
        __typename = t.typename('WrappedClosed');
        id = t.id;
        channels = t.array(t.enum('email'));
      }
      class ClosedB extends Entity {
        __typename = t.typename('WrappedClosed');
        id = t.id;
        channels = t.array(t.enum('push'));
      }
      expect(() => ValidatorDef.merge([getEntityDef(ClosedA), getEntityDef(ClosedB)])).not.toThrow();
    });

    it('throws in dev when open and closed enums are inside a union member or a live value', () => {
      class Source extends Entity {
        __typename = t.typename('LiveSource');
        id = t.id;
      }
      const Other = t.object({ __typename: t.typename('Other'), a: t.string });
      const fields = [
        (open: boolean) => t.union(t.array(open ? t.openEnum('email') : t.enum('email')), Other),
        (open: boolean) => t.union(t.record(open ? t.openEnum('email') : t.enum('email')), Other),
        (open: boolean) =>
          t.liveValue(open ? t.openEnum('active') : t.enum('active'), Source, {
            onCreate: (value: string) => value,
            onUpdate: (value: string) => value,
            onDelete: (value: string) => value,
          }),
      ];
      for (const [i, field] of fields.entries()) {
        const typename = `Nested${i}`;
        class Open extends Entity {
          __typename = t.typename(typename);
          id = t.id;
          channels = field(true);
        }
        class Closed extends Entity {
          __typename = t.typename(typename);
          id = t.id;
          channels = field(false);
        }
        expect(() => ValidatorDef.merge([getEntityDef(Closed), getEntityDef(Open)])).toThrow(
          "incompatible type for field 'channels'",
        );
      }
    });

    it('throws in dev when a reused definition meets both an open and a closed enum', () => {
      const shared = t.object({ f: t.enum('low') });
      class SharedFirst extends Entity {
        __typename = t.typename('SharedDef');
        id = t.id;
        payload = t.union(t.array(shared), t.record(shared));
      }
      class SharedSecond extends Entity {
        __typename = t.typename('SharedDef');
        id = t.id;
        payload = t.union(t.array(t.object({ f: t.enum('low') })), t.record(t.object({ f: t.openEnum('low') })));
      }
      const incompatible = "incompatible type for field 'payload'";
      expect(() => ValidatorDef.merge([getEntityDef(SharedFirst), getEntityDef(SharedSecond)])).toThrow(incompatible);
      expect(() => ValidatorDef.merge([getEntityDef(SharedSecond), getEntityDef(SharedFirst)])).toThrow(incompatible);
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
