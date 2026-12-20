import { DomainError } from '@erp/kernel';
import type { PoolClient } from 'pg';

export interface IdempotencyContext {
  tenantId: string;
  actorId: string;
  /** Optional: when absent the call runs exactly once with no replay bookkeeping. */
  key: string | undefined;
  hash: string;
}

/**
 * Wrap a lifecycle write (approve/cancel, master-data create, period
 * transition) with the same idempotency guarantees the financial posting
 * functions use, without rewriting those functions.
 *
 * `begin` and `complete` run inside the caller's tenant transaction, so a
 * failure of `run` rolls the idempotency record back too. On replay the stored
 * response is returned with `idempotentReplay: true`.
 */
export async function idempotent<T>(
  client: PoolClient,
  context: IdempotencyContext,
  run: () => Promise<T>,
  parse: (raw: unknown) => T,
): Promise<T> {
  if (context.key === undefined || context.key === null) {
    return run();
  }
  if (!context.key.trim() || context.key.length > 128) {
    throw new DomainError(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'Supply an Idempotency-Key of up to 128 characters',
    );
  }
  const begin = await client.query(
    'SELECT platform.idempotency_begin($1, $2, $3, $4) AS response',
    [context.tenantId, context.actorId, context.key, context.hash],
  );
  const previous = begin.rows[0]?.response ?? null;
  if (previous !== null) {
    return parse({ ...(previous as Record<string, unknown>), idempotentReplay: true });
  }
  const value = await run();
  await client.query('SELECT platform.idempotency_complete($1, $2, $3, $4::jsonb)', [
    context.tenantId,
    context.actorId,
    context.key,
    JSON.stringify(value),
  ]);
  return value;
}