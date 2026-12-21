import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { QueryClient } from '../QueryClient.js';
import { SyncQueryStore, MemoryPersistentStore } from '../stores/sync.js';
import { RESTQuery, RESTQueryAdapter, RESTResponseError } from '../rest/index.js';
import { fetchQuery } from '../query.js';
import { NetworkManager } from '../NetworkManager.js';
import type { ShouldRetry } from '../retry.js';
import { createMockFetch, testWithClient } from './utils.js';
import { t } from '../typeDefs.js';

/** The last `this.response` status `getConfig()` saw, as status-based recovery would. */
let configStatus: number | undefined;

// The result validates on an error body, so only the status check can reject it.
class GetProfile extends RESTQuery {
  path = '/profile';
  result = { name: t.optional(t.string), error: t.optional(t.string) };
  config = { retry: { retries: 3, retryDelay: () => 1 } };

  getConfig() {
    this.responseNotifier.consume();
    configStatus = this.response?.status;
    return this.config;
  }
}

class GetItems extends RESTQuery {
  path = '/items';
  result = { items: t.array(t.string), nextPage: t.optional(t.number) };
  fetchNext = { searchParams: { page: this.result.nextPage } };
  config = { retry: false as const };
}

describe('REST query non-2xx responses', () => {
  let mockFetch: ReturnType<typeof createMockFetch>;
  let client: QueryClient;

  function createClient(shouldRetry?: ShouldRetry, fetch: unknown = mockFetch): QueryClient {
    return new QueryClient({
      store: new SyncQueryStore(new MemoryPersistentStore()),
      adapters: [new RESTQueryAdapter({ fetch: fetch as any, baseUrl: 'http://localhost' })],
      networkManager: new NetworkManager(true),
      shouldRetry,
    });
  }

  async function runFailing(): Promise<unknown> {
    let caught: unknown;
    await testWithClient(client, async () => {
      await fetchQuery(GetProfile).catch((error: unknown) => {
        caught = error;
      });
    });
    return caught;
  }

  beforeEach(() => {
    configStatus = undefined;
    mockFetch = createMockFetch();
    client = createClient();
  });

  afterEach(() => {
    client.destroy();
  });

  it.each([400, 500])('rejects a %i with RESTResponseError, leaving the body unread', async status => {
    const response = new Response(JSON.stringify({ error: 'failed' }), { status });
    const json = vi.spyOn(response, 'json');
    client.destroy();
    client = createClient(undefined, async () => response);

    const error = await runFailing();

    expect(error).toBeInstanceOf(RESTResponseError);
    expect((error as RESTResponseError).status).toBe(status);
    expect((error as RESTResponseError).response.bodyUsed).toBe(false);
    expect(json).not.toHaveBeenCalled();
    expect(configStatus).toBe(status);
  });

  it('resolves a 2xx', async () => {
    mockFetch.get('/profile', { name: 'Alice' });

    await testWithClient(client, async () => {
      const result = fetchQuery(GetProfile);
      await result;
      expect(result.value).toMatchObject({ name: 'Alice' });
    });
  });

  it('keeps the cached value when a refetch gets an error response', async () => {
    mockFetch.get('/profile', { name: 'Alice' });
    mockFetch.get('/profile', { error: 'gone' }, { status: 404 });

    await testWithClient(client, async () => {
      const result = fetchQuery(GetProfile);
      await result;
      const error = await result.value!.__refetch().catch((e: unknown) => e);

      expect(error).toBeInstanceOf(RESTResponseError);
      expect(result.value).toMatchObject({ name: 'Alice' });
      expect(result.value?.error).toBeUndefined();
    });
  });

  it('rejects a non-2xx fetchNext page with RESTResponseError', async () => {
    mockFetch.get('/items', { items: ['a'], nextPage: 2 });

    await testWithClient(client, async () => {
      const result = fetchQuery(GetItems);
      await result;
      mockFetch.get('/items', { items: [] }, { status: 500 });
      const error = await result.value!.__fetchNext().catch((e: unknown) => e);

      expect(error).toBeInstanceOf(RESTResponseError);
      expect((error as RESTResponseError).status).toBe(500);
    });
  });

  describe('retry', () => {
    it('retries a 4xx by default', async () => {
      mockFetch.get('/profile', { error: 'nope' }, { status: 404 });

      await runFailing();

      expect(mockFetch.calls).toHaveLength(4);
    });

    for (const [status, calls] of [
      [404, 1],
      [503, 4],
    ]) {
      it(`passes ${status} to shouldRetry, which stops on a 4xx and retries a 5xx`, async () => {
        const seen: unknown[] = [];
        client.destroy();
        client = createClient((error, _attempt, s) => {
          seen.push(error instanceof RESTResponseError && s);
          return s === undefined || s >= 500;
        });
        mockFetch.get('/profile', { error: 'failed' }, { status });

        await runFailing();

        expect(mockFetch.calls).toHaveLength(calls);
        expect(seen).toEqual(Array(Math.min(calls, 3)).fill(status));
      });
    }
  });
});
