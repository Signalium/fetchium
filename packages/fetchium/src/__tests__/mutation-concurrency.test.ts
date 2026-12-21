import { describe, it, expect } from 'vitest';
import { getContext, withContexts } from 'signalium';
import { QueryClientContext } from '../QueryClient.js';
import { t } from '../typeDefs.js';
import { Entity } from '../proxy.js';
import { RESTQuery, RESTMutation } from '../rest/index.js';
import { fetchQuery } from '../query.js';
import { getMutation } from '../mutation.js';
import { setupTestClient, sleep, testWithClient } from './utils.js';

const GUARD_MESSAGE = 'A mutation is already in progress. Await the previous call before starting a new one.';

class OptPost extends Entity {
  __typename = t.typename('OptPost');
  id = t.id;
  title = t.string;
  liked = t.boolean;
  editedAt = t.format('date');
}

class GetOptPost extends RESTQuery {
  readonly path = '/post';
  readonly result = { post: t.entity(OptPost) };
}

class Retitle extends RESTMutation {
  readonly path = '/retitle';
  readonly params = { id: t.id, title: t.string };
  readonly optimisticUpdates = true;
  readonly config = { retry: false as const };
  readonly effects = { updates: [[OptPost, { id: this.params.id, title: this.params.title }] as const] };
}

class CreateItem extends RESTMutation {
  readonly path = '/items';
  readonly params = { id: t.string };
  readonly body = { id: this.params.id };
}

const post = { __typename: 'OptPost', id: '1', title: 'Hello', liked: false, editedAt: '2026-10-01' };

const bodies = (calls: Array<{ options: RequestInit }>) => calls.map(c => JSON.parse(c.options.body as string));
const mutationCalls = (calls: Array<{ url: string; options: RequestInit }>, path: string) =>
  calls.filter(c => c.url.includes(path) && c.options.method?.toUpperCase() === 'POST');

describe('Mutation concurrency', () => {
  const getClient = setupTestClient();

  describe('non-optimistic overlap', () => {
    it('refuses the second call without rejecting the first or clobbering shared state', async () => {
      const { client, mockFetch } = getClient();
      mockFetch.post('/items', { id: 1 }, { delay: 20 });

      await testWithClient(client, async () => {
        const items = getMutation(CreateItem);
        const a = items.run({ id: 'p1' });
        const b = items.run({ id: 'p2' });
        const bRejection = expect(b).rejects.toThrow(GUARD_MESSAGE);
        await sleep(5);
        expect(items.isPending).toBe(true);

        await expect(a).resolves.toEqual({ id: 1 });
        await bRejection;
        const sent = mutationCalls(mockFetch.calls, '/items');
        expect(bodies(sent)).toEqual([{ id: 'p1' }]);
        expect(items.value).toEqual({ id: 1 });
        expect(items.error).toBeUndefined();
        expect(items.isResolved).toBe(true);
        expect(items.isPending).toBe(false);
      });
    });

    it.each([false, true])(
      "runs the request in getMutation's scope, not the caller's (optimistic: %s)",
      async optimistic => {
        const { client, mockFetch } = getClient();
        mockFetch.post('/items', { id: 1 });

        class ScopedCreate extends CreateItem {
          readonly optimisticUpdates = optimistic;
          getBody() {
            return { sameClient: getContext(QueryClientContext) === client };
          }
        }

        const items = withContexts([[QueryClientContext, client]], () => getMutation(ScopedCreate));
        await expect(items.run({ id: 'p1' })).resolves.toEqual({ id: 1 });
        expect(bodies(mutationCalls(mockFetch.calls, '/items'))).toEqual([{ sameClient: true }]);
      },
    );

    it('accepts a new call after a failed one instead of leaving the guard stuck', async () => {
      const { client, mockFetch } = getClient();
      mockFetch.post('/items', {}, { error: new Error('offline') });
      mockFetch.post('/items', { id: 1 });

      await testWithClient(client, async () => {
        const items = getMutation(CreateItem);
        await expect(items.run({ id: 'p1' })).rejects.toThrow('offline');
        await expect(items.run({ id: 'p2' })).resolves.toEqual({ id: 1 });
        expect(bodies(mutationCalls(mockFetch.calls, '/items'))).toEqual([{ id: 'p1' }, { id: 'p2' }]);
      });
    });
  });

  describe('optimistic per-call results', () => {
    it('resolves each overlapping caller with its own response, not the latest call', async () => {
      const { client, mockFetch } = getClient();
      mockFetch.get('/post', { post });
      mockFetch.post('/retitle', { a: 1 }, { delay: 40 });
      mockFetch.post('/retitle', { b: 2 }, { delay: 10 });

      await testWithClient(client, async () => {
        await fetchQuery(GetOptPost);
        const retitle = getMutation(Retitle);
        const a = retitle.run({ id: '1', title: 'First' });
        const b = retitle.run({ id: '1', title: 'Second' });
        await expect(b).resolves.toEqual({ b: 2 });
        await expect(a).resolves.toEqual({ a: 1 });
      });
    });

    it('rejects only the caller whose request failed when a later call succeeds', async () => {
      const { client, mockFetch } = getClient();
      mockFetch.get('/post', { post });
      mockFetch.post('/retitle', {}, { error: new Error('offline'), delay: 40 });
      mockFetch.post('/retitle', { b: 2 }, { delay: 10 });

      await testWithClient(client, async () => {
        await fetchQuery(GetOptPost);
        const retitle = getMutation(Retitle);
        const a = retitle.run({ id: '1', title: 'First' });
        const aRejection = expect(a).rejects.toThrow('offline');
        const b = retitle.run({ id: '1', title: 'Second' });
        await expect(b).resolves.toEqual({ b: 2 });
        await aRejection;
      });
    });
  });

  describe('shared task state across overlap', () => {
    const setup = (a: object, b: object) => {
      const { client, mockFetch } = getClient();
      mockFetch.get('/post', { post });
      mockFetch.post('/retitle', {}, { delay: 50, ...a });
      mockFetch.post('/retitle', {}, { delay: 10, ...b });
      return client;
    };

    it('stays pending until the older call settles and then follows the latest call, not the last to settle', async () => {
      const { client, mockFetch } = getClient();
      mockFetch.get('/post', { post });
      mockFetch.post('/retitle', { a: 1 }, { delay: 50 });
      mockFetch.post('/retitle', { b: 2 }, { delay: 10 });

      await testWithClient(client, async () => {
        await fetchQuery(GetOptPost);
        const retitle = getMutation(Retitle);
        const a = retitle.run({ id: '1', title: 'First' });
        const b = retitle.run({ id: '1', title: 'Second' });
        await b;
        expect(retitle.isPending).toBe(true);
        expect(retitle.value).toBeUndefined();
        await a;
        await sleep();
        expect(retitle.isPending).toBe(false);
        expect(retitle.value).toEqual({ b: 2 });
      });
    });

    it('keeps the latest call error when an older call succeeds after it', async () => {
      const client = setup({}, { error: new Error('latest failed') });

      await testWithClient(client, async () => {
        await fetchQuery(GetOptPost);
        const retitle = getMutation(Retitle);
        const a = retitle.run({ id: '1', title: 'First' });
        const b = retitle.run({ id: '1', title: 'Second' });
        await expect(b).rejects.toThrow('latest failed');
        expect(retitle.isPending).toBe(true);
        await a;
        await sleep();
        expect(retitle.isPending).toBe(false);
        expect(retitle.isRejected).toBe(true);
        expect(retitle.isResolved).toBe(false);
        expect((retitle.error as Error).message).toBe('latest failed');
      });
    });

    it('does not leak an older failure or the earlier success into shared state while a call is pending', async () => {
      const client = setup({ error: new Error('older failed') }, {});

      await testWithClient(client, async () => {
        await fetchQuery(GetOptPost);
        const retitle = getMutation(Retitle);
        const a = retitle.run({ id: '1', title: 'First' });
        const aRejection = expect(a).rejects.toThrow('older failed');
        const b = retitle.run({ id: '1', title: 'Second' });
        await b;
        expect(retitle.isPending).toBe(true);
        expect(retitle.isResolved).toBe(false);
        expect(retitle.isRejected).toBe(false);
        expect(retitle.error).toBeUndefined();

        await aRejection;
        await sleep();
        expect(retitle.isPending).toBe(false);
        expect(retitle.isResolved).toBe(true);
        expect(retitle.isRejected).toBe(false);
        expect(retitle.error).toBeUndefined();
      });
    });

    it('does not let a guard-refused call change shared state or reject the first caller', async () => {
      const { client, mockFetch } = getClient();
      mockFetch.post('/items', { id: 0 });
      mockFetch.post('/items', { id: 1 }, { delay: 20 });

      await testWithClient(client, async () => {
        const items = getMutation(CreateItem);
        await items.run({ id: 'p0' });
        const a = items.run({ id: 'p1' });
        const b = items.run({ id: 'p2' });
        await expect(b).rejects.toThrow(GUARD_MESSAGE);
        expect(items.isPending).toBe(true);
        expect(items.isRejected).toBe(false);
        expect(items.error).toBeUndefined();
        await expect(a).resolves.toEqual({ id: 1 });
        await sleep();
        expect(items.isPending).toBe(false);
        expect(items.isRejected).toBe(false);
        expect(items.error).toBeUndefined();
        expect(items.value).toEqual({ id: 1 });
        expect(bodies(mutationCalls(mockFetch.calls, '/items'))).toEqual([{ id: 'p0' }, { id: 'p1' }]);
      });
    });
  });
});
