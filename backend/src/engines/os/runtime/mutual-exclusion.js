import { performance } from "node:perf_hooks";
import concurrencyMetrics from "./concurrency-metrics.js";

/**
 * Acquires PostgreSQL row-level locks on `inventory` for all requested products
 * in a single deterministic `ORDER BY i.product_id` query.
 *
 * @param {import('pg').PoolClient} client
 * @param {number[]} orderedProductIds
 * @returns {Promise<Map<number, { product_id: number, available_qty: number, reserved_qty: number, damaged_qty: number, quarantine_qty: number }>>}
 */
export async function lockInventoryRows(client, orderedProductIds) {
  if (!Array.isArray(orderedProductIds) || orderedProductIds.length === 0) {
    return new Map();
  }

  const started = performance.now();
  try {
    const result = await client.query(
      `SELECT i.product_id, i.available_qty, i.reserved_qty, i.damaged_qty, i.quarantine_qty
       FROM inventory i
       WHERE i.product_id = ANY($1::int[])
       ORDER BY i.product_id FOR UPDATE OF i;`,
      [orderedProductIds]
    );
    return new Map(result.rows.map((row) => [row.product_id, row]));
  } finally {
    concurrencyMetrics.lockWait(performance.now() - started);
  }
}
