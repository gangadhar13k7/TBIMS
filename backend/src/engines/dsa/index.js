import { searchProducts as searchDatabaseProducts } from "./search.js";
import {
  LowStockPriorityQueue,
  createLowStockPriorityQueue,
} from "./low-stock-priority-queue.js";

export const DEFAULT_LOW_STOCK_QUEUE_LIMIT = 100;
export const MAX_LOW_STOCK_QUEUE_LIMIT = 100;

export async function loadLowStockPriorityQueue(
  pool,
  { threshold, limit = DEFAULT_LOW_STOCK_QUEUE_LIMIT } = {}
) {
  if (!Number.isSafeInteger(threshold) || threshold < 0) {
    throw new TypeError("low-stock threshold must be a non-negative integer");
  }

  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LOW_STOCK_QUEUE_LIMIT) {
    throw new TypeError(`limit must be an integer between 1 and ${MAX_LOW_STOCK_QUEUE_LIMIT}`);
  }

  const result = await pool.query(
    `
            SELECT p.product_id, p.stock_code, p.description, p.unit_price, p.created_at,
                   i.available_qty, i.reserved_qty, i.updated_at
            FROM inventory AS i
            INNER JOIN products AS p ON p.product_id = i.product_id
            WHERE i.available_qty <= $1
            ORDER BY i.available_qty ASC, p.product_id ASC
            LIMIT $2
        `,
    [threshold, limit + 1]
  );

  const hasMore = result.rows.length > limit;
  const rows = hasMore ? result.rows.slice(0, limit) : result.rows;
  const queue = createLowStockPriorityQueue(rows, threshold);

  return {
    queue,
    count: queue.size,
    hasMore,
  };
}

/**
 * Maps a raw TBIMS database product+inventory row to the P4 API product shape.
 */
export function mapDatabaseProductToP4(row) {
  const available = Number(row.available_qty ?? 0);
  const reserved = Number(row.reserved_qty ?? 0);
  return {
    id: row.product_id,
    sku: row.stock_code,
    name: row.description,
    category: null,
    unit_price: String(row.unit_price),
    on_hand: available + reserved,
    reserved,
    available,
    created_at: row.created_at,
  };
}

/**
 * Adapts P2's parameterized PostgreSQL search (`search.js`) to the P4
 * `GET /api/products` filter and response contract.
 */
export function createP4DatabaseSearchAdapter(pool) {
  return async function searchP4ProductsFromDatabase(filters = {}) {
    if (filters.category !== undefined) {
      // TBIMS normalized `products` table has no `category` column (`category: null`).
      return [];
    }

    const input = {};
    if (filters.sku !== undefined) {
      input.stock_code = filters.sku;
    }
    if (filters.name !== undefined) {
      input.q = filters.name;
    }

    const result = await searchDatabaseProducts(pool, input);
    const mapped = result.products.map(mapDatabaseProductToP4);

    // `product-search.js` exact SKU matching is case-sensitive; enforce exact match if `sku` was given.
    if (filters.sku !== undefined) {
      return mapped.filter((p) => p.sku === filters.sku);
    }

    return mapped;
  };
}

export function createP4LowStockAdapter(pool, defaultThreshold = 10) {
  return async function getLowStockProductsForP4(filters = {}) {
    if (filters.category !== undefined) {
      return [];
    }

    if (filters.lowStock === true) {
      const { queue } = await loadLowStockPriorityQueue(pool, {
        threshold: defaultThreshold,
        limit: MAX_LOW_STOCK_QUEUE_LIMIT,
      });
      const ordered = [];
      while (queue.size > 0) {
        ordered.push(mapDatabaseProductToP4(queue.pop()));
      }
      return ordered.filter((p) => {
        if (filters.sku !== undefined && p.sku !== filters.sku) return false;
        if (
          filters.name !== undefined &&
          !p.name.toLowerCase().includes(filters.name.trim().toLowerCase())
        ) {
          return false;
        }
        return true;
      });
    }

    const input = {
      min_available_qty: String(defaultThreshold + 1),
      ...(filters.sku !== undefined ? { stock_code: filters.sku } : {}),
      ...(filters.name !== undefined ? { q: filters.name } : {}),
    };
    const result = await searchDatabaseProducts(pool, input);
    const mapped = result.products.map(mapDatabaseProductToP4);
    if (filters.sku !== undefined) {
      return mapped.filter((p) => p.sku === filters.sku);
    }
    return mapped;
  };
}

export {
  searchDatabaseProducts as searchProducts,
  LowStockPriorityQueue,
  createLowStockPriorityQueue,
};
