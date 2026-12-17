import { performance } from "node:perf_hooks";
import concurrencyMetrics from "./concurrency-metrics.js";
import { getLockTimeoutMs, configureLockTimeout, isLockTimeout } from "./lock-timeout.js";
import { isRetryable, waitBeforeRetry } from "./deadlock-recovery.js";
import { rollbackTransaction, releaseDatabaseClient } from "./lock-release.js";

function getDefaultMaxAttempts() {
  return Number(process.env.RESERVATION_MAX_ATTEMPTS || 4);
}

const COMMIT_CONFIRMED_ABORT_CODES = new Set(["40001", "40P01"]);

/**
 * Executes a complete database transaction with:
 * - Isolated `BEGIN ISOLATION LEVEL READ COMMITTED` boundary
 * - Per-transaction `SET LOCAL lock_timeout`
 * - Automatic rollback and safe client release/destruction on failure
 * - Bounded exponential-backoff retries on retryable concurrency/transient errors
 *   using a fresh database client per attempt
 *
 * @template T
 * @param {import('pg').Pool} pool
 * @param {(client: import('pg').PoolClient) => Promise<T>} workFn
 * @param {Object} [options]
 * @param {number} [options.maxAttempts]
 * @param {number} [options.lockTimeoutMs]
 * @param {(error: any) => any} [options.mapError]
 * @returns {Promise<T>}
 */
export async function executeWithConcurrencyRetry(pool, workFn, options = {}) {
  const maxAttempts = options.maxAttempts ?? getDefaultMaxAttempts();
  const lockTimeoutMs = options.lockTimeoutMs ?? getLockTimeoutMs();
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
    throw new TypeError("maxAttempts must be an integer from 1 to 5");
  }

  const started = performance.now();
  concurrencyMetrics.requestStarted();

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let client;
      let transactionStarted = false;
      let commitAttempted = false;
      let caughtError;
      let rollbackError;

      try {
        client = await pool.connect();
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED;");
        transactionStarted = true;
        await configureLockTimeout(client, lockTimeoutMs);

        const txStarted = performance.now();
        try {
          const result = await workFn(client);

          commitAttempted = true;
          await client.query("COMMIT;");
          transactionStarted = false;
          return result;
        } finally {
          concurrencyMetrics.lockHold(performance.now() - txStarted);
        }
      } catch (error) {
        caughtError = error;
        rollbackError = await rollbackTransaction(client, transactionStarted);

        const canRetryError = commitAttempted
          ? COMMIT_CONFIRMED_ABORT_CODES.has(error?.code)
          : isRetryable(error);
        const retry = !rollbackError && canRetryError && attempt < maxAttempts;
        if (canRetryError) {
          concurrencyMetrics.concurrencyError(isLockTimeout(error) ? "55P03" : error.code, retry);
        }

        if (retry) {
          releaseDatabaseClient(client, caughtError, rollbackError);
          client = undefined;
          await waitBeforeRetry(attempt);
          continue;
        }

        throw options.mapError ? options.mapError(error) : error;
      } finally {
        releaseDatabaseClient(client, caughtError, rollbackError);
      }
    }

    throw new Error("Transaction retry limit reached.");
  } catch (error) {
    concurrencyMetrics.requestFailed(error?.code);
    throw error;
  } finally {
    concurrencyMetrics.requestFinished(performance.now() - started);
  }
}
