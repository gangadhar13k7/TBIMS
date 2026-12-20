import { describe, expect, it, beforeAll } from "vitest";
import request from "supertest";
import express from "express";
import { createAuthService, hashPassword } from "../src/auth/auth-service.js";
import { createShopRouter } from "../src/routes/shop.js";
import { createInventoryRouter } from "../src/routes/inventory.js";
import { createProductRouter } from "../src/routes/products.js";
import { createProductService } from "../src/services/product-service.js";
import { createP4LowStockAdapter, loadLowStockPriorityQueue, mapDatabaseProductToP4 } from "../src/engines/dsa/index.js";
import { executeWithConcurrencyRetry } from "../src/engines/os/runtime/retry-coordinator.js";
import concurrencyMetrics from "../src/engines/os/runtime/concurrency-metrics.js";
import { errorHandler } from "../src/middleware/error-handler.js";

describe("Three-Engine Integration Gap Fixes (P2 + P3 + P4)", () => {
  let authService;
  let customerToken;
  let staffToken;
  let managerToken;

  beforeAll(async () => {
    const hash = await hashPassword("Pass123!");
    authService = createAuthService({
      secret: "0123456789abcdef0123456789abcdef",
      users: [
        { username: "cust1", passwordHash: hash, role: "customer" },
        { username: "staff1", passwordHash: hash, role: "staff" },
        { username: "mgr1", passwordHash: hash, role: "inventoryManager" },
      ],
    });
    customerToken = (await authService.login({ username: "cust1", password: "Pass123!" })).token;
    staffToken = (await authService.login({ username: "staff1", password: "Pass123!" })).token;
    managerToken = (await authService.login({ username: "mgr1", password: "Pass123!" })).token;
  });

  it("GET /api/shop/products uses P2 searchProducts for query/inStock and returns pagination metadata without leaking internal counts", async () => {
    const mockOps = {
      async listCustomerProducts() {
        return [];
      },
      async isWaitlistAvailable() {
        return false;
      },
    };
    const mockSearch = async (input) => {
      expect(input.q).toBe("lantern");
      expect(input.min_available_qty).toBe("1");
      expect(input.page).toBe("2");
      expect(input.pageSize).toBe("10");
      return {
        hasMore: true,
        products: [
          {
            product_id: 3500,
            stock_code: "LANT-3500",
            description: "Brass Lantern",
            unit_price: "0.00",
            available_qty: 12,
            reserved_qty: 4,
          },
        ],
      };
    };

    const app = express();
    app.use(express.json());
    app.use("/api/shop", createShopRouter(mockOps, authService, { searchProducts: mockSearch }));
    app.use(errorHandler);

    const res = await request(app)
      .get("/api/shop/products?query=lantern&inStock=true&page=2&limit=10")
      .set("Authorization", `Bearer ${customerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.page).toBe(2);
    expect(res.body.limit).toBe(10);
    expect(res.body.hasMore).toBe(true);
    expect(res.body.products).toHaveLength(1);
    expect(res.body.products[0]).toMatchObject({
      id: 3500,
      sku: "LANT-3500",
      name: "Brass Lantern",
      available: 12,
      in_stock: true,
      price_available: true,
    });
    expect(Number(res.body.products[0].unit_price)).toBeGreaterThan(0);
    expect(res.body.products[0].reserved).toBeUndefined();
    expect(res.body.products[0].on_hand).toBeUndefined();
  });

  it("GET /api/products?lowStock=true and GET /api/inventory/low-stock use P2 LowStockPriorityQueue in min-heap order", async () => {
    const mockPool = {
      async query(sql) {
        if (sql.includes("WHERE i.available_qty <= $1")) {
          return {
            rows: [
              { product_id: 20, stock_code: "SKU-20", description: "Medium Low", unit_price: "10.00", available_qty: 7, reserved_qty: 2, created_at: "2026-01-01" },
              { product_id: 5, stock_code: "SKU-5", description: "Critical Low", unit_price: "15.00", available_qty: 1, reserved_qty: 0, created_at: "2026-01-01" },
              { product_id: 12, stock_code: "SKU-12", description: "Zero Avail", unit_price: "20.00", available_qty: 0, reserved_qty: 5, created_at: "2026-01-01" },
            ],
          };
        }
        return { rows: [] };
      },
    };

    const productService = createProductService({
      p1: { async listProducts() { return []; } },
      p2: {
        searchProducts: () => [],
        getLowStockProducts: createP4LowStockAdapter(mockPool, 10),
      },
    });

    const app = express();
    app.use(express.json());
    app.use("/api/products", createProductRouter(productService, authService));
    app.use(
      "/api/inventory",
      createInventoryRouter({}, authService, {
        getLowStockQueue: async ({ threshold, limit }) => {
          const { queue, hasMore } = await loadLowStockPriorityQueue(mockPool, { threshold, limit });
          const items = [];
          while (queue.size > 0) {
            items.push(mapDatabaseProductToP4(queue.pop()));
          }
          return { count: items.length, hasMore, items };
        },
      }),
    );
    app.use(errorHandler);

    const prodRes = await request(app)
      .get("/api/products?lowStock=true")
      .set("Authorization", `Bearer ${staffToken}`);
    expect(prodRes.status).toBe(200);
    expect(prodRes.body.data.products.map((p) => p.id)).toEqual([12, 5, 20]);

    const invRes = await request(app)
      .get("/api/inventory/low-stock?threshold=10")
      .set("Authorization", `Bearer ${staffToken}`);
    expect(invRes.status).toBe(200);
    expect(invRes.body.count).toBe(3);
    expect(invRes.body.items.map((p) => p.available)).toEqual([0, 1, 7]);
    expect(invRes.body.items[0].on_hand).toBe(5);

    const custForbidden = await request(app)
      .get("/api/inventory/low-stock")
      .set("Authorization", `Bearer ${customerToken}`);
    expect(custForbidden.status).toBe(403);
  });

  it("GET /api/inventory/concurrency-metrics exposes P3 metrics snapshot (including lockHold) to authorized roles only", async () => {
    concurrencyMetrics.reset();
    const mockPool = {
      async connect() {
        return {
          async query() { return { rows: [] }; },
          release() {},
        };
      },
    };
    await executeWithConcurrencyRetry(mockPool, async () => "ok");

    const app = express();
    app.use(express.json());
    app.use("/api/inventory", createInventoryRouter({}, authService));
    app.use(errorHandler);

    const staffRes = await request(app)
      .get("/api/inventory/concurrency-metrics")
      .set("Authorization", `Bearer ${staffToken}`);
    expect(staffRes.status).toBe(403);

    const mgrRes = await request(app)
      .get("/api/inventory/concurrency-metrics")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(mgrRes.status).toBe(200);
    expect(mgrRes.body.ok).toBe(true);
    expect(mgrRes.body.metrics.requests).toBe(1);
    expect(mgrRes.body.metrics.lockHold.samples).toBe(1);
  });
});
