import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { reactive, watcher, withContexts } from 'signalium';
import { t } from '../typeDefs.js';
import { Entity } from '../proxy.js';
import { RESTQuery, RESTMutation, RESTQueryAdapter } from '../rest/index.js';
import { fetchQuery, peekQuery } from '../query.js';
import { getMutation } from '../mutation.js';
import { QueryClient, QueryClientContext } from '../QueryClient.js';
import { SyncQueryStore, type MemoryPersistentStore } from '../stores/sync.js';
import { createTestClient, setupTestClient, testWithClient } from './utils.js';

class ResetPost extends Entity {
  __typename = t.typename('ResetPost');
  id = t.id;
  title = t.string;
  liked = t.boolean;
}

class GetPost extends RESTQuery {
  readonly path = '/post';
  readonly result = { post: t.entity(ResetPost) };
}

// The next session loads the same entity through another query, so nothing is restored from the store.
class GetPostAgain extends RESTQuery {
  readonly path = '/post/again';
  readonly result = { post: t.entity(ResetPost) };
  readonly config = { staleTime: 60_000 };
}

class SetLiked extends RESTMutation {
  readonly path = '/like';
  readonly params = { id: t.id, liked: t.boolean };
  readonly optimisticUpdates = true;
  readonly config = { retry: false as const };
  readonly effects = { updates: [[ResetPost, { id: this.params.id, liked: this.params.liked }] as const] };
}

const post = { __typename: 'ResetPost', id: '1', title: 'Hello', liked: false };

/** Settles its first cache read only when the test calls `resolve` or `reject`. */
class HeldLoadStore extends SyncQueryStore {
  resolve: (() => void) | undefined;
  reject: ((error: Error) => void) | undefined;

  override loadQuery(...args: Parameters<SyncQueryStore['loadQuery']>): any {
    const loaded = super.loadQuery(...args);
    if (this.resolve !== undefined) return Promise.resolve(loaded);
    return new Promise((resolve, reject) => {
      this.resolve = () => resolve(loaded);
      this.reject = reject;
    });
  }
}

describe('QueryClient.reset()', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(async () => {
    // A flush left on the fake clock would hold Signalium's flush for the next test.
    await vi.runAllTimersAsync();
    vi.useRealTimers();
  });

  const getClient = setupTestClient();

  it('does not roll back a field in the next session when a call from before fails', async () => {
    const { client, mockFetch } = getClient();
    mockFetch.get('/post', { post });
    mockFetch.get('/post/again', { post: { ...post, liked: true } });
    mockFetch.post('/like', {}, { error: new Error('offline'), delay: 10 });

    await testWithClient(client, async () => {
      const { post: before } = await fetchQuery(GetPost);
      const pending = getMutation(SetLiked).run({ id: '1', liked: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(before.liked).toBe(true);

      client.reset();
      const { post: entity } = await fetchQuery(GetPostAgain);
      expect(entity.liked).toBe(true);

      const settled = expect(pending).rejects.toThrow('offline');
      await vi.advanceTimersByTimeAsync(10);
      await settled;
      expect(entity.liked).toBe(true);
    });
  });

  it('rolls a call of the next session back to its own values', async () => {
    const { client, mockFetch } = getClient();

    class Retitle extends RESTMutation {
      readonly path = '/retitle';
      readonly params = { id: t.id, title: t.string };
      readonly optimisticUpdates = true;
      readonly config = { retry: false as const };
      readonly effects = { updates: [[ResetPost, { id: this.params.id, title: this.params.title }] as const] };
    }

    mockFetch.get('/post', { post });
    mockFetch.get('/post/again', { post: { ...post, title: 'Fresh' } });
    mockFetch.post('/retitle', {}, { error: new Error('offline'), delay: 50 });
    mockFetch.post('/retitle', {}, { error: new Error('offline'), delay: 10 });

    await testWithClient(client, async () => {
      await fetchQuery(GetPost);
      const stale = getMutation(Retitle).run({ id: '1', title: 'Stale' });
      await vi.advanceTimersByTimeAsync(0);

      client.reset();
      const { post: entity } = await fetchQuery(GetPostAgain);
      const pending = getMutation(Retitle).run({ id: '1', title: 'Next' });
      await vi.advanceTimersByTimeAsync(0);
      expect(entity.title).toBe('Next');

      const settled = expect(pending).rejects.toThrow('offline');
      await vi.advanceTimersByTimeAsync(10);
      await settled;
      expect(entity.title).toBe('Fresh');

      const staleSettled = expect(stale).rejects.toThrow('offline');
      await vi.advanceTimersByTimeAsync(40);
      await staleSettled;
      expect(entity.title).toBe('Fresh');
    });
  });

  it('does not remove an entity the next session loaded when a create from before fails', async () => {
    const { client, mockFetch } = getClient();

    class ResetItem extends Entity {
      __typename = t.typename('ResetItem');
      id = t.id;
      listId = t.string;
      name = t.string;
    }

    class ResetList extends Entity {
      __typename = t.typename('ResetList');
      id = t.id;
      items = t.liveArray(ResetItem, { constraints: { listId: (this as any).id } });
    }

    class GetList extends RESTQuery {
      readonly path = '/list';
      readonly result = { list: t.entity(ResetList) };
    }

    class GetListAgain extends RESTQuery {
      readonly path = '/list/again';
      readonly result = { list: t.entity(ResetList) };
    }

    class AddItem extends RESTMutation {
      readonly path = '/items';
      readonly params = { id: t.id, listId: t.string, name: t.string };
      readonly optimisticUpdates = true;
      readonly config = { retry: false as const };
      readonly effects = {
        creates: [
          [
            ResetItem,
            { __typename: 'ResetItem', id: this.params.id, listId: this.params.listId, name: this.params.name },
          ] as const,
        ],
      };
    }

    const a = { __typename: 'ResetItem', id: 'a', listId: 'l1', name: 'A' };
    const b = { __typename: 'ResetItem', id: 'b', listId: 'l1', name: 'B' };
    mockFetch.get('/list', { list: { __typename: 'ResetList', id: 'l1', items: [a] } });
    mockFetch.get('/list/again', { list: { __typename: 'ResetList', id: 'l1', items: [a, b] } });
    mockFetch.post('/items', {}, { error: new Error('offline'), delay: 10 });

    await testWithClient(client, async () => {
      await fetchQuery(GetList);
      const pending = getMutation(AddItem).run({ id: 'b', listId: 'l1', name: 'B' });
      await vi.advanceTimersByTimeAsync(0);

      client.reset();
      const { list } = await fetchQuery(GetListAgain);
      const names = reactive(() => list.items.map(i => i.name));
      expect(names()).toEqual(['A', 'B']);

      const settled = expect(pending).rejects.toThrow('offline');
      await vi.advanceTimersByTimeAsync(10);
      await settled;
      expect(names()).toEqual(['A', 'B']);
    });
  });

  it('does not route an entity back into the next session when a delete from before fails', async () => {
    const { client, mockFetch } = getClient();

    class RerouteItem extends Entity {
      __typename = t.typename('RerouteItem');
      id = t.id;
      listId = t.string;
      name = t.string;
    }

    class RerouteList extends Entity {
      __typename = t.typename('RerouteList');
      id = t.id;
      items = t.liveArray(RerouteItem, { constraints: { listId: (this as any).id } });
    }

    class GetRerouteList extends RESTQuery {
      readonly path = '/list';
      readonly result = { list: t.entity(RerouteList) };
    }

    // The next session reads the deleted item on its own, outside the list.
    class GetRerouteListAndItem extends RESTQuery {
      readonly path = '/list/again';
      readonly result = { list: t.entity(RerouteList), item: t.entity(RerouteItem) };
    }

    class RemoveItem extends RESTMutation {
      readonly path = '/items/remove';
      readonly params = { id: t.id };
      readonly optimisticUpdates = true;
      readonly config = { retry: false as const };
      readonly effects = { deletes: [[RerouteItem, this.params.id] as const] };
    }

    const a = { __typename: 'RerouteItem', id: 'a', listId: 'l1', name: 'A' };
    const b = { __typename: 'RerouteItem', id: 'b', listId: 'l1', name: 'B' };
    mockFetch.get('/list', { list: { __typename: 'RerouteList', id: 'l1', items: [a, b] } });
    mockFetch.get('/list/again', { list: { __typename: 'RerouteList', id: 'l1', items: [a] }, item: b });
    mockFetch.post('/items/remove', {}, { error: new Error('offline'), delay: 10 });

    await testWithClient(client, async () => {
      await fetchQuery(GetRerouteList);
      const pending = getMutation(RemoveItem).run({ id: 'b' });
      await vi.advanceTimersByTimeAsync(0);

      client.reset();
      const { list, item } = await fetchQuery(GetRerouteListAndItem);
      const names = reactive(() => list.items.map(i => i.name));
      expect(names()).toEqual(['A']);

      const settled = expect(pending).rejects.toThrow('offline');
      await vi.advanceTimersByTimeAsync(10);
      await settled;
      expect(names()).toEqual(['A']);
      expect(item.name).toBe('B');
    });
  });

  it('applies no effects or invalidations from an optimistic call from before that succeeds', async () => {
    const { client, mockFetch } = getClient();

    class Rename extends RESTMutation {
      readonly path = '/rename';
      readonly params = { id: t.id, title: t.string };
      readonly result = { post: t.object({ __typename: t.string, id: t.id, title: t.string }) };
      readonly optimisticUpdates = true;
      readonly effects = {
        updates: [
          [ResetPost, { id: this.params.id, title: this.params.title }] as const,
          [ResetPost, this.result.post] as const,
        ],
        invalidates: [GetPostAgain],
      };
    }

    mockFetch.get('/post', { post });
    mockFetch.get('/post/again', { post: { ...post, title: 'Fresh' } });
    mockFetch.post('/rename', { post: { __typename: 'ResetPost', id: '1', title: 'Server' } }, { delay: 10 });

    await testWithClient(client, async () => {
      await fetchQuery(GetPost);
      const pending = getMutation(Rename).run({ id: '1', title: 'Optimistic' });
      await vi.advanceTimersByTimeAsync(0);

      client.reset();
      const { post: entity } = await fetchQuery(GetPostAgain);

      await vi.advanceTimersByTimeAsync(10);
      expect(await pending).toMatchObject({ post: { title: 'Server' } });
      expect(entity.title).toBe('Fresh');
      expect(client.peek(GetPostAgain)?.isStale).toBe(false);
    });
  });

  it('applies no effects from a non-optimistic call from before that succeeds', async () => {
    const { client, mockFetch } = getClient();

    class SetLikedLater extends RESTMutation {
      readonly path = '/like';
      readonly params = { id: t.id, liked: t.boolean };
      readonly effects = { updates: [[ResetPost, { id: this.params.id, liked: this.params.liked }] as const] };
    }

    mockFetch.get('/post', { post });
    mockFetch.get('/post/again', { post });
    mockFetch.post('/like', {}, { delay: 10 });

    await testWithClient(client, async () => {
      await fetchQuery(GetPost);
      const pending = getMutation(SetLikedLater).run({ id: '1', liked: true });
      await vi.advanceTimersByTimeAsync(0);

      client.reset();
      const { post: entity } = await fetchQuery(GetPostAgain);

      await vi.advanceTimersByTimeAsync(10);
      await pending;
      expect(entity.liked).toBe(false);
    });
  });

  it('applies no optimistic write from a call run just before the reset', async () => {
    const { client, mockFetch } = getClient();

    class GetCachedPost extends RESTQuery {
      readonly path = '/post';
      readonly result = { post: t.entity(ResetPost) };
      readonly config = { staleTime: 60_000 };
    }

    mockFetch.get('/post', { post });
    mockFetch.post('/like', {}, { error: new Error('offline'), delay: 10 });

    await testWithClient(client, async () => {
      await fetchQuery(GetCachedPost);
      const pending = getMutation(SetLiked).run({ id: '1', liked: true });
      client.reset();
      // The next session reads the entity from the store before the call's first microtask.
      const entity = client.peek(GetCachedPost)!.value.post;
      await vi.advanceTimersByTimeAsync(0);
      expect(entity.liked).toBe(false);

      const settled = expect(pending).rejects.toThrow('offline');
      await vi.advanceTimersByTimeAsync(10);
      await settled;
      expect(entity.liked).toBe(false);
    });
  });

  describe('a query from before', () => {
    let subscribed = 0;

    class GetLivePost extends RESTQuery {
      readonly path = '/post';
      readonly result = { post: t.entity(ResetPost) };

      getConfig() {
        return {
          subscribe: () => {
            subscribed++;
            return () => {
              subscribed--;
            };
          },
        };
      }
    }

    beforeEach(() => {
      subscribed = 0;
    });

    /** A client reading `kv` through a `HeldLoadStore`, which holds an old session's `GetLivePost`. */
    async function heldClient() {
      const { client: seed, mockFetch, kv } = getClient();
      mockFetch.get('/post', { post: { ...post, title: 'Old session' } });
      await testWithClient(seed, async () => {
        await fetchQuery(GetLivePost);
      });
      seed.destroy();
      mockFetch.reset();
      const store = new HeldLoadStore(kv);
      const client = new QueryClient({
        store,
        adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
      });
      return { client, store, kv, mockFetch };
    }

    const storedTitle = (kv: MemoryPersistentStore): string | undefined => {
      const reader = new QueryClient({ store: new SyncQueryStore(kv), adapters: [new RESTQueryAdapter()] });
      const title = reader.peek(GetLivePost)?.value.post.title;
      reader.destroy();
      return title;
    };

    it('does not apply its cache read to the next session, or start from it', async () => {
      const { client, store, mockFetch } = await heldClient();
      mockFetch.get('/post', { post: { ...post, title: 'Old session' } });
      mockFetch.get('/post/again', { post: { ...post, title: 'Next session' } });

      try {
        await testWithClient(client, async () => {
          const aborted = expect(fetchQuery(GetLivePost)).rejects.toThrow();
          client.reset();
          await aborted;

          store.resolve!();
          await vi.advanceTimersByTimeAsync(0);
          expect((client as any).entityMap.instances.size).toBe(0);

          const { post: entity } = await fetchQuery(GetPostAgain);
          expect(entity.title).toBe('Next session');
          expect(mockFetch.calls.map(c => c.url)).toEqual(['http://localhost/post/again']);
          expect(subscribed).toBe(0);
        });
      } finally {
        client.destroy();
      }
    });

    it('does not delete what the next session saved when its cache read fails', async () => {
      const { client, store, kv, mockFetch } = await heldClient();
      mockFetch.get('/post', { post: { ...post, title: 'Next session' } }, { delay: 10 });

      try {
        await testWithClient(client, async () => {
          const aborted = expect(fetchQuery(GetLivePost)).rejects.toThrow();
          client.reset();
          await aborted;
          await fetchQuery(GetLivePost);
          await vi.advanceTimersByTimeAsync(10);
          expect(storedTitle(kv)).toBe('Next session');

          store.reject!(new Error('read failed'));
          await vi.advanceTimersByTimeAsync(0);
          expect(storedTitle(kv)).toBe('Next session');
          await vi.advanceTimersByTimeAsync(10);
          expect(mockFetch.calls).toHaveLength(1);
        });
      } finally {
        client.destroy();
      }
    });

    it('does not delete what the next session saved when its disabled read fails', async () => {
      const { client, store, kv, mockFetch } = await heldClient();
      mockFetch.get('/post', { post: { ...post, title: 'Next session' } }, { delay: 10 });

      try {
        await testWithClient(client, async () => {
          // What `useQuery(..., { enabled: false })` reads.
          expect(peekQuery(GetLivePost, undefined).isPending).toBe(true);
          client.reset();
          await fetchQuery(GetLivePost);
          await vi.advanceTimersByTimeAsync(10);
          expect(storedTitle(kv)).toBe('Next session');

          store.reject!(new Error('read failed'));
          await vi.advanceTimersByTimeAsync(0);
          expect(storedTitle(kv)).toBe('Next session');
        });
      } finally {
        client.destroy();
      }
    });

    it("does not evict the next session's query when its reader unmounts later", async () => {
      const { client, mockFetch } = createTestClient({ evictionMultiplier: 0.001 });
      mockFetch.get('/post', { post });
      // Reads the query the way a mounted component does, until the returned unmount.
      const mount = () => {
        const w = withContexts([[QueryClientContext, client]], () => watcher(() => fetchQuery(GetLivePost).value));
        const unmount = w.addListener(() => {});
        void w.value;
        return unmount;
      };

      try {
        const before = mount();
        await vi.advanceTimersByTimeAsync(0);
        client.reset();
        const next = mount();
        await vi.advanceTimersByTimeAsync(0);
        expect(subscribed).toBe(1);

        before();
        // Past two ticks of the default 5-minute GC bucket at this multiplier.
        await vi.advanceTimersByTimeAsync(1000);
        expect(subscribed).toBe(1);
        next();
      } finally {
        client.destroy();
      }
    });

    it('fetches and writes nothing when read again after the reset, and keeps its last value', async () => {
      const { client, mockFetch } = getClient();
      mockFetch.get('/post', { post: { ...post, title: 'Old session' } });
      mockFetch.get('/post/again', { post: { ...post, title: 'Next session' } });
      // What the kept query would fetch if it ran.
      mockFetch.get('/post', { post: { ...post, title: 'Stale' } });
      const kept = withContexts([[QueryClientContext, client]], () => fetchQuery(GetLivePost));
      // Reads the kept promise the way a mounted component does, until `unmount`.
      const mount = () => {
        const w = watcher(() => kept.value?.post.title);
        const unmount = w.addListener(() => {});
        void w.value;
        return { unmount, title: () => w.value };
      };

      const before = mount();
      await vi.advanceTimersByTimeAsync(0);
      expect(before.title()).toBe('Old session');
      before.unmount();
      await vi.advanceTimersByTimeAsync(0);

      client.reset();
      let entity!: { title: string };
      await testWithClient(client, async () => {
        entity = (await fetchQuery(GetPostAgain)).post;
      });
      expect(entity.title).toBe('Next session');

      // Past the reactivation grace, so a live query would refetch.
      await vi.advanceTimersByTimeAsync(60_000);
      const after = mount();
      await vi.advanceTimersByTimeAsync(1000);
      expect(entity.title).toBe('Next session');
      expect(mockFetch.calls.map(c => c.url)).toEqual(['http://localhost/post', 'http://localhost/post/again']);
      expect(subscribed).toBe(0);
      expect(after.title()).toBe('Old session');
      after.unmount();
    });

    it('does not resubscribe when its fetch settles after the reset', async () => {
      const { client, mockFetch } = getClient();
      mockFetch.get('/post', { post }, { delay: 10 });

      await testWithClient(client, async () => {
        const aborted = expect(fetchQuery(GetLivePost)).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(0);
        expect(subscribed).toBe(1);

        client.reset();
        expect(subscribed).toBe(0);
        await vi.advanceTimersByTimeAsync(10);
        await aborted;
        expect(subscribed).toBe(0);
      });
    });
  });

  it("does not evict the next session's query by a GC entry from before", async () => {
    class GetGcPost extends RESTQuery {
      readonly path = '/post';
      readonly result = { post: t.entity(ResetPost) };
      readonly config = { gcTime: 1 };
    }

    const { client, mockFetch } = createTestClient({ evictionMultiplier: 1 });
    mockFetch.get('/post', { post });
    try {
      const w = withContexts([[QueryClientContext, client]], () => watcher(() => fetchQuery(GetGcPost).value));
      const unmount = w.addListener(() => {});
      void w.value;
      await vi.advanceTimersByTimeAsync(0);
      unmount();
      await vi.advanceTimersByTimeAsync(0);
      client.reset();

      // One tick later the entry from before is due. Peeking doesn't activate, so nothing cancels it.
      await vi.advanceTimersByTimeAsync(60_000);
      client.peek(GetGcPost);
      await vi.advanceTimersByTimeAsync(60_000);
      expect((client as any).queryInstances.size).toBe(1);
    } finally {
      client.destroy();
    }
  });

  it('does not count a query whose activation throws as active', async () => {
    // Not registered, and can't be auto-instantiated: activation throws.
    class UnregisteredAdapter extends RESTQueryAdapter {
      constructor() {
        super();
        throw new Error('needs options');
      }
    }

    class GetUnadapted extends RESTQuery {
      static override adapter = UnregisteredAdapter;
      readonly path = '/post';
      readonly result = { post: t.entity(ResetPost) };
    }

    const { client } = getClient();
    const query = withContexts([[QueryClientContext, client]], () => fetchQuery(GetUnadapted));
    const w = watcher(() => query.value);
    const unmount = w.addListener(() => {});
    expect(() => w.value).toThrow('No adapter registered');
    expect(client.activeQueries.size).toBe(0);
    unmount();
  });

  it('does not apply a late subscription push after the reset', async () => {
    const { client, mockFetch } = createTestClient();
    mockFetch.get('/live-post', { post: { ...post, title: 'Old' } });
    mockFetch.get('/post/again', { post: { ...post, title: 'Next' } });
    let push: ((event: any) => void) | undefined;

    class GetPushedPost extends RESTQuery {
      readonly path = '/live-post';
      readonly result = { post: t.entity(ResetPost) };
      getConfig() {
        return {
          subscribe: (onEvent: (event: any) => void) => {
            push = onEvent;
            return () => {};
          },
        };
      }
    }

    try {
      const query = withContexts([[QueryClientContext, client]], () => fetchQuery(GetPushedPost));
      const w = watcher(() => query.value);
      const unmount = w.addListener(() => {});
      void w.value;
      await vi.advanceTimersByTimeAsync(0);
      expect(push).toBeDefined();

      client.reset();
      let entity!: { title: string };
      await testWithClient(client, async () => {
        entity = (await fetchQuery(GetPostAgain)).post;
      });
      push!({ type: 'update', typename: 'ResetPost', id: '1', data: { id: '1', title: 'Pushed' } });
      expect(entity.title).toBe('Next');
      unmount();
    } finally {
      client.destroy();
    }
  });

  it("does not end the next session's topic when a collected query's reader unmounts after the reset", async () => {
    const { client, mockFetch } = createTestClient({ evictionMultiplier: 1 });
    mockFetch.get('/gc-post', { post });
    mockFetch.get('/gc-post', { post });
    // Tracks topics by name without refcounting, like the wallet's stream adapter.
    const topics = new Set<string>();

    class GetTopicPost extends RESTQuery {
      readonly path = '/gc-post';
      readonly result = { post: t.entity(ResetPost) };
      getConfig() {
        return {
          gcTime: 0,
          subscribe: () => {
            topics.add('post');
            return () => topics.delete('post');
          },
        };
      }
    }

    const mount = (read: () => unknown) => {
      const w = withContexts([[QueryClientContext, client]], () => watcher(read));
      const unmount = w.addListener(() => {});
      void w.value;
      return unmount;
    };

    try {
      const kept = withContexts([[QueryClientContext, client]], () => fetchQuery(GetTopicPost));
      const first = mount(() => kept.value);
      await vi.advanceTimersByTimeAsync(0);
      first();
      await vi.advanceTimersByTimeAsync(100);
      expect(client.queryInstances.size).toBe(0);
      // Collected, then read again: live but out of `queryInstances`.
      const before = mount(() => kept.value);
      await vi.advanceTimersByTimeAsync(0);
      expect(topics.has('post')).toBe(true);

      client.reset();
      const next = mount(() => fetchQuery(GetTopicPost).value);
      await vi.advanceTimersByTimeAsync(0);
      expect(topics.has('post')).toBe(true);

      before();
      await vi.advanceTimersByTimeAsync(0);
      expect(topics.has('post')).toBe(true);
      next();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.activeQueries.size).toBe(0);
    } finally {
      client.destroy();
    }
  });

  it('keeps the client usable through the same adapter, and rejects a query in flight', async () => {
    const { client, mockFetch } = getClient();
    mockFetch.get('/post', { post }, { delay: 10 });
    mockFetch.get('/post/again', { post: { ...post, title: 'Fresh' } });
    const adapter = client.getAdapter(RESTQueryAdapter);

    await testWithClient(client, async () => {
      const inFlight = fetchQuery(GetPost);
      const aborted = expect(inFlight).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(0);

      client.reset();
      await vi.advanceTimersByTimeAsync(10);
      await aborted;

      const { post: entity } = await fetchQuery(GetPostAgain);
      expect(entity.title).toBe('Fresh');
      expect(client.getAdapter(RESTQueryAdapter)).toBe(adapter);
      expect(mockFetch.calls.map(c => c.url)).toEqual(['http://localhost/post', 'http://localhost/post/again']);
    });
  });
});
