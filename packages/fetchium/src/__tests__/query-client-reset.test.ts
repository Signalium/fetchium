import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { reactive } from 'signalium';
import { t } from '../typeDefs.js';
import { Entity } from '../proxy.js';
import { RESTQuery, RESTMutation, RESTQueryAdapter } from '../rest/index.js';
import { fetchQuery } from '../query.js';
import { getMutation } from '../mutation.js';
import { setupTestClient, testWithClient } from './utils.js';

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

describe('QueryClient.reset()', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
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
