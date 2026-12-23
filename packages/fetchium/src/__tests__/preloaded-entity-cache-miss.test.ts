import { describe, it, expect, vi } from 'vitest';
import { hashValue } from 'signalium/utils';
import { MemoryPersistentStore, SyncQueryStore } from '../stores/sync.js';
import { AsyncQueryStore, type AsyncPersistentStore } from '../stores/async.js';
import { valueKeyFor, refCountKeyFor, updatedAtKeyFor } from '../stores/shared.js';
import { QueryClient, type QueryStore } from '../QueryClient.js';
import { t } from '../typeDefs.js';
import { Entity } from '../proxy.js';
import { RESTQuery, RESTQueryAdapter } from '../rest/index.js';
import { fetchQuery, queryKeyForClass } from '../query.js';
import { createMockFetch, sleep, testWithClient } from './utils.js';

class MockAsyncPersistentStore implements AsyncPersistentStore {
  private readonly kv: Record<string, unknown> = Object.create(null);

  async has(key: string): Promise<boolean> {
    return key in this.kv;
  }

  async getString(key: string): Promise<string | undefined> {
    return this.kv[key] as string | undefined;
  }

  async setString(key: string, value: string): Promise<void> {
    this.kv[key] = value;
  }

  async getNumber(key: string): Promise<number | undefined> {
    return this.kv[key] as number | undefined;
  }

  async setNumber(key: string, value: number): Promise<void> {
    this.kv[key] = value;
  }

  async getBuffer(key: string): Promise<Uint32Array | undefined> {
    return this.kv[key] as Uint32Array | undefined;
  }

  async setBuffer(key: string, value: Uint32Array): Promise<void> {
    this.kv[key] = value;
  }

  async delete(key: string): Promise<void> {
    delete this.kv[key];
  }

  async getAllKeys(): Promise<string[]> {
    return Object.keys(this.kv);
  }
}

async function waitForSettled(store: AsyncQueryStore): Promise<void> {
  for (let i = 0; i < 100 && !store.isSettled(); i++) {
    await sleep(5);
  }
  expect(store.isSettled()).toBe(true);
}

describe('Preloaded entity cache miss & refCount lifecycle', () => {
  describe('SyncQueryStore', () => {
    it('treats a missing direct referenced entity as a clean cache miss and discards the stale query', async () => {
      class User extends Entity {
        __typename = t.typename('User');
        id = t.id;
        name = t.string;
      }

      class GetUser extends RESTQuery {
        params = { id: t.id };
        path = `/users/${this.params.id}`;
        result = { user: t.entity(User) };
      }

      const kv = new MemoryPersistentStore();
      const store = new SyncQueryStore(kv);
      const mockFetch = createMockFetch();
      mockFetch.get('/users/1', { user: { __typename: 'User', id: 1, name: 'Alice' } });

      const client1 = new QueryClient({
        store,
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });

      await testWithClient(client1, async () => {
        const result = await fetchQuery(GetUser, { id: '1' });
        expect(result.user.name).toBe('Alice');
      });
      client1.destroy();

      const queryKey = queryKeyForClass(GetUser, { id: '1' });
      const userKey = hashValue(['User', 1]);
      expect(kv.getString(valueKeyFor(queryKey))).toBeDefined();
      expect(kv.getString(valueKeyFor(userKey))).toBeDefined();

      // Simulate missing entity record while query still references it
      kv.delete(valueKeyFor(userKey));

      // Direct store load must return undefined and discard the stale query
      const loaded = store.loadQuery({ statics: { id: 'GET:/users/:id' } } as any, queryKey);
      expect(loaded).toBeUndefined();
      expect(kv.getString(valueKeyFor(queryKey))).toBeUndefined();
      expect(kv.getNumber(updatedAtKeyFor(queryKey))).toBeUndefined();

      // Re-seed corrupted state and verify QueryClient cold start recovers with zero warnings
      mockFetch.reset();
      mockFetch.get('/users/1', { user: { __typename: 'User', id: 1, name: 'Alice' } });
      const clientSeed = new QueryClient({
        store,
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });
      await testWithClient(clientSeed, async () => {
        await fetchQuery(GetUser, { id: '1' });
      });
      clientSeed.destroy();
      kv.delete(valueKeyFor(userKey));

      mockFetch.reset();
      mockFetch.get('/users/1', { user: { __typename: 'User', id: 1, name: 'Fresh Alice' } });
      const warn = vi.fn();
      const client2 = new QueryClient({
        store,
        log: { warn },
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });

      await testWithClient(client2, async () => {
        const result = await fetchQuery(GetUser, { id: '1' });
        expect(result.user.name).toBe('Fresh Alice');
      });

      expect(warn).not.toHaveBeenCalled();
      expect(kv.getString(valueKeyFor(userKey))).toBeDefined();
      client2.destroy();
    });

    it('treats a missing transitive child entity as a clean cache miss', async () => {
      class Leaf extends Entity {
        __typename = t.typename('Leaf');
        id = t.id;
        label = t.string;
      }

      class Branch extends Entity {
        __typename = t.typename('Branch');
        id = t.id;
        leaf = t.entity(Leaf);
      }

      class GetBranch extends RESTQuery {
        params = { id: t.id };
        path = `/branches/${this.params.id}`;
        result = { branch: t.entity(Branch) };
      }

      const kv = new MemoryPersistentStore();
      const store = new SyncQueryStore(kv);
      const mockFetch = createMockFetch();
      mockFetch.get('/branches/1', {
        branch: {
          __typename: 'Branch',
          id: 1,
          leaf: { __typename: 'Leaf', id: 10, label: 'Oak' },
        },
      });

      const client1 = new QueryClient({
        store,
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });
      await testWithClient(client1, async () => {
        const result = await fetchQuery(GetBranch, { id: '1' });
        expect(result.branch.leaf.label).toBe('Oak');
      });
      client1.destroy();

      const leafKey = hashValue(['Leaf', 10]);
      kv.delete(valueKeyFor(leafKey));

      mockFetch.reset();
      mockFetch.get('/branches/1', {
        branch: {
          __typename: 'Branch',
          id: 1,
          leaf: { __typename: 'Leaf', id: 10, label: 'Maple' },
        },
      });
      const warn = vi.fn();
      const client2 = new QueryClient({
        store,
        log: { warn },
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });
      await testWithClient(client2, async () => {
        const result = await fetchQuery(GetBranch, { id: '1' });
        expect(result.branch.leaf.label).toBe('Maple');
      });

      expect(warn).not.toHaveBeenCalled();
      client2.destroy();
    });

    it('does not silently drop array items when a cached array entity is missing', async () => {
      class Item extends Entity {
        __typename = t.typename('Item');
        id = t.id;
        title = t.string;
      }

      class GetItems extends RESTQuery {
        static cache = { cacheTime: 60 };
        path = '/items';
        result = { items: t.array(t.entity(Item)) };
        getConfig() {
          return { staleTime: 60_000 };
        }
      }

      const kv = new MemoryPersistentStore();
      const store = new SyncQueryStore(kv);
      const mockFetch = createMockFetch();
      mockFetch.get('/items', {
        items: [
          { __typename: 'Item', id: 1, title: 'One' },
          { __typename: 'Item', id: 2, title: 'Two' },
          { __typename: 'Item', id: 3, title: 'Three' },
        ],
      });

      const client1 = new QueryClient({
        store,
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });
      await testWithClient(client1, async () => {
        const result = await fetchQuery(GetItems, undefined);
        expect(result.items.map(i => i.title)).toEqual(['One', 'Two', 'Three']);
      });
      client1.destroy();

      // Remove item 2 from persistent store
      kv.delete(valueKeyFor(hashValue(['Item', 2])));

      mockFetch.reset();
      mockFetch.get('/items', {
        items: [
          { __typename: 'Item', id: 1, title: 'One' },
          { __typename: 'Item', id: 2, title: 'Two Fresh' },
          { __typename: 'Item', id: 3, title: 'Three' },
        ],
      });
      const warn = vi.fn();
      const client2 = new QueryClient({
        store,
        log: { warn },
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });
      await testWithClient(client2, async () => {
        const result = await fetchQuery(GetItems, undefined);
        // Must fetch fresh complete list instead of hydrating truncated ['One', 'Three']
        expect(result.items.map(i => i.title)).toEqual(['One', 'Two Fresh', 'Three']);
      });

      expect(warn).not.toHaveBeenCalled();
      client2.destroy();
    });

    it('preserves a child entity when a parent switches from an indirect ref to a direct ref', () => {
      const kv = new MemoryPersistentStore();
      const store = new SyncQueryStore(kv);

      const parentKey = 100;
      const middleKey = 200;
      const leafKey = 300;

      // Initial graph: parent -> middle -> leaf (refCount(middle)=1, refCount(leaf)=1)
      store.saveEntity(leafKey, { id: 300, name: 'Leaf' });
      store.saveEntity(middleKey, { id: 200, leaf: { __entityRef: leafKey } }, new Set([leafKey]));
      store.saveEntity(parentKey, { id: 100, middle: { __entityRef: middleKey } }, new Set([middleKey]));

      expect(kv.getNumber(refCountKeyFor(middleKey))).toBe(1);
      expect(kv.getNumber(refCountKeyFor(leafKey))).toBe(1);

      // Update parent to drop middle and reference leaf directly.
      // Decrementing middle before incrementing leaf would cascade-delete leaf.
      store.saveEntity(parentKey, { id: 100, leaf: { __entityRef: leafKey } }, new Set([leafKey]));

      expect(kv.getString(valueKeyFor(middleKey))).toBeUndefined();
      expect(kv.getNumber(refCountKeyFor(middleKey))).toBeUndefined();
      expect(kv.getString(valueKeyFor(leafKey))).toBeDefined();
      expect(kv.getNumber(refCountKeyFor(leafKey))).toBe(1);
    });

    it('hydrates cleanly on cold start after an entity graph switches from indirect to direct child ref', async () => {
      class Leaf extends Entity {
        __typename = t.typename('GraphLeaf');
        id = t.id;
        value = t.string;
      }

      class Wrapper extends Entity {
        __typename = t.typename('GraphWrapper');
        id = t.id;
        leaf = t.entity(Leaf);
      }

      class Container extends Entity {
        __typename = t.typename('GraphContainer');
        id = t.id;
        wrapper = t.optional(t.entity(Wrapper));
        directLeaf = t.optional(t.entity(Leaf));
      }

      class GetContainer extends RESTQuery {
        static cache = { cacheTime: 60 };
        params = { id: t.id };
        path = `/containers/${this.params.id}`;
        result = { container: t.entity(Container) };
        getConfig() {
          return { staleTime: 60_000 };
        }
      }

      const kv = new MemoryPersistentStore();
      const store = new SyncQueryStore(kv);
      const mockFetch = createMockFetch();
      mockFetch.get('/containers/1', {
        container: {
          __typename: 'GraphContainer',
          id: 1,
          wrapper: {
            __typename: 'GraphWrapper',
            id: 10,
            leaf: { __typename: 'GraphLeaf', id: 100, value: 'Persistent' },
          },
        },
      });

      const client1 = new QueryClient({
        store,
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });

      await testWithClient(client1, async () => {
        const relay = fetchQuery(GetContainer, { id: '1' });
        const initial = await relay;
        expect(initial.container.wrapper?.leaf.value).toBe('Persistent');

        // Refetch where container drops wrapper and references leaf directly
        mockFetch.reset();
        mockFetch.get('/containers/1', {
          container: {
            __typename: 'GraphContainer',
            id: 1,
            directLeaf: { __typename: 'GraphLeaf', id: 100, value: 'Persistent' },
          },
        });
        await (initial as unknown as { __refetch(): Promise<unknown> }).__refetch();
        expect(relay.value!.container.directLeaf?.value).toBe('Persistent');
      });
      client1.destroy();

      // Cold start: must hydrate directly from cache without error or network call
      const fetchSpy = vi.fn(() => {
        throw new Error('Should not refetch fresh cached query');
      });
      const warn = vi.fn();
      const client2 = new QueryClient({
        store,
        log: { warn },
        adapters: [new RESTQueryAdapter({ fetch: fetchSpy as any, baseUrl: 'http://localhost' })],
      });

      await testWithClient(client2, async () => {
        const result = await fetchQuery(GetContainer, { id: '1' });
        expect(result.container.directLeaf?.value).toBe('Persistent');
        expect(result.container.wrapper).toBeUndefined();
      });

      expect(warn).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      client2.destroy();
    });

    it('does not mutate the caller refIds Set in writeValue', () => {
      const kv = new MemoryPersistentStore();
      const store = new SyncQueryStore(kv);

      const parentKey = 10;
      const child1 = 20;
      const child2 = 30;
      store.saveEntity(child1, { id: child1 });
      store.saveEntity(child2, { id: child2 });

      const refs = new Set([child1, child2]);
      store.saveEntity(parentKey, { a: { __entityRef: child1 }, b: { __entityRef: child2 } }, refs);
      expect([...refs]).toEqual([child1, child2]);

      // Passing the same Set again must not drop refs or delete children
      store.saveEntity(parentKey, { a: { __entityRef: child1 }, b: { __entityRef: child2 } }, refs);
      expect([...refs]).toEqual([child1, child2]);
      expect(kv.getString(valueKeyFor(child1))).toBeDefined();
      expect(kv.getString(valueKeyFor(child2))).toBeDefined();
      expect(kv.getNumber(refCountKeyFor(child1))).toBe(1);
      expect(kv.getNumber(refCountKeyFor(child2))).toBe(1);
    });
  });

  describe('AsyncQueryStore', () => {
    function createAsyncStore() {
      const delegate = new MockAsyncPersistentStore();
      const store = new AsyncQueryStore({
        isWriter: true,
        connect: () => ({ sendMessage: () => {} }),
        delegate,
      });
      return { delegate, store };
    }

    it('treats a missing direct or transitive entity as a clean cache miss without deleting the stored key', async () => {
      class Leaf extends Entity {
        __typename = t.typename('AsyncLeaf');
        id = t.id;
        name = t.string;
      }

      class Node extends Entity {
        __typename = t.typename('AsyncNode');
        id = t.id;
        leaf = t.entity(Leaf);
      }

      class GetNode extends RESTQuery {
        params = { id: t.id };
        path = `/nodes/${this.params.id}`;
        result = { node: t.entity(Node) };
      }

      const { delegate, store } = createAsyncStore();
      const mockFetch = createMockFetch();
      mockFetch.get('/nodes/1', {
        node: {
          __typename: 'AsyncNode',
          id: 1,
          leaf: { __typename: 'AsyncLeaf', id: 2, name: 'Initial' },
        },
      });

      const client1 = new QueryClient({
        store,
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });
      await testWithClient(client1, async () => {
        const result = await fetchQuery(GetNode, { id: '1' });
        expect(result.node.leaf.name).toBe('Initial');
      });
      await waitForSettled(store);
      client1.destroy();

      const queryKey = queryKeyForClass(GetNode, { id: '1' });
      const leafKey = hashValue(['AsyncLeaf', 2]);
      await delegate.delete(valueKeyFor(leafKey));

      const loaded = await store.loadQuery({ statics: { id: 'GET:/nodes/:id' } } as any, queryKey);
      expect(loaded).toBeUndefined();
      await waitForSettled(store);

      // loadQuery returns a clean cache miss without enqueuing a destructive DeleteQuery
      expect(await delegate.getString(valueKeyFor(queryKey))).toBeDefined();
      expect(await delegate.getNumber(updatedAtKeyFor(queryKey))).toBeDefined();
    });

    it('does not silently drop array items when a cached array entity is missing', async () => {
      class Entry extends Entity {
        __typename = t.typename('AsyncEntry');
        id = t.id;
        label = t.string;
      }

      class GetEntries extends RESTQuery {
        static cache = { cacheTime: 60 };
        path = '/entries';
        result = { entries: t.array(t.entity(Entry)) };
        getConfig() {
          return { staleTime: 60_000 };
        }
      }

      const { delegate, store } = createAsyncStore();
      const mockFetch = createMockFetch();
      mockFetch.get('/entries', {
        entries: [
          { __typename: 'AsyncEntry', id: 1, label: 'A' },
          { __typename: 'AsyncEntry', id: 2, label: 'B' },
        ],
      });

      const client1 = new QueryClient({
        store,
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });
      await testWithClient(client1, async () => {
        const result = await fetchQuery(GetEntries, undefined);
        expect(result.entries.map(e => e.label)).toEqual(['A', 'B']);
      });
      await waitForSettled(store);
      client1.destroy();

      await delegate.delete(valueKeyFor(hashValue(['AsyncEntry', 2])));

      mockFetch.reset();
      mockFetch.get('/entries', {
        entries: [
          { __typename: 'AsyncEntry', id: 1, label: 'A' },
          { __typename: 'AsyncEntry', id: 2, label: 'B Fresh' },
        ],
      });
      const warn = vi.fn();
      const client2 = new QueryClient({
        store,
        log: { warn },
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });
      await testWithClient(client2, async () => {
        const result = await fetchQuery(GetEntries, undefined);
        expect(result.entries.map(e => e.label)).toEqual(['A', 'B Fresh']);
      });

      expect(warn).not.toHaveBeenCalled();
      client2.destroy();
    });

    it('preserves a child entity when a parent switches from an indirect ref to a direct ref', async () => {
      const { delegate, store } = createAsyncStore();

      const parentKey = 100;
      const middleKey = 200;
      const leafKey = 300;

      store.saveEntity(leafKey, { id: 300, name: 'Leaf' });
      store.saveEntity(middleKey, { id: 200, leaf: { __entityRef: leafKey } }, new Set([leafKey]));
      store.saveEntity(parentKey, { id: 100, middle: { __entityRef: middleKey } }, new Set([middleKey]));
      await waitForSettled(store);

      expect(await delegate.getNumber(refCountKeyFor(middleKey))).toBe(1);
      expect(await delegate.getNumber(refCountKeyFor(leafKey))).toBe(1);

      store.saveEntity(parentKey, { id: 100, leaf: { __entityRef: leafKey } }, new Set([leafKey]));
      await waitForSettled(store);

      expect(await delegate.getString(valueKeyFor(middleKey))).toBeUndefined();
      expect(await delegate.getNumber(refCountKeyFor(middleKey))).toBeUndefined();
      expect(await delegate.getString(valueKeyFor(leafKey))).toBeDefined();
      expect(await delegate.getNumber(refCountKeyFor(leafKey))).toBe(1);
    });

    it('does not delete a newer SaveQuery when a stale loadQuery hits a missing entity mid-preload', async () => {
      const { delegate, store } = createAsyncStore();
      const queryDef = { statics: { id: 'GET:/items/:id', cache: { cacheTime: 60 } } } as any;
      const queryKey = 1001;
      const oldLeafKey = 2001;
      const newLeafKey = 2002;
      const t1 = Date.now() - 1000;
      const t2 = Date.now();

      store.saveEntity(oldLeafKey, { __typename: 'Item', id: 1, name: 'Old' });
      store.saveQuery(queryDef, queryKey, { item: { __entityRef: oldLeafKey } }, t1, new Set([oldLeafKey]));
      await waitForSettled(store);

      // Intercept preloadEntities right before reading oldLeafKey
      let releaseRead!: () => void;
      const readPaused = new Promise<void>(resolve => {
        const origGetString = delegate.getString.bind(delegate);
        delegate.getString = async (key: string) => {
          if (key === valueKeyFor(oldLeafKey)) {
            delegate.getString = origGetString;
            resolve();
            await new Promise<void>(r => {
              releaseRead = r;
            });
          }
          return origGetString(key);
        };
      });

      const staleLoadPromise = store.loadQuery(queryDef, queryKey);
      await readPaused;

      // While loadQuery is mid-preload, a newer SaveQuery(K) replaces the refs and deletes oldLeafKey
      store.saveEntity(newLeafKey, { __typename: 'Item', id: 2, name: 'Fresh' });
      store.saveQuery(queryDef, queryKey, { item: { __entityRef: newLeafKey } }, t2, new Set([newLeafKey]));
      await waitForSettled(store);

      expect(await delegate.getString(valueKeyFor(oldLeafKey))).toBeUndefined();

      // Resume stale reader: it sees oldLeafKey missing and returns undefined without deleting K
      releaseRead();
      expect(await staleLoadPromise).toBeUndefined();
      await waitForSettled(store);

      // Fresh value, updatedAt, and newLeafKey must survive intact
      expect(await delegate.getString(valueKeyFor(queryKey))).toBe(
        JSON.stringify({ item: { __entityRef: newLeafKey } }),
      );
      expect(await delegate.getNumber(updatedAtKeyFor(queryKey))).toBe(t2);
      expect(await delegate.getString(valueKeyFor(newLeafKey))).toBeDefined();

      // Subsequent loadQuery returns the fresh cached entry
      const freshLoaded = await store.loadQuery(queryDef, queryKey);
      expect(freshLoaded).toBeDefined();
      expect(freshLoaded?.updatedAt).toBe(t2);
      expect(freshLoaded?.value).toEqual({ item: { __entityRef: newLeafKey } });
      expect(freshLoaded?.preloadedEntities?.get(newLeafKey)).toEqual({ __typename: 'Item', id: 2, name: 'Fresh' });
    });

    it('does not clobber a concurrent write from another tab sharing the same persistent store', async () => {
      const sharedDelegate = new MockAsyncPersistentStore();
      const tabA = new AsyncQueryStore({
        isWriter: true,
        connect: () => ({ sendMessage: () => {} }),
        delegate: sharedDelegate,
      });
      const tabB = new AsyncQueryStore({
        isWriter: true,
        connect: () => ({ sendMessage: () => {} }),
        delegate: sharedDelegate,
      });

      const queryDef = { statics: { id: 'GET:/shared/:id', cache: { cacheTime: 60 } } } as any;
      const queryKey = 3001;
      const oldEntityKey = 4001;
      const newEntityKey = 4002;
      const t1 = Date.now() - 1000;
      const t2 = Date.now();

      tabA.saveEntity(oldEntityKey, { __typename: 'Shared', id: 1, label: 'TabA-Old' });
      tabA.saveQuery(queryDef, queryKey, { entry: { __entityRef: oldEntityKey } }, t1, new Set([oldEntityKey]));
      await waitForSettled(tabA);

      // Pause tabA right before preloadEntities reads oldEntityKey
      let releaseTabA!: () => void;
      const tabAPaused = new Promise<void>(resolve => {
        const origGetString = sharedDelegate.getString.bind(sharedDelegate);
        sharedDelegate.getString = async (key: string) => {
          if (key === valueKeyFor(oldEntityKey)) {
            sharedDelegate.getString = origGetString;
            resolve();
            await new Promise<void>(r => {
              releaseTabA = r;
            });
          }
          return origGetString(key);
        };
      });

      const tabALoadPromise = tabA.loadQuery(queryDef, queryKey);
      await tabAPaused;

      // Tab B writes a newer SaveQuery(K) to the shared store, cascade-deleting oldEntityKey
      tabB.saveEntity(newEntityKey, { __typename: 'Shared', id: 2, label: 'TabB-Fresh' });
      tabB.saveQuery(queryDef, queryKey, { entry: { __entityRef: newEntityKey } }, t2, new Set([newEntityKey]));
      await waitForSettled(tabB);

      expect(await sharedDelegate.getString(valueKeyFor(oldEntityKey))).toBeUndefined();

      // Resume tabA: it returns undefined without deleting tabB's fresh entry
      releaseTabA();
      expect(await tabALoadPromise).toBeUndefined();
      await waitForSettled(tabA);
      await waitForSettled(tabB);

      expect(await sharedDelegate.getString(valueKeyFor(queryKey))).toBe(
        JSON.stringify({ entry: { __entityRef: newEntityKey } }),
      );
      expect(await sharedDelegate.getNumber(updatedAtKeyFor(queryKey))).toBe(t2);

      const freshFromTabA = await tabA.loadQuery(queryDef, queryKey);
      expect(freshFromTabA?.updatedAt).toBe(t2);
      expect(freshFromTabA?.preloadedEntities?.get(newEntityKey)).toEqual({
        __typename: 'Shared',
        id: 2,
        label: 'TabB-Fresh',
      });
    });
  });

  describe('parseEntities defense-in-depth', () => {
    it('aborts hydration instead of filtering array items when a custom store returns an incomplete preloadedEntities map', async () => {
      class Card extends Entity {
        __typename = t.typename('Card');
        id = t.id;
        title = t.string;
      }

      class GetCards extends RESTQuery {
        static cache = { cacheTime: 60 };
        path = '/cards';
        result = { cards: t.array(t.entity(Card)) };
        getConfig() {
          return { staleTime: 60_000 };
        }
      }

      const card1Key = hashValue(['Card', 1]);
      const card2Key = hashValue(['Card', 2]);
      const rootKey = 999_001;
      const deleteQuery = vi.fn();

      // Custom store returning a preloadedEntities map missing card2Key
      const incompleteStore: QueryStore = {
        loadQuery: () => ({
          value: { __entityRef: rootKey },
          updatedAt: Date.now(),
          refIds: new Set([rootKey, card1Key, card2Key]),
          preloadedEntities: new Map<number, Record<string, unknown>>([
            [rootKey, { cards: [{ __entityRef: card1Key }, { __entityRef: card2Key }] }],
            [card1Key, { __typename: 'Card', id: 1, title: 'Cached 1' }],
          ]),
        }),
        saveQuery: () => {},
        saveEntity: () => {},
        activateQuery: () => {},
        deleteQuery,
      };

      const mockFetch = createMockFetch();
      mockFetch.get('/cards', {
        cards: [
          { __typename: 'Card', id: 1, title: 'Fresh 1' },
          { __typename: 'Card', id: 2, title: 'Fresh 2' },
        ],
      });

      const warn = vi.fn();
      const client = new QueryClient({
        store: incompleteStore,
        log: { warn },
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });

      await testWithClient(client, async () => {
        const result = await fetchQuery(GetCards, undefined);
        // Must NOT silently drop Card 2 and hydrate ['Cached 1']
        expect(result.cards.map(c => c.title)).toEqual(['Fresh 1', 'Fresh 2']);
      });

      expect(deleteQuery).toHaveBeenCalledTimes(1);
      // Should log corrupt cache discard, NOT "Failed to parse array item, filtering out"
      const messages = warn.mock.calls.map(c => c[0]);
      expect(messages).not.toContain('Failed to parse array item, filtering out');
      expect(messages).toContain('Failed to initialize query, the query cache may be corrupted or invalid');
      client.destroy();
    });
  });
});
