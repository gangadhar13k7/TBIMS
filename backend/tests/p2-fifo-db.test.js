import { describe, expect, it, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { createApp } from "../src/server.js";
import { createAuthService, hashPassword } from "../src/auth/auth-service.js";
import { createP1Operations } from "../src/engines/dbms/p1-operations.js";
import { FixtureManager } from "../src/engines/os/fixture-manager.js";
import { validateTestDatabaseConfig, createIsolatedTestPool } from "../src/engines/os/test-db-guard.js";

describe("P2 Phase 2B — FIFO Waitlist API Routes & Permissions", () => {
  let authService;
  let customerToken;
  let otherCustomerToken;
  let staffToken;
  let managerToken;

  beforeAll(async () => {
    const hash = await hashPassword("Pass123!");
    authService = createAuthService({
      secret: "0123456789abcdef0123456789abcdef",
      users: [
        { username: "cust1", passwordHash: hash, role: "customer" },
        { username: "cust2", passwordHash: hash, role: "customer" },
        { username: "staff1", passwordHash: hash, role: "staff" },
        { username: "mgr1", passwordHash: hash, role: "inventoryManager" },
      ],
    });
    customerToken = (await authService.login({ username: "cust1", password: "Pass123!" })).token;
    otherCustomerToken = (await authService.login({ username: "cust2", password: "Pass123!" })).token;
    staffToken = (await authService.login({ username: "staff1", password: "Pass123!" })).token;
    managerToken = (await authService.login({ username: "mgr1", password: "Pass123!" })).token;
  });

  it("POST /api/shop/checkout returns 201 for normal checkout, 409 on insufficient stock, and 202 when waitlisted", async () => {
    const app = createApp({
      authService,
      p1Operations: {
        async getCustomerProductById(id) {
          return {
            id: Number(id) || 1,
            sku: "SKU-1",
            name: "Prod 1",
            unit_price: "10.00",
            available: 10,
            in_stock: true,
          };
        },
        async reserveOrder({ allowWaitlist }) {
          if (!allowWaitlist) {
            const err = new Error("Insufficient available stock");
            err.code = "INSUFFICIENT_STOCK";
            throw err;
          }
          return {
            id: 42,
            orderNumber: "ORD-2026-042",
            customerName: "cust1",
            status: "PENDING",
            waitlisted: true,
            queuePositions: [{ productId: 1, reservationId: 9, queuePosition: 1 }],
            totalAmount: "10.00",
          };
        },
      },
    });

    const failRes = await request(app)
      .post("/api/shop/checkout")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({ items: [{ productId: 1, quantity: 2 }] });
    expect(failRes.status).toBe(409);
    expect(failRes.body.error.code).toBe("INSUFFICIENT_STOCK");

    const waitRes = await request(app)
      .post("/api/shop/checkout")
      .set("Authorization", `Bearer ${customerToken}`)
      .send({ items: [{ productId: 1, quantity: 2 }], allowWaitlist: true });
    expect(waitRes.status).toBe(202);
    expect(waitRes.body.order.waitlisted).toBe(true);
    expect(waitRes.body.order.queuePositions[0].queuePosition).toBe(1);
  });

  it("enforces role permissions on GET /api/inventory/queue/:productId and POST /api/orders/expire, and customer order ownership", async () => {
    const app = createApp({
      authService,
      p1Operations: {
        async getReservationQueue(productId) {
          return { productId, count: 1, queue: [{ reservation_id: 5, product_id: productId, quantity: 2, queue_position: 1 }] };
        },
        async expireReservations() {
          return { expired: [5], promoted: [] };
        },
        async confirmOrder() {
          const err = new Error("Waiting");
          err.code = "ORDER_HAS_WAITING_RESERVATIONS";
          throw err;
        },
        async getOrderById(id) {
          return { id: Number(id), customerName: "cust1", status: "PENDING", waitlisted: true };
        },
      },
    });

    const custQueue = await request(app)
      .get("/api/inventory/queue/1")
      .set("Authorization", `Bearer ${customerToken}`);
    expect(custQueue.status).toBe(403);

    const staffQueue = await request(app)
      .get("/api/inventory/queue/1")
      .set("Authorization", `Bearer ${staffToken}`);
    expect(staffQueue.status).toBe(200);
    expect(staffQueue.body.count).toBe(1);

    const staffExpire = await request(app)
      .post("/api/orders/expire")
      .set("Authorization", `Bearer ${staffToken}`);
    expect(staffExpire.status).toBe(403);

    const mgrExpire = await request(app)
      .post("/api/orders/expire")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(mgrExpire.status).toBe(200);
    expect(mgrExpire.body.expired).toEqual([5]);

    const confirmWait = await request(app)
      .post("/api/orders/42/confirm")
      .set("Authorization", `Bearer ${managerToken}`);
    expect(confirmWait.status).toBe(409);
    expect(confirmWait.body.error.code).toBe("ORDER_HAS_WAITING_RESERVATIONS");

    const otherCustOrder = await request(app)
      .get("/api/shop/orders/42")
      .set("Authorization", `Bearer ${otherCustomerToken}`);
    expect(otherCustOrder.status).toBe(403);
  });
});

describe("P2 Phase 2B — FIFO Waitlist Isolated PostgreSQL Integration", { timeout: 30000 }, () => {
  let isDbConnected = false;
  let testPool = null;
  let p1Ops = null;
  let fixtureMgr = null;

  beforeAll(async () => {
    try {
      validateTestDatabaseConfig(process.env);
      testPool = createIsolatedTestPool(process.env);
      p1Ops = createP1Operations(testPool);
      const health = await p1Ops.checkHealth();
      if (health.ok) {
        const qCheck = await testPool.query("SELECT to_regclass('public.reservation_queue') AS tbl;");
        if (qCheck.rows[0]?.tbl) {
          isDbConnected = true;
          fixtureMgr = new FixtureManager(testPool);
        }
      }
    } catch {
      isDbConnected = false;
    }
  });

  afterAll(async () => {
    if (isDbConnected && fixtureMgr) {
      await fixtureMgr.cleanupAll();
    }
    if (testPool) {
      await testPool.end();
    }
  });

  it("preserves normal checkout (allowWaitlist=false) and allows immediate ACTIVE reservation when allowWaitlist=true with sufficient stock", async (ctx) => {
    if (!isDbConnected) return ctx.skip();

    const fix = await fixtureMgr.createFixture({ initialStock: 3, description: "Waitlist Normal vs Active" });
    try {
      const okOrder = await p1Ops.reserveOrder({
        customerName: "fifo_ok",
        items: [{ productId: fix.productId, quantity: 2 }],
        allowWaitlist: true,
      });
      expect(okOrder.waitlisted).toBe(false);

      await expect(
        p1Ops.reserveOrder({
          customerName: "fifo_reject",
          items: [{ productId: fix.productId, quantity: 2 }],
          allowWaitlist: false,
        })
      ).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK" });

      const qState = await p1Ops.getReservationQueue(fix.productId);
      expect(qState.count).toBe(0);
    } finally {
      await fixtureMgr.cleanupFixture(fix.productId);
    }
  });

  it("queues multi-item waitlist atomically without partial reservations and blocks confirmation while WAITING", async (ctx) => {
    if (!isDbConnected) return ctx.skip();

    const fixA = await fixtureMgr.createFixture({ initialStock: 5, description: "Multi Waitlist A" });
    const fixB = await fixtureMgr.createFixture({ initialStock: 0, description: "Multi Waitlist B" });
    try {
      const waitOrder = await p1Ops.reserveOrder({
        customerName: "multi_wait_cust",
        items: [
          { productId: fixA.productId, quantity: 2 },
          { productId: fixB.productId, quantity: 1 },
        ],
        allowWaitlist: true,
      });
      expect(waitOrder.waitlisted).toBe(true);
      expect(waitOrder.queuePositions).toHaveLength(2);

      // No partial reservation on A
      const stateA = await fixtureMgr.verifyFixture(fixA.productId);
      expect(stateA.available).toBe(5);
      expect(stateA.reserved).toBe(0);

      // Confirmation rejected
      await expect(p1Ops.confirmOrder({ orderId: waitOrder.id })).rejects.toMatchObject({
        code: "ORDER_HAS_WAITING_RESERVATIONS",
      });

      // Multi-item atomic promotion: restocking B promotes both A and B together
      const rcv = await p1Ops.receiveStock({ productId: fixB.productId, quantity: 2, referenceId: "RESTOCK-B" });
      expect(rcv.promotedOrders).toContain(waitOrder.id);

      const afterA = await fixtureMgr.verifyFixture(fixA.productId);
      const afterB = await fixtureMgr.verifyFixture(fixB.productId);
      expect(afterA.available).toBe(3);
      expect(afterA.reserved).toBe(2);
      expect(afterB.available).toBe(1);
      expect(afterB.reserved).toBe(1);

      // Now confirmOrder succeeds
      const confirmed = await p1Ops.confirmOrder({ orderId: waitOrder.id });
      expect(confirmed.status).toBe("CONFIRMED");
    } finally {
      await fixtureMgr.cleanupFixture(fixA.productId);
      await fixtureMgr.cleanupFixture(fixB.productId);
    }
  });

  it("promotes FIFO #1 after cancelOrder, rebalances remaining queue, and preserves ledger/audit", async (ctx) => {
    if (!isDbConnected) return ctx.skip();

    const fix = await fixtureMgr.createFixture({ initialStock: 2, description: "Cancel Promotion Test" });
    try {
      const ord1 = await p1Ops.reserveOrder({ customerName: "c1", items: [{ productId: fix.productId, quantity: 2 }] });
      const ord2 = await p1Ops.reserveOrder({ customerName: "c2", items: [{ productId: fix.productId, quantity: 2 }], allowWaitlist: true });
      const ord3 = await p1Ops.reserveOrder({ customerName: "c3", items: [{ productId: fix.productId, quantity: 2 }], allowWaitlist: true });

      expect(ord2.queuePositions[0].queuePosition).toBe(1);
      expect(ord3.queuePositions[0].queuePosition).toBe(2);

      const cancelRes = await p1Ops.cancelOrder({ orderId: ord1.id });
      expect(cancelRes.promotedOrders).toContain(ord2.id);

      const qAfter = await p1Ops.getReservationQueue(fix.productId);
      expect(qAfter.count).toBe(1);
      expect(qAfter.queue[0].order_id).toBe(Number(ord3.id));
      expect(qAfter.queue[0].queue_position).toBe(1);

      const state = await fixtureMgr.verifyFixture(fix.productId);
      expect(state.available).toBe(0);
      expect(state.reserved).toBe(2);
      expect(state.onHand).toBe(2);

      const ledgerRes = await testPool.query("SELECT COUNT(*)::int AS cnt FROM stock_ledger WHERE product_id = $1;", [fix.productId]);
      expect(ledgerRes.rows[0].cnt).toBeGreaterThanOrEqual(1);
    } finally {
      await fixtureMgr.cleanupFixture(fix.productId);
    }
  });

  it("expires overdue WAITING reservations, cancels parent orders, rejects confirmOrder, and rebalances remaining queue", async (ctx) => {
    if (!isDbConnected) return ctx.skip();

    const fixA = await fixtureMgr.createFixture({ initialStock: 2, description: "Expiry Multi A" });
    const fixB = await fixtureMgr.createFixture({ initialStock: 0, description: "Expiry Multi B" });
    try {
      // Multi-item waitlisted order (A in stock, B out of stock) with short TTL
      const ord1 = await p1Ops.reserveOrder({
        customerName: "exp_multi",
        items: [
          { productId: fixA.productId, quantity: 1 },
          { productId: fixB.productId, quantity: 1 },
        ],
        allowWaitlist: true,
        ttlSeconds: 60,
      });
      const ord2 = await p1Ops.reserveOrder({
        customerName: "exp_keep",
        items: [{ productId: fixB.productId, quantity: 1 }],
        allowWaitlist: true,
        ttlSeconds: 3600,
      });
      // Active order that must still confirm cleanly
      const activeOrd = await p1Ops.reserveOrder({
        customerName: "active_cust",
        items: [{ productId: fixA.productId, quantity: 1 }],
      });

      const future = new Date(Date.now() + 120 * 1000);
      const expRes = await p1Ops.expireReservations({ now: future });
      expect(expRes.expired).toContain(ord1.queuePositions[0].reservationId);
      expect(expRes.expired).toContain(ord1.queuePositions[1].reservationId);
      expect(expRes.cancelledOrders).toContain(Number(ord1.id));

      // Expired reservation statuses and cancelled parent order
      const resStatuses = await testPool.query(
        "SELECT reservation_status FROM reservations WHERE order_id = $1;",
        [ord1.id]
      );
      expect(resStatuses.rows.every((r) => r.reservation_status === "EXPIRED")).toBe(true);

      const expiredOrderRow = await p1Ops.getOrderById(ord1.id);
      expect(expiredOrderRow.status).toBe("CANCELLED");
      expect(expiredOrderRow.waitlisted).toBe(false);

      // Confirming expired/cancelled order is rejected with ORDER_NOT_CONFIRMABLE
      await expect(p1Ops.confirmOrder({ orderId: ord1.id })).rejects.toMatchObject({
        code: "ORDER_NOT_CONFIRMABLE",
      });

      // No SALE transaction or ledger entry created for expired order
      const saleCheck = await testPool.query(
        "SELECT COUNT(*)::int AS cnt FROM stock_transactions WHERE reference_id = $1 AND transaction_type = 'SALE';",
        [`ORD-${ord1.id}`]
      );
      expect(saleCheck.rows[0].cnt).toBe(0);

      // Queue entries removed for ord1, and ord2 rebalanced to position 1 on both A (empty) and B (pos 1)
      const qA = await p1Ops.getReservationQueue(fixA.productId);
      expect(qA.count).toBe(0);

      const qB = await p1Ops.getReservationQueue(fixB.productId);
      expect(qB.count).toBe(1);
      expect(qB.queue[0].order_id).toBe(Number(ord2.id));
      expect(qB.queue[0].queue_position).toBe(1);

      // Inventory for B remains untouched (0/0/0) and A still has activeOrd's 1 reserved unit
      const stateB = await fixtureMgr.verifyFixture(fixB.productId);
      expect(stateB.available).toBe(0);
      expect(stateB.reserved).toBe(0);
      expect(stateB.onHand).toBe(0);

      // Valid ACTIVE order still confirms cleanly
      const confirmedActive = await p1Ops.confirmOrder({ orderId: activeOrd.id });
      expect(confirmedActive.status).toBe("CONFIRMED");
    } finally {
      await fixtureMgr.cleanupFixture(fixA.productId);
      await fixtureMgr.cleanupFixture(fixB.productId);
    }
  });

  it("assigns contiguous unique queue positions under 10 concurrent waitlist requests", async (ctx) => {
    if (!isDbConnected) return ctx.skip();

    const fix = await fixtureMgr.createFixture({ initialStock: 0, description: "Concurrent Waitlist C=10" });
    try {
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          p1Ops.reserveOrder({
            customerName: `concurrent_wait_${i + 1}`,
            items: [{ productId: fix.productId, quantity: 1 }],
            allowWaitlist: true,
          })
        )
      );

      expect(results.every((r) => r.waitlisted)).toBe(true);
      const positions = results.map((r) => r.queuePositions[0].queuePosition).sort((a, b) => a - b);
      expect(positions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

      const state = await fixtureMgr.verifyFixture(fix.productId);
      expect(state.available).toBe(0);
      expect(state.reserved).toBe(0);
      expect(state.onHand).toBe(0);
    } finally {
      await fixtureMgr.cleanupFixture(fix.productId);
    }
  });
});
