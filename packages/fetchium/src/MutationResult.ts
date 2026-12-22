import { task, ReactivePromise, type ReactiveTask } from 'signalium';
import { ComplexTypeDef, MutationEffects, EntityClassOrTypename, type MutationEvent } from './types.js';
import type { OptimisticUndo } from './optimistic.js';
import { ValidatorDef, getEntityDef } from './typeDefs.js';
import { type QueryClient } from './QueryClient.js';
import { MutationDefinition, type Mutation } from './mutation.js';
import { resolveRetryConfig } from './query.js';
import { parseMutationResponse, type ParsedMutationResponse } from './parseEntities.js';
import { createExecutionContext, reifyValue } from './fieldRef.js';
import { Entity } from './proxy.js';
import { getFailedResponseStatus, withRetry } from './retry.js';

/**
 * Internal mutation manager. Consumers interact with the public `task` property,
 * which is a standard ReactiveTask whose resolved value is the validated response.
 *
 * Mutations use Phase 1 only (parseData) for response validation. Entity store
 * updates are handled exclusively through effects (creates/updates/deletes).
 */
export class MutationResultImpl<Request, Result> {
  def: MutationDefinition<Request, Result>;
  private queryClient: QueryClient;
  // Calls in flight; the shared task settles when this reaches zero.
  private _active = 0;
  private _lastStarted = 0;
  private _drain: Drain<Result> | undefined;
  private _feed!: (outcome: Promise<Result>) => unknown;
  private _start!: (request: Request, id: number, drain: Drain<Result>, own: Resolvers<Result>) => unknown;
  // Settles when the last serial call settles.
  private _tail: Promise<unknown> = Promise.resolve();

  readonly task: ReactiveTask<Result, [Request]>;

  constructor(def: MutationDefinition<Request, Result>, queryClient: QueryClient) {
    this.def = def;
    this.queryClient = queryClient;
    this.task = this.createTask();
    if (def.optimisticUpdates && def.optimisticEffects === undefined) {
      queryClient
        .getContext()
        .log?.warn?.(
          `Mutation "${def.id}" sets optimisticUpdates, but none of its effects can be applied before the response: ` +
            'only `effects` entries that read just `params` are applied optimistically, and `getEffects()` never is.',
        );
    }
  }

  private createTask(): ReactiveTask<Result, [Request]> {
    // The shared task only mirrors the busy interval; each `run()` settles with its own call.
    const shared = task((outcome: Promise<Result>) => outcome, { desc: `Mutation(${this.def.id})` });
    this._feed = shared.run;
    // Created here, not per call, so every call runs in getMutation's scope.
    this._start = task(
      async (request: Request, id: number, drain: Drain<Result>, own: Resolvers<Result>) => {
        let outcome: Outcome<Result>;
        try {
          if (!this.def.optimisticUpdates) {
            const response = await this.executeWithRetry(request);

            const parsed = this.validateResponse(response);

            this.processEffects(request, parsed.value, parsed.rawValues);

            outcome = { ok: true, value: parsed.value };
          } else {
            // `run()` can be called from a reactive function that read these entities, which
            // must not be written during that synchronous run.
            await undefined;
            const layers = this.queryClient.optimisticLayers;
            const owner = {};
            const undos = this.applyOptimisticEffects(owner, request);
            let parsed: ParsedMutationResponse<Result>;
            try {
              parsed = this.validateResponse(await this.executeWithRetry(request));
            } catch (e) {
              layers.rollback(owner, undos);
              throw e;
            }
            try {
              this.processEffects(request, parsed.value, parsed.rawValues, owner);
            } finally {
              layers.release(owner, undos);
            }
            outcome = { ok: true, value: parsed.value };
          }
        } catch (error) {
          outcome = { ok: false, error };
        }
        this.finish(id, drain, own, outcome);
      },
      { desc: `Mutation(${this.def.id})` },
    ).run;
    const result = shared as unknown as ReactiveTask<Result, [Request]>;
    result.run = (request: Request) => this.run(request);
    return result;
  }

  run(request: Request): ReactivePromise<Result> {
    const mode = this.def.config?.concurrency ?? (this.def.optimisticUpdates ? 'parallel' : 'reject');
    if (mode === 'reject' && this._active > 0) {
      return ReactivePromise.reject(
        new Error('A mutation is already in progress. Await the previous call before starting a new one.'),
      );
    }

    const id = ++this._lastStarted;
    if (this._active++ === 0) {
      let resolve!: (value: Result) => void, reject!: (error: unknown) => void;
      const promise = new Promise<Result>((res, rej) => ((resolve = res), (reject = rej)));
      this._drain = { promise, resolve, reject };
      this._feed(promise);
    }
    const drain = this._drain!;
    const own = ReactivePromise.withResolvers<Result>();
    if (mode !== 'serial') {
      this._start(request, id, drain, own);
      return own.promise;
    }

    const prev = this._tail;
    let release!: () => void;
    this._tail = new Promise<void>(resolve => (release = resolve));
    // Registered first: `.then` handlers on the returned promise run before the next call starts, `await` continuations may not.
    own.promise.then(release, release);
    // Started from a callback, so `_start` re-enters getMutation's scope after the wait.
    void prev.then(() => this._start(request, id, drain, own));
    return own.promise;
  }

  private finish(id: number, drain: Drain<Result>, own: Resolvers<Result>, outcome: Outcome<Result>): void {
    if (id === this._lastStarted) drain.outcome = outcome;
    if (--this._active > 0) {
      if (outcome.ok) own.resolve(outcome.value);
      else own.reject(outcome.error);
      return;
    }
    this._drain = undefined;
    const last = drain.outcome!;
    if (last.ok) drain.resolve(last.value);
    else drain.reject(last.error);
    const settle = () => {
      if (outcome.ok) return outcome.value;
      throw outcome.error;
    };
    // After the shared task settles, so `await run(); task.value` reads this interval.
    own.resolve(drain.promise.then(settle, settle));
  }

  private applyOptimisticEffects(owner: object, request: Request): OptimisticUndo[] {
    const undos: OptimisticUndo[] = [];
    const declared = this.def.optimisticEffects;
    if (declared === undefined) return undos;
    const root = { params: request };
    const layers = this.queryClient.optimisticLayers;
    const apply = (entries: MutationEffects['creates'], type: 'create' | 'update' | 'delete') => {
      for (const [entityRef, data] of (reifyValue(entries, root) as MutationEffects['creates']) ?? []) {
        const typename = resolveTypename(entityRef);
        if (typename === undefined) continue;
        const undo = layers.apply(owner, { type, typename, data: data as Record<string, unknown> });
        if (undo !== undefined) undos.push(undo);
      }
    };
    apply(declared.creates, 'create');
    apply(declared.updates, 'update');
    apply(declared.deletes, 'delete');
    return undos;
  }

  private validateResponse(response: unknown): ParsedMutationResponse<Result> {
    const responseShape = this.def.responseShape;

    if (!(responseShape instanceof ValidatorDef)) {
      return { value: response as Result, rawValues: new WeakMap() };
    }

    const warn = this.queryClient.getContext().log?.warn ?? (() => {});
    return parseMutationResponse<Result>(response, responseShape as ComplexTypeDef, warn);
  }

  // ======================================================
  // Effects processing
  // ======================================================

  private processEffects(
    request: Request,
    parsedResult: Result,
    rawValues: WeakMap<object, unknown>,
    owner?: object,
  ): void {
    let effects: MutationEffects | undefined;

    if (this.def.hasGetEffects) {
      const ctx = createExecutionContext(
        this.def.captured,
        (request ?? {}) as Record<string, unknown>,
        this.queryClient.getContext(),
      );
      (ctx as any).result = parsedResult;
      effects = (ctx as any).getEffects();
    } else if (this.def.effects !== undefined) {
      const root = { params: request, result: rawValueFor(parsedResult, rawValues) };
      const declared = this.def.effects;
      effects = {
        creates: reifyValue(declared.creates, root),
        updates: reifyValue(declared.updates, root),
        deletes: reifyValue(declared.deletes, root),
        invalidates: reifyValue(declared.invalidates, { params: request, result: parsedResult }),
      } as MutationEffects;
    }

    if (effects === undefined) return;

    const qc = this.queryClient;
    applyEffects(effects.creates, 'create', qc, rawValues, owner);
    applyEffects(effects.updates, 'update', qc, rawValues, owner);
    applyEffects(effects.deletes, 'delete', qc, rawValues, owner);

    if (effects.invalidates) {
      qc.invalidateQueries(effects.invalidates);
    }
  }

  // ======================================================
  // Retry logic
  // ======================================================

  private executeWithRetry(request: Request): Promise<Result> {
    const retryConfig = resolveRetryConfig(this.def.config?.retry, true);
    const adapter = this.queryClient.getAdapter(this.def.adapterClass);

    if (!adapter.sendMutation) {
      throw new Error(
        `Adapter "${this.def.adapterClass.name}" does not implement sendMutation(). ` +
          `Add a sendMutation() method to handle mutations.`,
      );
    }

    let attemptCtx: Mutation | undefined;
    return withRetry(
      async () => {
        attemptCtx = undefined;
        const abortController = new AbortController();
        const ctx = createExecutionContext(
          this.def.captured,
          (request ?? {}) as Record<string, unknown>,
          this.queryClient.getContext(),
        );
        attemptCtx = ctx;

        return (await adapter.sendMutation!(ctx, abortController.signal)) as Result;
      },
      retryConfig,
      undefined,
      {
        shouldRetry: this.queryClient.shouldRetry,
        // Each attempt has a fresh ctx, so a response here is this attempt's.
        getAttemptStatus: () => getFailedResponseStatus((attemptCtx as { response?: unknown } | undefined)?.response),
      },
    );
  }
}

type Outcome<Result> = { ok: true; value: Result } | { ok: false; error: unknown };

interface Resolvers<Result> {
  resolve: (value: Result | PromiseLike<Result>) => void;
  reject: (error: unknown) => void;
}

interface Drain<Result> {
  promise: Promise<Result>;
  resolve: (value: Result) => void;
  reject: (error: unknown) => void;
  // Outcome of the latest-started call; the shared task settles to it at zero.
  outcome?: Outcome<Result>;
}

function resolveTypename(entityRef: EntityClassOrTypename): string | undefined {
  if (typeof entityRef === 'string') return entityRef;
  const def = getEntityDef(entityRef as new () => Entity);
  return def.typenameValue;
}

function rawValueFor(value: unknown, rawValues: WeakMap<object, unknown>): unknown {
  return typeof value === 'object' && value !== null && rawValues.has(value) ? rawValues.get(value) : value;
}

function applyEffects(
  entries: ReadonlyArray<readonly [EntityClassOrTypename, unknown]> | undefined,
  type: 'create' | 'update' | 'delete',
  qc: QueryClient,
  rawValues: WeakMap<object, unknown>,
  owner: object | undefined,
): void {
  if (!entries) return;
  for (const [entityRef, data] of entries) {
    const typename = resolveTypename(entityRef);
    if (typename !== undefined) {
      const event: MutationEvent = { type, typename, data: rawValueFor(data, rawValues) as Record<string, unknown> };
      qc.applyMutationEvent(owner === undefined ? event : qc.optimisticLayers.confirm(owner, event));
    }
  }
}
