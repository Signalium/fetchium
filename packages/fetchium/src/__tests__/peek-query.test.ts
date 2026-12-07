import { describe, it, expect, afterEach, vi } from 'vitest';
import { signal, watcher, withContexts } from 'signalium';
import { SyncQueryStore, MemoryPersistentStore } from '../stores/sync.js';
import { valueKeyFor, updatedAtKeyFor } from '../stores/shared.js';
import { t } from '../typeDefs.js';
import { RESTQuery } from '../rest/index.js';
import { Entity } from '../proxy.js';
import { RESTQueryAdapter } from '../rest/RESTQueryAdapter.js';
import { fetchQuery, peekQuery, queryKeyForClass, Query } from '../query.js';
import { QueryClient, QueryClientContext, type QueryClientConfig, type QueryStore } from '../QueryClient.js';
import { GcManager } from '../GcManager.js';
import { NetworkManager } from '../NetworkManager.js';
import { hashValue } from 'signalium/utils';
import { createMockFetch, sleep } from './utils.js';

class GetItem extends RESTQuery {
  params = { id: t.string };
  path = `/peek-item/${this.params.id}`;
  result = { name: t.string };
}

class GetItemGc0 extends RESTQuery {
  params = { id: t.string };
  path = `/peek-gc0/${this.params.id}`;
  result = { name: t.string };
  config = { gcTime: 0 };
}

class GetFreshItem extends RESTQuery {
  params = { id: t.string };
  path = `/peek-fresh/${this.params.id}`;
  result = { name: t.string };
  config = { staleTime: 60_000 };
}

/** A sync store whose nth cache read resolves after `delays[n]` ms (the last entry repeats). */
function asyncReads(store: SyncQueryStore, delays: number[] = [10]): QueryStore {
  let reads = 0;
  return new Proxy(store, {
    get(target, prop, receiver) {
      if (prop === 'loadQuery') {
        // Reads now and resolves later, so a slow read returns the data as it was.
        return (...args: Parameters<SyncQueryStore['loadQuery']>) => {
          const cached = target.loadQuery(...args);
          return sleep(delays[Math.min(reads++, delays.length - 1)]).then(() => cached);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as unknown as QueryStore;
}

const clients: QueryClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
});

/** A client on `kv` with a real GcManager (Node would otherwise get the no-op one). */
function makeClient(
  kv: MemoryPersistentStore,
  mockFetch: ReturnType<typeof createMockFetch>,
  config: Partial<QueryClientConfig> & { store?: QueryStore } = {},
): QueryClient {
  const client = new QueryClient({
    store: new SyncQueryStore(kv),
    adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
    ...config,
  });
  client.gcManager = new GcManager((client as any).handleEviction.bind(client), 0.001);
  clients.push(client);
  return client;
}

function activate(client: QueryClient, read: () => unknown): () => void {
  const w = withContexts([[QueryClientContext, client]], () => watcher(read));
  const dispose = w.addListener(() => {});
  void w.value;
  return dispose;
}

function inContext<R>(client: QueryClient, fn: () => R): R {
  return withContexts([[QueryClientContext, client]], fn);
}

/** Fetches through a throwaway client so `kv` holds the query's persisted cache. */
async function persist(
  kv: MemoryPersistentStore,
  mockFetch: ReturnType<typeof createMockFetch>,
  QueryClass: new () => Query,
  params: Record<string, unknown> | undefined,
): Promise<void> {
  const writer = makeClient(kv, mockFetch);
  const relay = inContext(writer, () => fetchQuery(QueryClass as any, params as any));
  const dispose = activate(writer, () => relay.value);
  await relay;
  dispose();
  writer.destroy();
}

describe('peekQuery', () => {
  it('resolves from an async persistent cache without fetching', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-item/1', { name: 'Cached' });
    await persist(kv, mockFetch, GetItem, { id: '1' });
    expect(mockFetch.calls).toHaveLength(1);

    const reader = makeClient(kv, mockFetch, { store: asyncReads(new SyncQueryStore(kv)) });
    const cached = inContext(reader, () => peekQuery(GetItem, { id: '1' }));
    const missing = inContext(reader, () => peekQuery(GetItem, { id: '2' }));
    activate(reader, () => cached.value);
    activate(reader, () => missing.value);

    // Pending while the cache read is in flight.
    expect(cached.isPending).toBe(true);
    expect((await cached).name).toBe('Cached');
    expect(cached.isResolved).toBe(true);

    await sleep(30);
    expect(missing.isPending).toBe(true);
    expect(missing.value).toBeUndefined();
    expect(mockFetch.calls).toHaveLength(1);
  });

  it('stays pending, without fetching, when the persisted cache has expired', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-item/1', { name: 'Old' });
    await persist(kv, mockFetch, GetItem, { id: '1' });
    kv.setNumber(updatedAtKeyFor(queryKeyForClass(GetItem, { id: '1' })), 1);

    const reader = makeClient(kv, mockFetch);
    const relay = inContext(reader, () => peekQuery(GetItem, { id: '1' }));
    activate(reader, () => relay.value);
    await sleep(20);

    expect(relay.isPending).toBe(true);
    expect(relay.value).toBeUndefined();
    expect(mockFetch.calls).toHaveLength(1);
  });

  it('discards a corrupt persisted cache and stays pending instead of throwing', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-item/1', { name: 'Item' });
    await persist(kv, mockFetch, GetItem, { id: '1' });
    const key = queryKeyForClass(GetItem, { id: '1' });
    kv.setString(valueKeyFor(key), '{not json');

    const warn = vi.fn();
    const reader = makeClient(kv, mockFetch, { log: { warn } });
    const relay = inContext(reader, () => peekQuery(GetItem, { id: '1' }));
    expect(() => activate(reader, () => relay.value)).not.toThrow();
    await sleep(20);

    expect(relay.isPending).toBe(true);
    expect(relay.isRejected).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cache may be corrupted'), expect.anything());
    expect(kv.getString(valueKeyFor(key))).toBeUndefined();
    expect(mockFetch.calls).toHaveLength(1);
  });

  it('keeps the query from being collected while a disabled reader shows it', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-gc0/1', { name: 'Kept' });
    const client = makeClient(kv, mockFetch);
    const key = queryKeyForClass(GetItemGc0, { id: '1' });

    const fetched = inContext(client, () => fetchQuery(GetItemGc0, { id: '1' }));
    const disposeEnabled = activate(client, () => fetched.value);
    await fetched;

    const peeked = inContext(client, () => peekQuery(GetItemGc0, { id: '1' }));
    const disposePeek = activate(client, () => peeked.value);
    expect(peeked.value!.name).toBe('Kept');

    // gcTime 0 collects on the next task once nothing holds the query.
    disposeEnabled();
    await sleep(20);
    expect(client.queryInstances.has(key)).toBe(true);
    expect(peeked.value!.name).toBe('Kept');

    disposePeek();
    await sleep(20);
    expect(client.queryInstances.has(key)).toBe(false);
  });

  it('collects an instance only a disabled reader created once that reader leaves', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-gc0/1', { name: 'Cached' });
    await persist(kv, mockFetch, GetItemGc0, { id: '1' });
    const client = makeClient(kv, mockFetch);
    const key = queryKeyForClass(GetItemGc0, { id: '1' });

    const peeked = inContext(client, () => peekQuery(GetItemGc0, { id: '1' }));
    const dispose = activate(client, () => peeked.value);
    expect(peeked.value!.name).toBe('Cached');
    await sleep(20);
    expect(client.queryInstances.has(key)).toBe(true);

    dispose();
    await sleep(20);
    expect(client.queryInstances.has(key)).toBe(false);
    expect(mockFetch.calls).toHaveLength(1);
  });

  it('does not refetch fresh cached data when a disabled query becomes enabled', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-fresh/1', { name: 'Fresh' });
    await persist(kv, mockFetch, GetFreshItem, { id: '1' });
    expect(mockFetch.calls).toHaveLength(1);

    const client = makeClient(kv, mockFetch);
    const peeked = inContext(client, () => peekQuery(GetFreshItem, { id: '1' }));
    const disposePeek = activate(client, () => peeked.value);
    expect(peeked.value!.name).toBe('Fresh');

    const fetched = inContext(client, () => fetchQuery(GetFreshItem, { id: '1' }));
    activate(client, () => fetched.value);
    disposePeek();
    await sleep(20);

    expect(fetched.value!.name).toBe('Fresh');
    expect(mockFetch.calls).toHaveLength(1);
  });

  it('drops a cache read that finishes after the query was enabled and fetched', async () => {
    // An entity result whose fresh fetch returns a different entity than the
    // cache: a late cache apply would swap the root back to the stale one.
    // (A late apply onto the same live entity is a no-op: the cache never overwrites it.)
    class Current extends Entity {
      __typename = t.typename('PeekCurrent');
      id = t.id;
      name = t.string;
    }
    class GetCurrent extends RESTQuery {
      path = '/peek-current';
      result = t.entity(Current);
    }
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-current', { __typename: 'PeekCurrent', id: '1', name: 'Cached' });
    mockFetch.get('/peek-current', { __typename: 'PeekCurrent', id: '2', name: 'Fresh' });
    await persist(kv, mockFetch, GetCurrent, undefined);

    // The disabled reader's cache read is slow; the enabled reader's is not.
    const client = makeClient(kv, mockFetch, { store: asyncReads(new SyncQueryStore(kv), [50, 0]) });
    const peeked = inContext(client, () => peekQuery(GetCurrent, undefined));
    activate(client, () => peeked.value);
    const fetched = inContext(client, () => fetchQuery(GetCurrent));
    activate(client, () => fetched.value);

    await expect.poll(() => fetched.value?.name).toBe('Fresh');
    expect(peeked.value!.name).toBe('Fresh');
    await sleep(80);

    expect(peeked.value!.name).toBe('Fresh');
    expect(fetched.value!.name).toBe('Fresh');
    expect(mockFetch.calls).toHaveLength(2);
  });

  it('follows Signal params, loading each key from the cache and pending on a miss', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-item/1', { name: 'One' });
    mockFetch.get('/peek-item/2', { name: 'Two' });
    await persist(kv, mockFetch, GetItem, { id: '1' });
    await persist(kv, mockFetch, GetItem, { id: '2' });
    expect(mockFetch.calls).toHaveLength(2);

    const client = makeClient(kv, mockFetch);
    const id = signal('1');
    const peeked = inContext(client, () => peekQuery(GetItem, { id }));
    activate(client, () => peeked.value?.name);
    expect(peeked.value!.name).toBe('One');

    id.value = '2';
    await expect.poll(() => peeked.value?.name).toBe('Two');
    expect(peeked.isPending).toBe(false);

    id.value = '3';
    await expect.poll(() => peeked.isPending).toBe(true);

    await sleep(20);
    expect(mockFetch.calls).toHaveLength(2);
  });

  it('shows the cache after a disabled reader remounts across its async cache read', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-item/1', { name: 'One' });
    mockFetch.get('/peek-item/2', { name: 'Two' });
    await persist(kv, mockFetch, GetItem, { id: '1' });
    await persist(kv, mockFetch, GetItem, { id: '2' });

    const client = makeClient(kv, mockFetch, { store: asyncReads(new SyncQueryStore(kv), [20]) });

    // Remounts after the first read settles.
    const after = inContext(client, () => peekQuery(GetItem, { id: '1' }));
    activate(client, () => after.value)();
    await sleep(40);
    activate(client, () => after.value);

    // Remounts while the first read is still in flight.
    const during = inContext(client, () => peekQuery(GetItem, { id: '2' }));
    activate(client, () => during.value)();
    activate(client, () => during.value);

    await expect.poll(() => after.value?.name).toBe('One');
    await expect.poll(() => during.value?.name).toBe('Two');
    expect(mockFetch.calls).toHaveLength(2);
  });

  it('follows Signal params to another cached key after the query was enabled', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-fresh/1', { name: 'One' });
    mockFetch.get('/peek-fresh/2', { name: 'Two' });
    await persist(kv, mockFetch, GetFreshItem, { id: '1' });
    await persist(kv, mockFetch, GetFreshItem, { id: '2' });
    expect(mockFetch.calls).toHaveLength(2);

    const client = makeClient(kv, mockFetch);
    const params = { id: signal('1') };
    const fetched = inContext(client, () => fetchQuery(GetFreshItem, params));
    const disposeEnabled = activate(client, () => fetched.value);
    expect((await fetched).name).toBe('One');

    // Disable, then move the param to another key that is cached and fresh.
    const peeked = inContext(client, () => peekQuery(GetFreshItem, params));
    const disposePeek = activate(client, () => peeked.value?.name);
    disposeEnabled();
    await sleep(10);
    params.id.value = '2';
    await expect.poll(() => peeked.value?.name).toBe('Two');
    expect(peeked.isPending).toBe(false);

    // Enabling again shows the same data, without refetching the fresh cache.
    activate(client, () => fetched.value);
    disposePeek();
    await sleep(20);
    expect(fetched.value!.name).toBe('Two');
    expect(mockFetch.calls).toHaveLength(2);
  });

  it('drops a cache read that finishes after the query fetched and was disabled again', async () => {
    class Latest extends Entity {
      __typename = t.typename('PeekLatest');
      id = t.id;
      name = t.string;
    }
    class GetLatest extends RESTQuery {
      path = '/peek-latest';
      result = t.entity(Latest);
    }
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-latest', { __typename: 'PeekLatest', id: '1', name: 'Cached' });
    mockFetch.get('/peek-latest', { __typename: 'PeekLatest', id: '2', name: 'Fresh' });
    await persist(kv, mockFetch, GetLatest, undefined);

    // The disabled reader's cache read is slow; the enabled reader fetches and leaves first.
    const client = makeClient(kv, mockFetch, { store: asyncReads(new SyncQueryStore(kv), [50, 0]) });
    const peeked = inContext(client, () => peekQuery(GetLatest, undefined));
    activate(client, () => peeked.value);
    const fetched = inContext(client, () => fetchQuery(GetLatest));
    const disposeEnabled = activate(client, () => fetched.value);
    await expect.poll(() => fetched.value?.name).toBe('Fresh');
    disposeEnabled();
    await sleep(80);

    expect(peeked.value!.name).toBe('Fresh');
    expect(mockFetch.calls).toHaveLength(2);
  });

  it('drops a cache read for Signal params that moved on while it loaded', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-item/1', { name: 'One' });
    mockFetch.get('/peek-item/2', { name: 'Two' });
    await persist(kv, mockFetch, GetItem, { id: '1' });
    await persist(kv, mockFetch, GetItem, { id: '2' });

    // The read for id 1 is slow and lands after the read for id 2.
    const client = makeClient(kv, mockFetch, { store: asyncReads(new SyncQueryStore(kv), [50, 0]) });
    const id = signal('1');
    const peeked = inContext(client, () => peekQuery(GetItem, { id }));
    activate(client, () => peeked.value?.name);
    await sleep(5);
    id.value = '2';
    await expect.poll(() => peeked.value?.name).toBe('Two');
    await sleep(80);

    expect(peeked.value!.name).toBe('Two');
    expect(peeked.isPending).toBe(false);
  });

  it('drops a cache read that finishes after the query was collected', async () => {
    class Collected extends Entity {
      __typename = t.typename('PeekCollected');
      id = t.id;
      name = t.string;
    }
    class GetCollected extends RESTQuery {
      path = '/peek-collected';
      result = t.entity(Collected);
      config = { gcTime: 0 };
    }
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-collected', { __typename: 'PeekCollected', id: '1', name: 'Cached' });
    await persist(kv, mockFetch, GetCollected, undefined);

    const client = makeClient(kv, mockFetch, { store: asyncReads(new SyncQueryStore(kv), [30]) });
    const peeked = inContext(client, () => peekQuery(GetCollected, undefined));
    activate(client, () => peeked.value)();
    await sleep(60);

    // gcTime 0 collected the query before its read settled; nothing may recreate its root.
    expect(client.queryInstances.has(queryKeyForClass(GetCollected, undefined))).toBe(false);
    expect(client.entityMap.getEntity(hashValue(['PeekCollected', '1']))).toBeUndefined();
  });

  it('keeps an invalidation made while a cache read for new Signal params is pending', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-fresh/1', { name: 'One' });
    mockFetch.get('/peek-fresh/2', { name: 'Two' });
    mockFetch.get('/peek-fresh/2', { name: 'Two refetched' });
    await persist(kv, mockFetch, GetFreshItem, { id: '1' });
    await persist(kv, mockFetch, GetFreshItem, { id: '2' });
    expect(mockFetch.calls).toHaveLength(2);

    const client = makeClient(kv, mockFetch, { store: asyncReads(new SyncQueryStore(kv), [0, 30]) });
    const params = { id: signal('1') };
    const fetched = inContext(client, () => fetchQuery(GetFreshItem, params));
    const disposeEnabled = activate(client, () => fetched.value);
    expect((await fetched).name).toBe('One');

    const peeked = inContext(client, () => peekQuery(GetFreshItem, params));
    const disposePeek = activate(client, () => peeked.value?.name);
    disposeEnabled();
    await sleep(10);
    params.id.value = '2';
    await sleep(5);
    client.invalidateQueries([GetFreshItem]);
    await expect.poll(() => peeked.value?.name).toBe('Two');

    // The cache is within staleTime, but the invalidation still forces a fetch.
    activate(client, () => fetched.value);
    disposePeek();
    await expect.poll(() => fetched.value?.name).toBe('Two refetched');
    expect(mockFetch.calls).toHaveLength(3);
  });

  it('keeps an invalidation made while a never-enabled query reads its cache', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-fresh/1', { name: 'One' });
    mockFetch.get('/peek-fresh/1', { name: 'One refetched' });
    await persist(kv, mockFetch, GetFreshItem, { id: '1' });

    const client = makeClient(kv, mockFetch, { store: asyncReads(new SyncQueryStore(kv), [30, 0]) });
    const peeked = inContext(client, () => peekQuery(GetFreshItem, { id: '1' }));
    const disposePeek = activate(client, () => peeked.value?.name);
    await sleep(5);
    client.invalidateQueries([GetFreshItem]);
    await expect.poll(() => peeked.value?.name).toBe('One');

    const fetched = inContext(client, () => fetchQuery(GetFreshItem, { id: '1' }));
    activate(client, () => fetched.value);
    disposePeek();
    await expect.poll(() => fetched.value?.name).toBe('One refetched');
    expect(mockFetch.calls).toHaveLength(2);
  });
});

describe('QueryClient.peek', () => {
  const subscribe = vi.fn(() => () => {});

  class GetLiveItem extends RESTQuery {
    params = { id: t.string };
    path = `/peek-live/${this.params.id}`;
    result = { name: t.string };

    getConfig() {
      return { subscribe };
    }
  }

  it('returns undefined on a miss without creating a query instance or fetching', async () => {
    const mockFetch = createMockFetch();
    const client = makeClient(new MemoryPersistentStore(), mockFetch);

    expect(client.peek(GetItem, { id: '1' })).toBeUndefined();
    // @ts-expect-error GetItem's params are required.
    expect(client.peek(GetItem)).toBeUndefined();
    expect(client.queryInstances.size).toBe(0);
    await sleep(20);
    expect(mockFetch.calls).toHaveLength(0);
  });

  it('discards a persisted entry that fails to parse, leaving no query instance', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-item/1', { name: 'Cached' });
    await persist(kv, mockFetch, GetItem, { id: '1' });
    const key = queryKeyForClass(GetItem, { id: '1' });
    kv.setString(valueKeyFor(key), JSON.stringify({ name: 1 }));
    const warn = vi.fn();
    const client = makeClient(kv, mockFetch, { log: { warn } });

    expect(client.peek(GetItem, { id: '1' })).toBeUndefined();
    expect(client.queryInstances.size).toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cache may be corrupted'), expect.anything());
    expect(kv.getString(valueKeyFor(key))).toBeUndefined();
  });

  it('neither fetches nor subscribes when called inside or outside a reactive computation', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-live/1', { name: 'Cached' });
    await persist(kv, mockFetch, GetLiveItem, { id: '1' });
    subscribe.mockClear();

    const client = makeClient(kv, mockFetch);
    const w = watcher(() => client.peek(GetLiveItem, { id: '1' })?.value.name);
    const dispose = w.addListener(() => {});
    expect(w.value).toBe('Cached');
    expect(client.peek(GetLiveItem, { id: '1' })!.value.name).toBe('Cached');
    await sleep(20);

    expect(mockFetch.calls).toHaveLength(1);
    expect(subscribe).not.toHaveBeenCalled();
    dispose();
  });

  it('returns a fetched value with its updatedAt, stale after staleTime or an invalidation', async () => {
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-fresh/1', { name: 'Fetched' });
    const client = makeClient(new MemoryPersistentStore(), mockFetch);
    const fetched = inContext(client, () => fetchQuery(GetFreshItem, { id: '1' }));
    const before = Date.now();
    const dispose = activate(client, () => fetched.value);
    await fetched;
    dispose();

    const peeked = client.peek(GetFreshItem, { id: '1' })!;
    expect(peeked.value).toBe(fetched.value);
    expect(peeked.updatedAt).toBeGreaterThanOrEqual(before);
    expect(peeked.isStale).toBe(false);

    vi.spyOn(Date, 'now').mockReturnValue(peeked.updatedAt + 60_000);
    expect(client.peek(GetFreshItem, { id: '1' })!.isStale).toBe(true);
    vi.restoreAllMocks();

    client.invalidateQueries([GetFreshItem]);
    expect(client.peek(GetFreshItem, { id: '1' })).toEqual({ ...peeked, isStale: true });
  });

  it('loads a persisted entry within cacheTime from a sync store, and the query is collected unread', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-gc0/1', { name: 'Cached' });
    await persist(kv, mockFetch, GetItemGc0, { id: '1' });
    const key = queryKeyForClass(GetItemGc0, { id: '1' });
    const client = makeClient(kv, mockFetch);

    const peeked = client.peek(GetItemGc0, { id: '1' })!;
    expect(peeked.value.name).toBe('Cached');
    expect(peeked.updatedAt).toBe(kv.getNumber(updatedAtKeyFor(key)));
    expect(peeked.isStale).toBe(true);
    // gcTime 0 collects on the next task.
    await sleep(20);
    expect(client.queryInstances.has(key)).toBe(false);

    kv.setNumber(updatedAtKeyFor(key), 1);
    expect(client.peek(GetItemGc0, { id: '1' })).toBeUndefined();

    kv.setNumber(updatedAtKeyFor(key), Date.now());
    client.destroy();
    expect(client.peek(GetItemGc0, { id: '1' })).toBeUndefined();
    expect(client.queryInstances.size).toBe(0);
    expect(mockFetch.calls).toHaveLength(1);
  });

  it('leaves a query paused offline to its mounted reader, without loading or collecting it', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-gc0/1', { name: 'Fetched' }, { delay: 50 });
    const networkManager = new NetworkManager(true);
    const client = makeClient(kv, mockFetch, { networkManager });
    const fetched = inContext(client, () => fetchQuery(GetItemGc0, { id: '1' }));
    const dispose = activate(client, () => fetched.value);

    // Offline while the first fetch is in flight; another client fills the shared store.
    networkManager.setNetworkStatus(false);
    await sleep(10);
    const writerFetch = createMockFetch();
    writerFetch.get('/peek-gc0/1', { name: 'Stored' });
    await persist(kv, writerFetch, GetItemGc0, { id: '1' });

    expect(client.peek(GetItemGc0, { id: '1' })).toBeUndefined();
    await sleep(20);
    expect(inContext(client, () => fetchQuery(GetItemGc0, { id: '1' }))).toBe(fetched);
    dispose();
  });

  it('returns undefined with an async store, and starts no load that later applies or fetches', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-item/1', { name: 'Cached' });
    await persist(kv, mockFetch, GetItem, { id: '1' });
    const inner = new SyncQueryStore(kv);
    const load = vi.spyOn(inner, 'loadQuery');
    const client = makeClient(kv, mockFetch, { store: asyncReads(inner) });

    // The first load shows the store is async. Later peeks don't read it.
    expect(client.peek(GetItem, { id: '1' })).toBeUndefined();
    expect(client.peek(GetItem, { id: '1' })).toBeUndefined();
    await sleep(30);

    expect(load).toHaveBeenCalledTimes(1);
    expect(client.queryInstances.size).toBe(0);
    expect(mockFetch.calls).toHaveLength(1);
  });

  it("doesn't carry an invalidation of old Signal params to the next key's fresh cache before activation", async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-fresh/1', { name: 'One' });
    mockFetch.get('/peek-fresh/2', { name: 'Two' });
    await persist(kv, mockFetch, GetFreshItem, { id: '1' });
    await persist(kv, mockFetch, GetFreshItem, { id: '2' });

    const client = makeClient(kv, mockFetch);
    const params = { id: signal('1') };
    const peeked = inContext(client, () => peekQuery(GetFreshItem, params));
    const disposePeek = activate(client, () => peeked.value?.name);
    expect(peeked.value!.name).toBe('One');

    client.invalidateQueries([GetFreshItem]);
    params.id.value = '2';
    await expect.poll(() => peeked.value?.name).toBe('Two');
    expect(client.peek(GetFreshItem, params)!.isStale).toBe(false);

    const fetched = inContext(client, () => fetchQuery(GetFreshItem, params));
    activate(client, () => fetched.value);
    disposePeek();
    await sleep(20);
    expect(fetched.value!.name).toBe('Two');
    expect(mockFetch.calls).toHaveLength(2);
  });

  it('hands a persisted hit to a reader that mounts later, which refetches only if stale', async () => {
    const kv = new MemoryPersistentStore();
    const mockFetch = createMockFetch();
    mockFetch.get('/peek-fresh/1', { name: 'One' });
    mockFetch.get('/peek-fresh/2', { name: 'Two' });
    mockFetch.get('/peek-fresh/2', { name: 'Two refetched' });
    await persist(kv, mockFetch, GetFreshItem, { id: '1' });
    await persist(kv, mockFetch, GetFreshItem, { id: '2' });
    kv.setNumber(updatedAtKeyFor(queryKeyForClass(GetFreshItem, { id: '2' })), Date.now() - 120_000);
    const store = new SyncQueryStore(kv);
    const load = vi.spyOn(store, 'loadQuery');
    const client = makeClient(kv, mockFetch, { store });

    for (const id of ['1', '2']) {
      const peeked = client.peek(GetFreshItem, { id })!;
      const fetched = inContext(client, () => fetchQuery(GetFreshItem, { id }));
      activate(client, () => fetched.value);
      expect(fetched.value).toBe(peeked.value);
    }
    await expect.poll(() => mockFetch.calls).toHaveLength(3);
    await sleep(20);

    expect(load).toHaveBeenCalledTimes(2);
    expect(mockFetch.calls).toHaveLength(3);
    expect(mockFetch.calls[2].url).toContain('/peek-fresh/2');
  });
});
