import { describe, expect, it, beforeAll } from "vitest";
import request from "supertest";
import { createApp } from "../src/server.js";
import { createAuthService, hashPassword } from "../src/auth/auth-service.js";
import { createP1Operations } from "../src/engines/dbms/p1-operations.js";

function createSchemaMockPool({ hasMigration003 = false, failWith = null } = {}) {
  const executedSql = [];

  const runQuery = async (sql, params = []) => {
    const text = String(sql).trim();
    executedSql.push(text);

    if (failWith) {
      throw failWith;
    }

    if (text.includes("to_regclass('public.reservation_queue')")) {
      return {
        rows: [
          {
            has_queue_table: hasMigration003,
            has_expires_at: hasMigration003,
          },
        ],
      };
    }

    if (
      !hasMigration003 &&
      (text.includes("reservation_queue") || text.includes("expires_at"))
    ) {
      const err = new Error(
        `Unexpected SQL referencing migration 003 schema when absent: ${text}`
      );
      err.code = "42P01";
      throw err;
    }

    if (text.startsWith("BEGIN") || text.startsWith("COMMIT") || text.startsWith("ROLLBACK")) {
      return { rows: [] };
    }
    if (text.includes("SET LOCAL lock_timeout")) {
      return { rows: [] };
    }
    if (text.includes("SELECT current_database()")) {
      return {
        rows: [
          {
            database: "tbims_test",
            server_time: new Date().toISOString(),
            version: "PostgreSQL 16",
          },
        ],
      };
    }
    if (text.includes("FROM information_schema.tables")) {
      return {
        rows: hasMigration003
          ? [{ table_name: "products" }, { table_name: "orders" }, { table_name: "reservation_queue" }]
          : [{ table_name: "products" }, { table_name: "orders" }],
      };
    }
    if (text.startsWith("SELECT count(*)::int AS count FROM")) {
      return { rows: [{ count: 1 }] };
    }
    if (text.includes("FROM products p") && text.includes("LEFT JOIN inventory i")) {
      return {
        rows: [
          {
            id: 1,
            sku: "SKU-1",
            name: "Test Widget",
            unit_price: "199.00",
            available: 5,
            in_stock: true,
          },
        ],
      };
    }
    if (text.includes("FROM products") && text.includes("WHERE product_id =")) {
      return {
        rows: [
          {
            product_id: 1,
            stock_code: "SKU-1",
            description: "Test Widget",
            unit_price: "199.00",
          },
        ],
      };
    }
    if (text.includes("FROM inventory") && text.includes("FOR UPDATE")) {
      const availableQty = params?.[0]?.[0] === 1 ? 5 : 0;
      return {
        rows: [
          {
            product_id: 1,
            available_qty: availableQty,
            reserved_qty: 0,
          },
        ],
      };
    }
    if (text.includes("INSERT INTO orders")) {
      return {
        rows: [
          {
            order_id: 101,
            customer_name: params[0] || "cust1",
            order_status: "PENDING",
            created_at: new Date().toISOString(),
          },
        ],
      };
    }
    if (text.includes("INSERT INTO reservations") && text.includes("RETURNING reservation_id, expires_at")) {
      return {
        rows: [{ reservation_id: 501, expires_at: new Date(Date.now() + 900000).toISOString() }],
      };
    }
    if (text.includes("INSERT INTO reservation_queue")) {
      return { rows: [{ queue_position: 1 }] };
    }
    if (text.includes("SELECT order_id, customer_name, order_status FROM orders WHERE order_id = $1 FOR UPDATE")) {
      return {
        rows: [{ order_id: Number(params[0]), customer_name: "cust1", order_status: "PENDING" }],
      };
    }
    if (text.includes("FROM reservations") && text.includes("WHERE order_id = $1") && text.includes("FOR UPDATE")) {
      return {
        rows: [{ reservation_id: 501, product_id: 1, quantity: 1, reservation_status: "ACTIVE" }],
      };
    }
    if (text.includes("INSERT INTO stock_transactions")) {
      return { rows: [{ transaction_id: 901 }] };
    }
    if (text.includes("SELECT available_qty, reserved_qty FROM inventory WHERE product_id = $1")) {
      return { rows: [{ available_qty: 15, reserved_qty: 0 }] };
    }
    if (text.includes("FROM orders o") && text.includes("GROUP BY o.order_id")) {
      return {
        rows: [
          {
            id: 101,
            orderNumber: "ORD-2026-101",
            customerName: "cust1",
            status: "PENDING",
            createdAt: new Date().toISOString(),
            waitlisted: false,
            queuePositions: [],
            totalAmount: "199.00",
            items: [
              {
                orderItemId: 1,
                productId: 1,
                productSku: "SKU-1",
                productName: "Test Widget",
                quantity: 1,
                unitPrice: "199.00",
              },
            ],
          },
        ],
      };
    }

    return { rows: [] };
  };

  return {
    executedSql,
    query: runQuery,
    async connect() {
      return {
        query: runQuery,
        release() {},
      };
    },
  };
}

describe("Migration 003 optionality & controlled waitlist degradation", () => {
  let authService;
  let customerToken;
  let managerToken;

  beforeAll(async () => {
    const hash = await hashPassword("Pass123!");
    authService = createAuthService({
      secret: "0123456789abcdef0123456789abcdef",
      users: [
        { username: "cust1", passwordHash: hash, role: "customer" },
        { username: "mgr1", passwordHash: hash, role: "inventoryManager" },
      ],
    });
    customerToken = (await authService.login({ username: "cust1", password: "Pass123!" })).token;
    managerToken = (await authService.login({ username: "mgr1", password: "Pass123!" })).token;
  });

  it("starts cleanly and serves health, shop products, ordinary checkout, order history, and cancel without migration 003", async () => {
    const mockPool = createSchemaMockPool({ hasMigration003: false });
    const p1Operations = createP1Operations(mockPool);
    const app = createApp({ authService, p1Operations });

    const healthRes = await request(app).get("/api/health");
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.status).toBe("ok");

    const productsRes = await request(app)
      .get("/api/shop/products")
      .set("Authorization", `Bearer ${customerToken}`);
    expect(productsRes.status).toBe(200);
    expect(productsRes.body.waitlistAvailable).toBe(false);
    expect(productsRes.body.products).toHaveLength(1);

    const checkoutRes = await request(app)
      .post("/api/shop/checkout")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({ items: [{ productId: 1, quantity: 2 }], allowWaitlist: false });
    expect(checkoutRes.status).toBe(201);
    expect(checkoutRes.body.order.waitlisted).toBe(false);

    const ordersRes = await request(app)
      .get("/api/shop/orders")
      .set("Authorization", `Bearer ${customerToken}`);
    expect(ordersRes.status).toBe(200);
    expect(ordersRes.body.orders).toHaveLength(1);
    expect(ordersRes.body.orders[0].waitlisted).toBe(false);

    const orderDetailRes = await request(app)
      .get("/api/shop/orders/101")
      .set("Authorization", `Bearer ${customerToken}`);
    expect(orderDetailRes.status).toBe(200);
    expect(orderDetailRes.body.order.id).toBe(101);

    const cancelRes = await request(app)
      .post("/api/shop/orders/101/cancel")
      .set("Authorization", `Bearer ${customerToken}`);
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.order.status).toBe("CANCELLED");

    const inspectAbsent = await p1Operations.inspectDatabase();
    expect(inspectAbsent.ok).toBe(true);
    expect(inspectAbsent.waitlistAvailable).toBe(false);

    const receiveRes = await p1Operations.receiveStock({
      productId: 1,
      sku: "SKU-1",
      quantity: 10,
      performedBy: "mgr1",
    });
    expect(receiveRes.promotedOrders).toEqual([]);

    // Verify no SQL touched reservation_queue or expires_at
    const forbiddenSql = mockPool.executedSql.filter(
      (q) =>
        !q.includes("to_regclass('public.reservation_queue')") &&
        (q.includes("reservation_queue") || q.includes("expires_at"))
    );
    expect(forbiddenSql).toEqual([]);
  });

  it("returns 503 WAITLIST_UNAVAILABLE for waitlist checkout, queue inspection, and expiration when migration 003 is absent", async () => {
    const mockPool = createSchemaMockPool({ hasMigration003: false });
    const p1Operations = createP1Operations(mockPool);
    const app = createApp({ authService, p1Operations });

    // Request quantity 10 when available is 5 with allowWaitlist: true
    const waitlistCheckoutRes = await request(app)
      .post("/api/shop/checkout")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({ items: [{ productId: 1, quantity: 10 }], allowWaitlist: true });
    expect(waitlistCheckoutRes.status).toBe(503);
    expect(waitlistCheckoutRes.body.error.code).toBe("WAITLIST_UNAVAILABLE");

    // Ensure no order was inserted when waitlist was unavailable
    expect(mockPool.executedSql.some((q) => q.includes("INSERT INTO orders"))).toBe(false);

    const queueRes = await request(app)
      .get("/api/inventory/queue/1")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(queueRes.status).toBe(503);
    expect(queueRes.body.error.code).toBe("WAITLIST_UNAVAILABLE");

    const expireRes = await request(app)
      .post("/api/orders/expire")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(expireRes.status).toBe(503);
    expect(expireRes.body.error.code).toBe("WAITLIST_UNAVAILABLE");
  });

  it("preserves FIFO waitlist checkout when migration 003 is present", async () => {
    const mockPool = createSchemaMockPool({ hasMigration003: true });
    const p1Operations = createP1Operations(mockPool);
    const app = createApp({ authService, p1Operations });

    const productsRes = await request(app)
      .get("/api/shop/products")
      .set("Authorization", `Bearer ${customerToken}`);
    expect(productsRes.status).toBe(200);
    expect(productsRes.body.waitlistAvailable).toBe(true);

    const waitlistCheckoutRes = await request(app)
      .post("/api/shop/checkout")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({ items: [{ productId: 1, quantity: 10 }], allowWaitlist: true });
    expect(waitlistCheckoutRes.status).toBe(202);
    expect(waitlistCheckoutRes.body.order.waitlisted).toBe(true);
    expect(waitlistCheckoutRes.body.order.queuePositions[0].queuePosition).toBe(1);
  });

  it("does not swallow unrelated database errors during schema detection", async () => {
    const connErr = new Error("connect ECONNREFUSED");
    connErr.code = "ECONNREFUSED";
    const mockPool = createSchemaMockPool({ failWith: connErr });
    const p1Operations = createP1Operations(mockPool);
    const app = createApp({ authService, p1Operations });

    const res = await request(app)
      .get("/api/shop/orders")
      .set("Authorization", `Bearer ${customerToken}`);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("DATABASE_UNAVAILABLE");
  });
});
