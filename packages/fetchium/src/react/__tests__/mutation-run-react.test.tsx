import { describe, it, expect, beforeEach } from 'vitest';
import { render } from 'vitest-browser-react';
import { ContextProvider, useReactive } from 'signalium/react';
import React from 'react';
import { MemoryPersistentStore, SyncQueryStore } from '../../stores/sync.js';
import { QueryClient, QueryClientContext } from '../../QueryClient.js';
import { t } from '../../typeDefs.js';
import { Entity } from '../../proxy.js';
import { RESTMutation } from '../../rest/index.js';
import { getMutation } from '../../mutation.js';
import { createMockFetch } from '../../__tests__/utils.js';
import { RESTQueryAdapter } from '../../rest/RESTQueryAdapter.js';

class OptPost extends Entity {
  __typename = t.typename('OptPost');
  id = t.id;
  title = t.string;
}

class Retitle extends RESTMutation {
  readonly path = '/retitle';
  readonly params = { id: t.id, title: t.string };
  readonly optimisticUpdates = true;
  readonly config = { retry: false as const };
  readonly effects = { updates: [[OptPost, { id: this.params.id, title: this.params.title }] as const] };
}

describe('getMutation in a component', () => {
  let client: QueryClient;
  let mockFetch: ReturnType<typeof createMockFetch>;

  beforeEach(() => {
    client?.destroy();
    mockFetch = createMockFetch();
    client = new QueryClient({
      store: new SyncQueryStore(new MemoryPersistentStore()),
      adapters: [new RESTQueryAdapter({ fetch: mockFetch as any, baseUrl: 'http://localhost' })],
    });
  });

  it('settles each run() from a useReactive snapshot with its own call', async () => {
    mockFetch.post('/retitle', { a: 1 }, { delay: 40 });
    mockFetch.post('/retitle', { b: 2 }, { delay: 10 });
    const calls: PromiseLike<unknown>[] = [];

    function Retitler(): React.ReactNode {
      const retitle = useReactive(() => getMutation(Retitle));
      return (
        <div>
          <span>{retitle.isPending ? 'Saving' : `Saved ${JSON.stringify(retitle.value ?? null)}`}</span>
          <button onClick={() => calls.push(retitle.run({ id: '1', title: `Title ${calls.length}` }))}>Retitle</button>
        </div>
      );
    }

    const { getByText, getByRole } = render(
      <ContextProvider contexts={[[QueryClientContext, client]]}>
        <Retitler />
      </ContextProvider>,
    );

    await getByRole('button').click();
    await getByRole('button').click();
    await expect.element(getByText('Saving')).toBeInTheDocument();

    expect(calls).toHaveLength(2);
    await expect(calls[1]).resolves.toEqual({ b: 2 });
    await expect(calls[0]).resolves.toEqual({ a: 1 });
    await expect.element(getByText('Saved {"b":2}')).toBeInTheDocument();
  });
});
