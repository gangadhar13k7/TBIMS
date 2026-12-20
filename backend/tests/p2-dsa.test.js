import { describe, expect, it } from "vitest";
import {
  buildProductSearchQuery,
  createProductSearchHandler,
  searchProducts,
  ProductSearchInputError,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
} from "../src/engines/dsa/search.js";
import {
  LowStockPriorityQueue,
  createLowStockPriorityQueue,
} from "../src/engines/dsa/low-stock-priority-queue.js";
import {
  loadLowStockPriorityQueue,
  createP4DatabaseSearchAdapter,
  mapDatabaseProductToP4,
} from "../src/engines/dsa/index.js";

const SAMPLE_ROWS = [
  {
    product_id: 1,
    stock_code: "SKU-100",
    description: "White Hanging Heart",
    unit_price: "2.55",
    created_at: "2026-01-01T00:00:00Z",
    available_qty: 12,
    reserved_qty: 3,
    updated_at: "2026-01-02T00:00:00Z",
  },
  {
    product_id: 2,
    stock_code: "SKU-200",
    description: "Metal Lantern",
    unit_price: "7.95",
    created_at: "2026-01-01T00:00:00Z",
    available_qty: 2,
    reserved_qty: 1,
    updated_at: "2026-01-02T00:00:00Z",
  },
  {
    product_id: 3,
    stock_code: "SKU-300",
    description: "Ceramic Mug",
    unit_price: "4.50",
    created_at: "2026-01-01T00:00:00Z",
    available_qty: 2,
    reserved_qty: 0,
    updated_at: "2026-01-02T00:00:00Z",
  },
];

describe("P2 DSA Engine — Product Search", () => {
  it("builds parameterized SQL with normalized text, numeric filters, sorting, and pagination", () => {
    const built = buildProductSearchQuery({
      q: "  Heart  ",
      min_unit_price: "2.00",
      max_available_qty: "20",
      sortBy: "available_qty",
      sortOrder: "desc",
      page: "2",
      pageSize: "10",
    });

    expect(built.sql).toContain("FROM products AS p");
    expect(built.sql).toContain("LEFT JOIN inventory AS i ON i.product_id = p.product_id");
    expect(built.sql).toContain("ORDER BY i.available_qty DESC NULLS LAST, p.product_id ASC");
    expect(built.values).toEqual(["heart", 2, 20, 11, 10]);
    expect(built.page).toBe(2);
    expect(built.pageSize).toBe(10);
  });

  it("rejects invalid sort fields, sort orders, page bounds, and inverted intervals", async () => {
    await expect(searchProducts({ query: async () => ({ rows: [] }) }, { q: "a", sortBy: "unknown" })).rejects.toThrow(
      ProductSearchInputError
    );
    await expect(searchProducts({ query: async () => ({ rows: [] }) }, { q: "a", sortOrder: "sideways" })).rejects.toThrow(
      ProductSearchInputError
    );
    await expect(
      searchProducts({ query: async () => ({ rows: [] }) }, { page: "0" })
    ).rejects.toThrow(ProductSearchInputError);
    await expect(
      searchProducts({ query: async () => ({ rows: [] }) }, { pageSize: String(MAX_PAGE_SIZE + 1) })
    ).rejects.toThrow(ProductSearchInputError);
    await expect(
      searchProducts({ query: async () => ({ rows: [] }) }, { min_unit_price: "10", max_unit_price: "2" })
    ).rejects.toThrow(ProductSearchInputError);
  });

  it("returns empty result without querying PostgreSQL when no query or filter is given", async () => {
    let called = false;
    const pool = {
      async query() {
        called = true;
        return { rows: [] };
      },
    };

    const result = await searchProducts(pool, { q: "   " });
    expect(called).toBe(false);
    expect(result).toEqual({
      count: 0,
      products: [],
      page: 1,
      pageSize: DEFAULT_PAGE_SIZE,
      hasMore: false,
    });
  });

  it("paginates results using pageSize + 1 lookahead and reports hasMore accurately", async () => {
    const pool = {
      async query() {
        return { rows: SAMPLE_ROWS };
      },
    };

    const result = await searchProducts(pool, { q: "sku", page: "1", pageSize: "2" });
    expect(result.count).toBe(2);
    expect(result.hasMore).toBe(true);
    expect(result.products).toHaveLength(2);
  });

  it("search HTTP handler returns 400 on invalid input and 500 on DB failure", async () => {
    const handler = createProductSearchHandler({
      async query() {
        throw new Error("db down");
      },
    });

    const makeRes = () => {
      const res = { statusCode: 200, body: null };
      res.status = (code) => {
        res.statusCode = code;
        return res;
      };
      res.json = (payload) => {
        res.body = payload;
        return res;
      };
      return res;
    };

    const badRes = makeRes();
    await handler({ query: { page: "0" } }, badRes);
    expect(badRes.statusCode).toBe(400);
    expect(badRes.body.status).toBe("error");

    const errRes = makeRes();
    await handler({ query: { q: "heart" } }, errRes);
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body.message).toBe("Product search failed");
  });
});

describe("P2 DSA Engine — Low-Stock Priority Queue (Min-Heap)", () => {
  it("pops products in ascending available_qty order with ascending product_id tie-breaker", () => {
    const queue = createLowStockPriorityQueue(
      [
        { product_id: 10, available_qty: 5 },
        { product_id: 3, available_qty: 2 },
        { product_id: 1, available_qty: 2 },
        { product_id: 7, available_qty: 0 },
        { product_id: 9, available_qty: 15 },
        { product_id: 8, available_qty: null },
      ],
      5
    );

    expect(queue.size).toBe(4);
    expect(queue.pop().product_id).toBe(7);
    expect(queue.pop().product_id).toBe(1);
    expect(queue.pop().product_id).toBe(3);
    expect(queue.pop().product_id).toBe(10);
    expect(queue.pop()).toBeNull();
  });

  it("updates existing product quantities, rebalances heap, and removes items above threshold", () => {
    const queue = new LowStockPriorityQueue(5);
    queue.insert({ product_id: 1, available_qty: 4 });
    queue.insert({ product_id: 2, available_qty: 2 });
    queue.insert({ product_id: 1, available_qty: 1 }); // duplicate product_id updates in place

    expect(queue.size).toBe(2);
    expect(queue.update(2, 10)).toBe(true); // exceeds threshold -> removed
    expect(queue.size).toBe(1);
    expect(queue.pop()).toEqual({ product_id: 1, available_qty: 1 });
  });

  it("rejects invalid thresholds and malformed products", () => {
    expect(() => new LowStockPriorityQueue(-1)).toThrow(TypeError);
    expect(() => new LowStockPriorityQueue(1.5)).toThrow(TypeError);
    const queue = new LowStockPriorityQueue(5);
    expect(() => queue.insert({ product_id: 0, available_qty: 1 })).toThrow(TypeError);
    expect(() => queue.insert({ product_id: 1, available_qty: -2 })).toThrow(TypeError);
  });

  it("loads bounded low-stock snapshot from PostgreSQL pool without mutating inventory", async () => {
    const pool = {
      async query(_sql, params) {
        expect(params).toEqual([5, 3]); // threshold=5, limit+1=3
        return { rows: [SAMPLE_ROWS[1], SAMPLE_ROWS[2], SAMPLE_ROWS[0]] };
      },
    };

    const result = await loadLowStockPriorityQueue(pool, { threshold: 5, limit: 2 });
    expect(result.count).toBe(2);
    expect(result.hasMore).toBe(true);
    expect(result.queue.pop().product_id).toBe(2);
    expect(result.queue.pop().product_id).toBe(3);
  });
});

describe("P2 DSA Engine — P4 Search Adapter", () => {
  it("maps database product+inventory rows to P4 API shape with on_hand = available_qty + reserved_qty", () => {
    const mapped = mapDatabaseProductToP4(SAMPLE_ROWS[0]);
    expect(mapped).toEqual({
      id: 1,
      sku: "SKU-100",
      name: "White Hanging Heart",
      category: null,
      unit_price: "2.55",
      on_hand: 15,
      reserved: 3,
      available: 12,
      created_at: "2026-01-01T00:00:00Z",
    });
  });

  it("adapts P4 sku/name filters to P2 PostgreSQL search and preserves exact case-sensitive sku match", async () => {
    const queries = [];
    const pool = {
      async query(sql, values) {
        queries.push({ sql, values });
        return {
          rows: [
            SAMPLE_ROWS[0],
            { ...SAMPLE_ROWS[0], product_id: 99, stock_code: "sku-100" },
          ],
        };
      },
    };

    const searchAdapter = createP4DatabaseSearchAdapter(pool);
    const matches = await searchAdapter({ sku: "SKU-100", name: "heart" });
    expect(queries).toHaveLength(1);
    expect(matches).toHaveLength(1);
    expect(matches[0].id).toBe(1);
    expect(matches[0].on_hand).toBe(15);

    // Non-empty category returns [] because TBIMS schema has no category column
    expect(await searchAdapter({ category: "Accessories" })).toEqual([]);
  });
});
