# fetchium

## 1.7.0

### Minor Changes

- d3526cf: Add `t.openEnum(...values)` for response enums that can get new values. An unknown value is returned unchanged and logged once per field. Params accept only known values. Use `isKnownEnumValue` to check a response value before you send it.

  Generic code that types params as `ExtractType<T['params']>` no longer type-checks with `fetchQuery` or the hooks. Use the new `ExtractParamsType<T['params']>`.

## 1.6.0

### Minor Changes

- 04960de: `RESTQuery` now rejects a non-2xx response with `RESTResponseError`, as `RESTMutation` does since 1.4.0 and as the error-handling guide documents. Before, a query whose `fetch` returned error responses instead of throwing resolved with the error body when it matched `result`, and cached it. `this.response` is still set, the previous value is kept, and `shouldRetry` gets the status. Queries whose error body failed `result` validation now reject with `RESTResponseError` (body unread) instead of a validation `TypeError`, which breaks code that hooks `response.json()` or checks `instanceof TypeError`. Queries whose `fetch` already threw are unaffected.

## 1.5.0

### Minor Changes

- 7dd575b: Add `QueryClient.peek(QueryClass, params)`, a synchronous read of a query's cached data for code outside a render, such as a tap handler drawing a placeholder or deciding whether to prefetch. It returns `{ value, updatedAt, isStale }` from memory or a synchronous store, or `undefined`, and never fetches, subscribes or activates the query. A miss creates no query instance. A persisted hit is collected after its `gcTime` unless a reader mounts, and a reader that mounts reuses it without loading the store again. With an asynchronous store it returns `undefined`.

## 1.4.0

### Minor Changes

- 3c3688e: Implement `optimisticUpdates` on mutations. The flag was previously stored but ignored. Static `effects` entries that read only `params` now apply before the request and roll back if it fails; overlapping `run()` calls are allowed for these mutations, and each rolls back only its own changes.

  `RESTMutation` now rejects a non-2xx response with `RESTResponseError` (exported from `fetchium/rest`, with `status` and the unread `response`), instead of resolving with the error body when the app's `fetch` doesn't throw. Mutations whose `fetch` already threw are unaffected.

## 1.3.0

### Minor Changes

- 703d85f: Add `useQueries` to `fetchium/react` for a list of queries whose length or contents change between renders: `useQueries(ids.map(id => ({ query: GetUser, params: { id } })))`. Each entry takes the same `query`, `params` and `enabled` as `useQuery`, and the hook returns one `useQuery`-shaped result per entry, in order. A fixed list of different queries returns a typed tuple. Adding, removing or reordering entries doesn't refetch the ones that stay, and an entry whose data didn't change keeps its result identity.

## 1.2.1

### Patch Changes

- 19c292d: Key each entity proxy into two `WeakMap`s instead of three. The proxy's id now lives in its snapshot-source record.
- 3d79bcc: A disabled `useQuery` whose Signal params moved to another cached key no longer loses an `invalidateQueries` call made while that cache read was pending. Enabling it again now refetches instead of treating the cache as fresh.

## 1.2.0

### Minor Changes

- 7f40ee2: Add an `enabled` option to `useQuery`: `useQuery(Query, params, { enabled })`. It defaults to `true`. A disabled query never fetches or subscribes, but still reads the cache, like TanStack Query's `enabled: false`. With cached data, in memory or in the persistent store within `cacheTime`, it starts resolved with that data, even if stale. Without cached data it stays pending and sends no request. The cached value stays live: entity updates and fetches by enabled readers of the same query show up in it. Setting `enabled` to `true` activates the query with the current params, and doesn't refetch a cache that is still within `staleTime`. For queries without params, pass `undefined` as the second argument.

### Patch Changes

- b00c6d5: `ExtractType` keeps `Date` as `Date`, so `t.format('date-time')` and `t.format('date')` fields are assignable to `Date`.
- 5b75e12: Fix mutation results to return the values produced by registered formats, including in nested fields. For example, date fields now return `Date` objects. You can also forward response objects from `getEffects()` to entity effects. Other effect payloads use raw values.

  Array items that fail formatting are removed, including when a format uses `{ eager: false }`.

- 73c55a5: Brand formatted values and live collection bindings with a shared base class instead of adding every instance to a `WeakSet`.

## 1.1.0

### Minor Changes

- e0b8cd7: Add an optional adapter hook to reuse current data when queries resume instead of sending repeat requests.

## 1.0.0

### Major Changes

- 46e237f: Breaking changes. Most apps need no code changes, but tests that depend on loading frames, render counts or timers may.
  - **Results are frozen in development.** Mutating query data throws a `TypeError`; copy it first (`[...data.items].sort()`).
  - **Cached data shows on the first render** with `SyncQueryStore`. Update tests that wait for a loading state or count renders.
  - **Fetches start sooner.** The first fetch and refetches without `debounce` start on a microtask, not after `setTimeout(0)`; update tests that advance timers to see them.
  - **Identical data doesn't re-render.** A refetch, poll or streamed update with the same data skips the render; read `isFetching` instead of counting renders.
  - **Nested values change identity only when they change.** `t.object`, `t.record` and live-collection values are new objects after a change, so memoized children re-render; drop workarounds that forced it.
  - **`t.record` and `t.result` fields apply updates** instead of keeping their old value.
  - **Changing a Signal param mid-fetch aborts that fetch** and fetches the new params; the old response is dropped.
  - **`QueryClient.destroy()` aborts fetches in flight.** Code that awaits a query during teardown gets an `AbortError`; catch it.
  - **Awaiting a query can wait for a remount.** If the last component using a query unmounts before its first data arrives, `await fetchQuery(...)` waits for the next mount, `gcTime` collection or `destroy()` instead of rejecting with an `AbortError`.
  - **New reserved `QueryClientConfig` names:** `shouldRetry`, `reactivationGraceMs`, `reactivationStaggerMs`, `activity` and `pollResumeJitterMs` are read as options; rename custom context values that use them.
  - **`retry: {}` and `retry: { retryDelay }` now retry** like `retry: true`; use `retry: false` for no retries.
  - **`AsyncQueryStore` honors `cache.maxCount`.** Check the value if you set one.
  - **Custom `QueryStore`s** get new optional methods (`mergeEntity`, `onDelete`, `onPersisted`, `isSettled`, `hasQueuedDeletes`, `hasEntity`); without them nothing changes.

### Minor Changes

- 82d67fc: New `queryClient.prefetch(Query, params, { ttl })` and `queryClient.retain(fn, { ttl })` start queries before any component reads them. A component that mounts while one is held reuses its request and renders the data on its first render if it has arrived. Both return a `release` function; `prefetch` lasts 10 seconds by default and `retain` until released.

  New `useSuspenseQuery` in `fetchium/react`. It suspends only while the query has no data yet, and sends a failed first fetch to the error boundary.
  - A refetch without `debounce` starts on a microtask instead of after `setTimeout(0)`.
  - Reading `.value` on a pending or failed query doesn't suspend or throw. The docs said it did.

- 46e004f: New `QueryClient` options that make coming back to a screen, or to the app, quieter. All are off by default.
  - `reactivationGraceMs` (also per query): a query that mounts again with data younger than this doesn't refetch. Data a live subscription kept current counts as fresh.
  - `reactivationStaggerMs`: refetches from queries that mount together are spread across this window instead of all starting at once.
  - `activity: { isActive(), subscribe(listener) }`: `poll()` stops while the app is inactive and resumes when it's active again. On React Native, wrap `AppState`. `pollResumeJitterMs` spreads out polls that were overdue on resume.
  - Pass the topic to `TopicQueryAdapter.sendMutationEvent(event, topic)` so that topic's query counts the push as fresh data.

- 82d67fc: New optional `shouldRetry(error, attempt, status)` on `QueryClientConfig` and on a query's or mutation's `retry` config. Return `false` to stop retrying an error you know is permanent, such as a 404.

  `status` is the HTTP status when it is known, and `getErrorStatus` is exported. Without the hook, retries work as before. `retry.retries` is now optional.

- 5c6824d: A refetch, poll or streamed update that returns the same data no longer re-renders your components. `isPending` and `isFetching` still change as before.
  - Values that can't be compared reliably (a `Date`, a typed array, a class instance) always count as changed.
  - `t.record(...)` fields now apply updates. Previously a record field kept its old value.

### Patch Changes

- a23ad4b: Fixed spurious errors and wrong data when a query mounts, unmounts or changes params quickly.
  - Unmounting and remounting a query, in the same task or mid-fetch (switching a chart timeframe and back), no longer shows an `AbortError`. The query shows its cached data, or stays pending, while it refetches. One exception: a topic query with no data that mounts and unmounts in the same task shows the `AbortError` on its next mount until its data arrives (before, it stayed pending forever).
  - Changing a Signal param mid-fetch fetches the new params instead of showing the old params' response. A query whose result is not an entity now caches each params value separately; a cold start could show another params value's data.
  - `QueryClient.destroy()` aborts every fetch in flight, and code awaiting one gets an `AbortError`.

- 33458ce: `AsyncQueryStore` now honors a query's `cache.maxCount`, as `SyncQueryStore` does. It used to always keep the default of 50 keys.
- a23ad4b: `useSuspenseQuery` no longer refetches in a loop when a slow retry render takes a while to reach the component. The error goes to the error boundary, and resetting the boundary retries.

  Custom `QueryClientConfig` keys still reach queries as `this.context`, except the reserved option names `shouldRetry`, `reactivationGraceMs`, `reactivationStaggerMs`, `activity` and `pollResumeJitterMs`. An invalid value for one of these options is ignored instead of breaking queries.

- 5c6824d: Query results rebuild faster after an update: entities whose data didn't change are not read again.

  List results also keep each row's object identity when the list is inserted into or re-sorted, so memoized rows don't re-render. Development builds still re-read everything to check the result, so the speedup shows in production builds only.

- a23ad4b: Fixed memoized children (`component()` or `React.memo`) showing a stale value when given a nested value such as `token.price` as a prop. A nested `t.object`, `t.record` or live-collection value is now a new object when it changes, and keeps its identity when it doesn't.
- 5c636ff: Streamed updates write each changed entity to the store once instead of two or three times, and an update that changes nothing writes nothing.

  A `create` event for an entity that no live collection shows is no longer written to the store, where it was never cleaned up.

- 46e237f: Fixed stale data in components when a second query loads entities that are already in memory, and streamed updates that were lost on restart.
  - Development builds freeze query results, so mutating one (such as calling `sort()` on a list in render) throws a `TypeError`. Copy the data first, and treat production results as read-only too.
  - In development, the stale-data check logs an error instead of throwing and blocking other components' updates.
  - Custom stores can add the new optional `QueryStore.mergeEntity`, so an entity built from streamed updates doesn't overwrite stored fields those updates didn't include. Without it, writes work as before.

- 33458ce: Fixed components not updating when an entity changes inside a union that has an array or record member, such as `t.union(t.array(t.entity(A)), t.object({ ... }))`.
- 33458ce: Fixed cached queries failing to load after a restart ("the query cache may be corrupted or invalid") when a query had more than `cache.maxCount` cached params and refetched unchanged data.
  - Custom stores: `QueryStore` has a new optional `onDelete(listener)`. Call the listener with every id the store deletes on its own. A store without it keeps writing every update, as before.
  - A `t.array(t.entity(X))` field whose typename two entity classes share now shows an item as soon as it gains the fields `X` requires.

- 0600009: With `SyncQueryStore`, a cached query renders its data on the first render instead of showing a loading frame first.
  - The first fetch starts on a microtask instead of after `setTimeout(0)`. Tests that wait for a loading state or count renders may need updating.
  - A cached entry that can't be loaded is treated as a cache miss and fetched. Previously a fresh-looking entry could leave the query pending without fetching.

- a23ad4b: Faster streamed updates with `SyncQueryStore` for entities that aren't in memory, which is common when two entity classes share a typename.

## 0.5.2

### Patch Changes

- 2f4a5a3: Include `expected` and `received` type names in the warning logged when an optional field's value fails to match its type. Previously only the value and path were reported, while the required-field branch already named both through `typeError`.
- 227d73d: Stop query subscriptions (such as `poll()`) from leaking after a query deactivates. If a query deactivated while a fetch was in flight, the aborted fetch restarted the subscription on the inactive query, and nothing ever stopped it, even after the query was evicted. Pollers built up with each navigation and kept refetching. Subscriptions now start only while the query is active, and eviction also stops any subscription still running.

## 0.5.1

### Patch Changes

- e5fc04f: Batch parent saves during live array resets. `addChildRef`/`removeChildRef` each called `save()`, and `LiveArrayInstance.reset()` called them once per item — serializing and persisting the full parent once per child reference update instead of once overall. The entity-apply flow now writes the completed parent a single time, preserving add-before-remove retention.
- e5fc04f: Add `EntityStore.clear()` and call it from `QueryClient.destroy()`. Previously `destroy()` cleared query instances, mutation instances, and every other internal registry, but left the entity map fully populated — a full teardown had no supported way to drop cached entities, forcing consumers to reach into `EntityStore`'s private `instances` map directly.
- e5fc04f: Reuse a single `ParseContext` across `applyMutationEvent()` calls instead of allocating a fresh one (plus two `Map`s) per event. This path runs once for every entity update received over a live subscription (e.g. SSE), often many times per frame on high-frequency streams.

## 0.5.0

### Minor Changes

- 98cb4e9: Add `t.variant(value)`: a variant tag for union members that share a typename. `t.typename` keeps establishing entity identity (the `[typename, id]` cache key); `t.variant` selects which shape a payload parses as, so one entity type can have multiple shapes discriminated by a separate tag field. Parsing and live-collection event routing dispatch on the variant wherever members share a typename.

  Two behavior changes:
  - Unions now throw at definition time when two members share a typename without declaring variants, or collide on a `(typename, variant)` pair. Previously the last member silently overwrote the first, so payloads of the other shape failed validation and were dropped from arrays and mutation events.
  - Live collections whose entity defs share a typename without variants (possible via `t.liveValue`, which involves no union) previously checked every event against the last def only; events now route to the first def the entity's data satisfies.

## 0.4.7

### Patch Changes

- d22fe02: Route membership events from a query's own `config.subscribe` into unconstrained live collections in its result. Query subscriptions stamped the query key as the event source, but live collections register under their parent entity's key, so `create`/`update` for an unseen id never inserted and `delete` never removed. Field updates on rows already present were unaffected, which made the gap silent. Entity `__subscribe` routing and constrained collections are unchanged.

## 0.4.6

### Patch Changes

- 19a2e7f: Handle unknown union variants instead of silently dropping the whole entity update. An optional union field now degrades to `undefined`; a non-optional one surfaces an `UnknownUnionVariantError` (visible, not a swallowed warn) and applies no partial state. Initial load and live updates behave the same.

## 0.4.5

### Patch Changes

- 76df9c4: Paused queries no longer schedule garbage collection, so resuming reuses the cached result instead of refetching. Previously a paused query with a low `gcTime` was evicted immediately and recreated on resume, dropping its polling interval. GC still runs on genuine teardown.

  This relies on the `isPausing` flag signalium passes to `RelayHooks.deactivate` (see https://github.com/Signalium/signalium/pull/242), so the `signalium` peer requirement is now `>=3.0.3` (was `>=3.0.1`).

## 0.4.4

### Patch Changes

- 08950ad: Fix the runtime merge so a discriminated union field is replaced when its variant changes. Previously the merge recursed into the union's typename-keyed shape, which matches no real field, so a changed variant left the old variant's fields in place and the new variant's fields never landed. Union fields are now replaced wholesale.

## 0.4.3

### Patch Changes

- e395061: Fix `TopicQuery` subscribe/unsubscribe to track consumer-read lifecycle instead of the fetch path. Previously, subscribe never fired when `send()` short-circuited (pre-fulfilled topic via `fulfillTopic`, or cache within `staleTime`), but the consumer's unmount would still call unsubscribe and tear down adapter state that was never registered.
- c35eee2: Fix `useQuery` to stabilize thunk identity across re-renders. Without it, signalium allocated a new signal per render, which under some React commit orderings (React 18 / React Native) caused a spurious `getConfig.subscribe` cleanup while the consumer was still mounted.

## 0.4.2

### Patch Changes

- 117531d: Add `getTopic()` to `TopicQuery` for parity with `getPath()` on `RESTQuery`. The static `topic` template only supports fixed-shape topics, so consumers with variable-segment-count or conditionally-shaped topics had to hand-author one query class per shape. Subclasses can now override `getTopic()` to compute the topic dynamically at execution time over the resolved params (e.g. `'layout:' + this.params.segments.map(encodeURIComponent).join(':')`); when defined it takes precedence over the `topic` field. The `topic` field is now optional, matching `path?` on `RESTQuery`. Existing queries that define `topic` as a static template continue to work unchanged.

## 0.4.1

### Patch Changes

- f7aaa5c: Fix reactive `getConfig()` not reacting to error responses when the response body fails to parse against the result schema. Previously `runQuery` only called `reconcileSubscription` after `applyData` succeeded, so a 404 (or any other status) whose body did not match the entity shape would throw inside `parseEntities`, skip the reconcile, and leave the running subscriber installed against stale config. The reconcile call is now in a `finally` block so it fires after every fetch attempt, regardless of whether parsing succeeds.

## 0.4.0

### Minor Changes

- 088a23b: **Breaking:** `getConfig()` is now memoized via a `reactiveSignal` instead of being recomputed on every fetch; it only re-runs when a signal consumed inside notifies. Existing implementations that read mutable execution-context state directly (most commonly `this.response`) silently return stale config after first evaluation, because plain field reads track no signals. To react to new responses, wrap the read in a `reactiveSignal` thunk that consumes the newly-exposed `this.responseNotifier` (a Signalium `Notifier` on the execution context, fired by `RESTQueryAdapter` after each request): `reactiveSignal(() => { this.responseNotifier.consume(); return this.response?.ok; }).value`. `getConfig()` implementations that don't read mutable ctx state continue to work unchanged.

## 0.3.1

### Patch Changes

- 82bcd70: Fix entity reactivity across the React boundary. The entity proxy's `get` trap was short-circuiting all symbol-keyed property access to `undefined`, which blocked Signalium's `registerCustomSnapshot` from finding its handler (stored under a private symbol on the prototype). Symbol gets now resolve via `Reflect.get` against the entity prototype. With that in place, the per-class `ensureEntitySnapshotRegistered` bookkeeping is no longer needed — Signalium's prototype-chain resolution makes a single registration on the `Entity` base class apply to all user-defined entity subclasses.

## 0.3.0

### Minor Changes

- 7288ebf: Upgrade to Signalium v3 and React 19.

  ### Peer dependency bumps
  - `signalium` peer is now `>=3.0.0` (was `>=2.1.7`).
  - `react` peer is now `>=19.0.0` (was `>=18.3.1`). Required by Signalium v3 for `React.cache` and React 19's thenable handling in `<Suspense>`.

  ### API changes
  - `QueryPromise<T>` now resolves to `ReactivePromise<QueryResult<T>>`. In Signalium v3 `ReactivePromise<T>` is itself the discriminated union (the v2 `DiscriminatedReactivePromise<T>` alias has been removed upstream), so `if (p.isReady)` narrows `p.value` to `T` directly without the previous extra type gymnastics. No call-site changes are required for code that already used `QueryPromise<T>`.
  - `useQuery` is now a thin wrapper around v3's deep-by-default `useReactive`. The previous hand-rolled `cloneDeep` proxy implementation has been removed — Signalium v3 provides structurally-shared snapshots natively, so `React.memo` on subtree props now correctly skips re-renders when the underlying data is unchanged.

  ### Internal
  - Registers a custom Signalium snapshot for entity proxies (`registerCustomSnapshot`), so `useReactive` / `useQuery` correctly walk into entities at the React boundary and re-render on field changes.
  - All `useReactive(fn, ...args)` call sites in tests updated to the v3 thunk form `useReactive(() => fn(...args))`.
  - `SuspendSignalsProvider` references replaced with `PauseSignalsProvider` (renamed upstream in v3).

## 0.2.4

### Patch Changes

- 49c1207: `queryClient.invalidateQueries(...)` now refetches any currently-mounted consumer of the matched queries, matching the React Query / SWR contract. Previously `markStale()` only reset `updatedAt`, so an active consumer kept showing stale data until it remounted; now `markStale()` also kicks a debounced refetch on the active relay (deduped against any in-flight fetch). Unmounted queries are still just marked stale: the next activation picks up the refetch via the existing stale-on-activate path.

## 0.2.3

### Patch Changes

- c024d0a: `TopicQuery` subclasses now inherit their adapter from the base, and `QueryClient.getAdapter()` resolves an abstract adapter class on a query to a consumer-registered concrete subclass. Generated and hand-authored `TopicQuery` classes no longer need a per-class `static adapter` override. In dev, ambiguous registrations (more than one adapter that matches the same lookup) throw with a clear error.

## 0.2.2

### Patch Changes

- 306cb3c: Allow concrete adapter subclasses with required constructor args to be assigned to `static adapter` without casts
- f1145c8: Fix relay not recovering after deactivation during in-flight refetch
- 8b327ae: Accept `NoOpNetworkManager` in `QueryClientConfig.networkManager` without a cast, mirroring the existing `gcManager` pattern

## 0.2.1

### Patch Changes

- a498bc9: Fix withRetry and sleep using AbortSignal APIs unavailable on Hermes (React Native)

## 0.2.0

### Minor Changes

- 2107b32: Rename *Controller to *Adapter across the entire API surface. `QueryController`, `RESTQueryController`, and `TopicQueryController` are now `QueryAdapter`, `RESTQueryAdapter`, and `TopicQueryAdapter`. The `static controller` property on Query/Mutation classes is now `static adapter`, and the `controllers` option on `QueryClient` is now `adapters`.

## 0.1.1

### Patch Changes

- 610f77f: Export `TypeDefSymbol` so downstream consumers can emit `.d.ts` files without TS4029 errors when using `TypeDef<T>` in public type positions, such as when extending `Entity`.

## 0.1.0

### Minor Changes

- c92035c: Initial pre-release of Fetchium

## 1.1.2

### Patch Changes

- 0b6b650: Add setSuspended API for more explicit suspension support

## 1.1.1

### Patch Changes

- bb0a5a9: Fix entity proxies not being created for preloaded entities from cache, and `__entityRef` not being resolved in proxy get handler. This fixes validation errors when accessing nested entities loaded from persistent cache.

## 1.1.0

### Minor Changes

- af443c5: Add request body support to query() function

  Queries can now send JSON request bodies for POST requests, enabling read-like operations that require complex data structures (e.g., fetching prices for an array of tokens).

  **New features:**
  - Added `body` field to query definitions for specifying request body schema
  - Body parameters are automatically serialized as JSON with `Content-Type: application/json` header
  - Body params work alongside path params and search params
  - All query features (caching, staleTime, deduplication) work with body queries

  **API changes:**
  - Query methods are now restricted to `GET` and `POST` only (PUT, PATCH, DELETE should use `mutation()`)

  **Example:**

  ```typescript
  const getPrices = query(() => ({
    path: '/prices',
    method: 'POST',
    body: {
      tokens: t.array(t.string),
    },
    searchParams: {
      currency: t.string,
    },
    response: {
      prices: t.array(t.object({ token: t.string, price: t.number })),
    },
    cache: { staleTime: 30_000 },
  }));

  // Usage: POST /prices?currency=USD with body: {"tokens":["ETH","BTC"]}
  const result = getPrices({ tokens: ['ETH', 'BTC'], currency: 'USD' });
  ```

## 1.0.18

### Patch Changes

- 395730a: Fix entity cache keys to include shapeKey, preventing stale entity validation errors after schema changes

## 1.0.17

### Patch Changes

- b244daa: Fix infinite query cache hydration and Hermes Uint32Array compatibility
  - Fix Hermes (React Native) compatibility by spreading Set to Array before Uint32Array conversion, which prevents empty refIds buffers
  - Fix infinite query cache loading by properly handling the array of pages when parsing entities, ensuring entity proxies resolve correctly after app restart

## 1.0.16

### Patch Changes

- 4a3bc06: Fix union parseValue check

## 1.0.15

### Patch Changes

- a95ed74: Ensure entities have a unique prototype
- aa50869: Fix Record parsing and reorganize/expand parsing tests

## 1.0.14

### Patch Changes

- 7462836: Add mutation support
- 84265ca: Add API resilience features:
  - Array filtering for parse failures
  - Undefined fallback for optional types
  - `t.result` wrapper for handling and exposing parse errors directly
- f07ed0e: Add separate dev-mode and prod-mode builds
- 093cbb2: Add baseUrl and ability to override baseUrl + other request options
- Updated dependencies [f07ed0e]
  - signalium@2.1.6

## 1.0.13

### Patch Changes

- d2d633e: Ensure Entity methods can call other methods

## 1.0.12

### Patch Changes

- f3e1ef0: Fix case-insensitive enum type inference
- 11116da: Add more tests for shapeKey and fix some small issues
- 0219742: Fix initialization error handling
- Updated dependencies [985abb0]
  - signalium@2.1.5

## 1.0.11

### Patch Changes

- 7f94377: Fixup format registry and add global format type registry
- d1f9def: Add ability to defined cached methods to entities
- e0a4844: Add ability for Entities to subscribe to streams when in use
- 6b961f0: Add support for Signal query parameters and debounced updates
- Updated dependencies [2cf6766]
  - signalium@2.1.4

## 1.0.10

### Patch Changes

- 24495ac: Add t.enum.caseInsensitive()
- 047d4dc: Allow all primitive types in search params
- 9b2c2f3: Add extend to Entity and Object typedefs
- c8fc4b8: Allow typenames to be optional on entities
- 0245106: Add streamOrphans and optimisticInserts

## 1.0.9

### Patch Changes

- 9257412: Add t.optional/t.nullable/t.nullish
- Updated dependencies [7350348]
- Updated dependencies [c78b461]
  - signalium@2.1.2

## 1.0.8

### Patch Changes

- f76ade3: Add support for stream and infinite queries for useQuery results

## 1.0.7

### Patch Changes

- 82e7818: Add useQuery for reading query results. Calling `useReactive` on a query result
  will cause the result itself to entangle, but not the value of the result (e.g.
  the entities inside the result). This can lead to cases where the result is not
  re-rendered when the entities inside the result change. By cloning the result,
  we effectively reify it and force it to flatten, entangling all of the nested
  entities with that read from React.

## 1.0.6

### Patch Changes

- c883a52: Add no-op implementations of MemoryEvictionManager, RefetchManager, and NetworkManager for SSR environments. These can be injected into QueryClient constructor to avoid creating timers and event listeners in server-side rendering contexts.

## 1.0.5

### Patch Changes

- 00ae954: Signalium:
  - Add support for Sets, Maps, and Dates in the `hashValue` function
    - Note: This may cause some _minor_ differences in reactive functions that receive these types as parameters, they should essentially run less often in those cases. The impact of this should be minimal, so we're not considering it a breaking change.

  Query:
  - Add shape checking to make sure that if the shape of a query is changed, the query key will change as well, preventing stale data with a different shape from being returned from the query store
  - Fix an issue where shrinking the `maxCount` of a query would cause an error when trying to activate the query

- Updated dependencies [00ae954]
  - signalium@2.1.1

## 1.0.4

### Patch Changes

- e202f05: Fix package.json main export

## 1.0.3

### Patch Changes

- cfe249d: Export QueryClientContext

## 1.0.2

### Patch Changes

- 5f34de3: Add exports for entity and registerFormat

## 1.0.1

### Patch Changes

- 39d3df8: Export type definitions for queries

## 1.0.0

### Minor Changes

- 1a94943: Add NetworkManager and network mode options
- 0f609e4: Adds infinite query, includes some minor breaking API changes
- 4c35e93: Add Stream Query support
- f59a776: Add async store and split out stores into separate import paths

### Patch Changes

- Updated dependencies [e64597d]
- Updated dependencies [4c35e93]
  - signalium@2.1.0

## 0.1.0

### Minor Changes

- 919ecd9: Remove unused decoders dependency and prepare for initial pre-release

## 0.0.2

### Patch Changes

- 6eddfdc: Adds `staleTime`, `gcTime`, and `refetchInterval` options to queries.
- Updated dependencies [6eddfdc]
  - signalium@2.0.9

## 0.0.1

### Patch Changes

- e6c39ee: Initial Signalium Query release
- Updated dependencies [e6c39ee]
  - signalium@2.0.7
