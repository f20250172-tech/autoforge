// @ts-check
/**
 * Keeps the cached model answers of one build apart from those of every other build.
 *
 * A build that is resumed after a pause gets its own answers back and spends no quota twice. A new build, and one that
 * a person retries, asks again: repeating the answers that led to a failure can only lead to the same failure.
 *
 * Within a run rejected answers stay in the cache too. A step that is interrupted starts again from its beginning; if
 * it had to pay for its rejected attempts again, a step that needs more requests than one quota window allows would
 * never end. No request is answered twice with the same rejected answer, because every further attempt has another
 * salt and tells the model why the one before was rejected.
 */

/** @typedef {import('../types.js').LlmRouter} LlmRouter */

/**
 * @template {import('../types.js').RunContext<any>} C
 * @param {C} ctx
 * @returns {C} the same context, whose `services.llm` answers only from the cache of this run and this retry
 */
export function withRunCache(ctx) {
  const { services } = ctx;
  const scope = `${ctx.runId}#retry${ctx.getRun().progress.retries ?? 0}`;
  /** @template {{ cacheSalt?: string }} R @param {R} request @returns {R} */
  const scoped = (request) => ({ ...request, cacheSalt: `${scope}|${request.cacheSalt ?? ''}` });
  /** @type {LlmRouter} */
  const llm = {
    ...services.llm,
    complete: (request) => services.llm.complete(scoped(request)),
    completeJson: (request) => services.llm.completeJson({ ...scoped(request), keepRejected: true }),
  };
  return Object.create(ctx, { services: { value: Object.create(services, { llm: { value: llm, enumerable: true } }) } });
}
