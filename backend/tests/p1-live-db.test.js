import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  TestDatabaseGuardError,
  assertSafeTestPool,
  createIsolatedTestPool,
  validateTestDatabaseConfig,
} from "../src/engines/os/test-db-guard.js";
import { createP1Operations } from "../src/engines/dbms/p1-operations.js";
import { IdempotencyConflictError } from "../src/engines/dbms/idempotency.js";
import { runMigrations } from "../scripts/migrate.js";

const hasLiveDb = Boolean(process.env.TEST_DATABASE_URL);

describe.skipIf(!hasLiveDb)("P1 Live PostgreSQL Integration (P3-Guarded)", () => {
  let pool;
  let ops;
  const tag = `P1LIVE-${Date.now()}`;

  beforeAll(async () => {
    validateTestDatabaseConfig(process.env);
    pool = await createIsolatedTestPool();
    ops = createP1Operations(pool);
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it("safety guard rejects production inventory_db and DATABASE_URL collisions", () => {
    expect(() =>
      validateTestDatabaseConfig({
        DATABASE_URL: "postgresql://user:pass@localhost:5432/other_db",
        TEST_DATABASE_URL: "postgresql://user:pass@localhost:5432/inventory_db",
      })
    ).toThrow(TestDatabaseGuardError);

    expect(() =>
      assertSafeTestPool({
        query: async () => ({ rows: [] }),
        options: { host: "localhost", port: 5432, database: "inventory_db" },
      })
    ).toThrow(TestDatabaseGuardError);

    expect(() =>
      validateTestDatabaseConfig({
        DATABASE_URL: "postgresql://user:pass@127.0.0.1:5432/some_db",
        TEST_DATABASE_URL: "postgresql://user:pass@127.0.0.1:5432/some_db",
      })
    ).toThrow(TestDatabaseGuardError);
  });

  it("applies migrations cleanly and is idempotent on rerun without duplicate triggers/indexes", async () => {
    const first = await runMigrations({ connectionString: process.env.TEST_DATABASE_URL });
    const second = await runMigrations({ connectionString: process.env.TEST_DATABASE_URL });

    expect(first.applied.length + first.baselined.length + first.skipped.length).toBeGreaterThanOrEqual(10);
    expect(second.applied).toEqual([]);

    const triggerRes = await pool.query(`
      SELECT tgname
      FROM pg_trigger
      WHERE tgrelid = 'public.stock_ledger'::regclass
        AND NOT tgisinternal
      ORDER BY tgname;
    `);
    const triggerNames = triggerRes.rows.map((r) => r.tgname);
    expect(triggerNames).toEqual(["no_ledger_delete", "no_ledger_truncate", "no_ledger_update"]);
  });

  it("verifies product CRUD, safe DELETE (409 PRODUCT_IN_USE), stock ops, invariant, idempotency, attribution, and ledger protection", async () => {
    await runMigrations({ connectionString: process.env.TEST_DATABASE_URL });

    // 1. Seed a DB user with inventoryManager role
    const username = `${tag.toLowerCase()}_mgr`;
    const userRes = await pool.query(
      `INSERT INTO public.users (username, password_hash, role)
       VALUES ($1, 'scrypt$0000$0000', 'inventoryManager')
       RETURNING user_id;`,
      [username]
    );
    const dbUserId = Number(userRes.rows[0].user_id);

    // 2. Create & delete an unreferenced zero-stock product
    const disposable = await ops.createProduct({
      sku: `${tag}-DEL`,
      name: "Disposable Delete Test",
      unit_price: "15.00",
    });
    const deleted = await ops.deleteProduct({
      id: disposable.id,
      performedBy: username,
      actorRole: "inventoryManager",
      strictAttribution: true,
    });
    expect(deleted.deleted).toBe(true);

    // 3. Create active product and update metadata
    const prod = await ops.createProduct({
      sku: `${tag}-MAIN`,
      name: "Live Test Product",
      unit_price: "25.50",
    });
    const updated = await ops.updateProduct({
      id: prod.id,
      name: "Live Test Product Updated",
      unit_price: "30.00",
    });
    expect(updated.name).toBe("Live Test Product Updated");
    expect(updated.unit_price).toBe("30.00");

    // 4. Receive stock with persistent idempotency + strict user attribution
    const receiveKey = `${tag}-RCV-1`;
    const rcv1 = await ops.receiveStock({
      productId: prod.id,
      quantity: 10,
      referenceId: `${tag}-PO`,
      performedBy: username,
      actorRole: "inventoryManager",
      strictAttribution: true,
      idempotencyKey: receiveKey,
    });
    expect(rcv1.on_hand).toBe(10);
    expect(rcv1.reserved).toBe(0);
    expect(rcv1.available).toBe(10);
    expect(rcv1.on_hand).toBe(rcv1.available + rcv1.reserved);

    // Replay same key + payload
    const rcvReplay = await ops.receiveStock({
      productId: prod.id,
      quantity: 10,
      referenceId: `${tag}-PO`,
      performedBy: username,
      actorRole: "inventoryManager",
      strictAttribution: true,
      idempotencyKey: receiveKey,
    });
    expect(rcvReplay.available).toBe(10);

    // Conflict on same key + different payload
    await expect(
      ops.receiveStock({
        productId: prod.id,
        quantity: 99,
        referenceId: `${tag}-PO`,
        performedBy: username,
        actorRole: "inventoryManager",
        strictAttribution: true,
        idempotencyKey: receiveKey,
      })
    ).rejects.toThrow(IdempotencyConflictError);

    // Verify non-null user_id attribution
    const txRes = await pool.query(
      "SELECT user_id, transaction_type, quantity FROM public.stock_transactions WHERE product_id = $1;",
      [prod.id]
    );
    expect(txRes.rows.length).toBe(1);
    expect(Number(txRes.rows[0].user_id)).toBe(dbUserId);

    // Missing DB user fails closed when strictAttribution is true
    await expect(
      ops.receiveStock({
        productId: prod.id,
        quantity: 1,
        performedBy: `${tag}-ghost`,
        actorRole: "inventoryManager",
        strictAttribution: true,
      })
    ).rejects.toMatchObject({ code: "USER_ATTRIBUTION_MISSING", statusCode: 403 });

    // 5. Deleting stocked/referenced product must return 409 PRODUCT_IN_USE
    await expect(
      ops.deleteProduct({
        id: prod.id,
        performedBy: username,
        actorRole: "inventoryManager",
        strictAttribution: true,
      })
    ).rejects.toMatchObject({ code: "PRODUCT_IN_USE", statusCode: 409 });

    // 6. Reserve -> Confirm -> Return lifecycle and invariant check
    const order = await ops.reserveOrder({
      customerName: `${tag}-cust`,
      items: [{ productId: prod.id, quantity: 4 }],
      performedBy: username,
      actorRole: "inventoryManager",
      strictAttribution: true,
      idempotencyKey: `${tag}-RES-1`,
    });
    expect(order.status).toBe("PENDING");

    let invRow = (
      await pool.query("SELECT available_qty, reserved_qty FROM public.inventory WHERE product_id = $1;", [prod.id])
    ).rows[0];
    expect(invRow.available_qty).toBe(6);
    expect(invRow.reserved_qty).toBe(4);

    const confirmed = await ops.confirmOrder({
      orderId: order.id,
      performedBy: username,
      actorRole: "inventoryManager",
      strictAttribution: true,
      idempotencyKey: `${tag}-CONF-1`,
    });
    expect(confirmed.status).toBe("CONFIRMED");

    invRow = (
      await pool.query("SELECT available_qty, reserved_qty FROM public.inventory WHERE product_id = $1;", [prod.id])
    ).rows[0];
    expect(invRow.available_qty).toBe(6);
    expect(invRow.reserved_qty).toBe(0);

    const ret = await ops.processReturn({
      orderId: order.id,
      productId: prod.id,
      quantity: 2,
      reason: "Defective packaging",
      performedBy: username,
      actorRole: "inventoryManager",
      strictAttribution: true,
      idempotencyKey: `${tag}-RET-1`,
    });
    expect(ret.on_hand).toBe(8);
    expect(ret.reserved).toBe(0);
    expect(ret.available).toBe(8);
    expect(ret.on_hand).toBe(ret.available + ret.reserved);

    const damaged = await ops.processReturn({
      orderId: order.id, productId: prod.id, quantity: 1, disposition: "DAMAGED",
      performedBy: username, actorRole: "inventoryManager", strictAttribution: true,
      idempotencyKey: `${tag}-RET-DAMAGED`,
    });
    expect(damaged.damaged).toBe(1);
    const quarantined = await ops.processReturn({
      orderId: order.id, productId: prod.id, quantity: 1, disposition: "QUARANTINE",
      performedBy: username, actorRole: "inventoryManager", strictAttribution: true,
      idempotencyKey: `${tag}-RET-QUARANTINE`,
    });
    expect(quarantined.quarantine).toBe(1);
    await expect(ops.processReturn({
      orderId: order.id, productId: prod.id, quantity: 1, disposition: "RESTOCK",
      performedBy: username, actorRole: "inventoryManager", strictAttribution: true,
      idempotencyKey: `${tag}-RET-DAMAGED`,
    })).rejects.toBeInstanceOf(IdempotencyConflictError);
    await expect(ops.processReturn({
      orderId: order.id, productId: prod.id, quantity: 1, disposition: "BROKEN",
    })).rejects.toMatchObject({ code: "INVALID_DISPOSITION" });
    await expect(ops.processReturn({
      orderId: order.id, productId: prod.id, quantity: 1,
    })).rejects.toThrow(/exceeds remaining returnable quantity/);

    const returnRows = await pool.query(
      "SELECT disposition, quantity FROM public.stock_returns sr JOIN public.order_items oi USING (order_item_id) WHERE oi.order_id = $1 ORDER BY stock_return_id;",
      [order.id]
    );
    expect(returnRows.rows.map((row) => row.disposition)).toEqual(["RESTOCK", "DAMAGED", "QUARANTINE"]);

    // 7. Ledger protection: UPDATE, DELETE, TRUNCATE must all fail
    await expect(pool.query("UPDATE public.stock_ledger SET quantity_change = 999 WHERE product_id = $1;", [prod.id])).rejects.toThrow();
    await expect(pool.query("DELETE FROM public.stock_ledger WHERE product_id = $1;", [prod.id])).rejects.toThrow();
    await expect(pool.query("TRUNCATE TABLE public.stock_ledger;")).rejects.toThrow();
  });
});
