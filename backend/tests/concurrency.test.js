/**
 * P3 Automated Concurrency & Invariant Test Suite
 *
 * Verifies:
 * 1. Milestone 1: Unsafe baseline race condition reproducibility and TOCTOU overselling.
 * 2. Milestone 1: Fixture manager safety guards, SKU validation, and cleanup isolation.
 * 3. Milestone 2: Protected P1 concurrency harness, zero overselling, and inventory invariant checks.
 * 4. Milestone 3: Metrics collector percentiles (p50, p95), throughput, and error classification.
 * 5. Milestone 4: Multi-item deterministic locking (deadlock freedom), atomic rollback, and recovery.
 *
 * SAFETY GUARD: Real-database tests strictly require a validated TEST_DATABASE_URL.
 * If TEST_DATABASE_URL is absent or identical to production, real-database tests are safely blocked.
 */

import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { runUnsafeSimulation, Barrier, UnsafeStorage, executeUnprotectedReservation } from "../src/engines/os/unsafe-baseline.js";
import { FixtureManager, FIXTURE_SKU_PREFIX } from "../src/engines/os/fixture-manager.js";
import { ConcurrencyHarness } from "../src/engines/os/concurrency-harness.js";
import { MetricsCollector } from "../src/engines/os/metrics-collector.js";
import { RecoveryTester } from "../src/engines/os/recovery-tester.js";
import { createP1Operations } from "../src/engines/dbms/p1-operations.js";
import { validateTestDatabaseConfig, createIsolatedTestPool, TestDatabaseGuardError } from "../src/engines/os/test-db-guard.js";
import { getOrderedProductIds, aggregateItemsByProductId } from "../src/engines/os/runtime/product-concurrency.js";
import { validateLockTimeoutMs, isLockTimeout } from "../src/engines/os/runtime/lock-timeout.js";
import { isRetryable, isBrokenConnection } from "../src/engines/os/runtime/deadlock-recovery.js";
import { releaseDatabaseClient } from "../src/engines/os/runtime/lock-release.js";
import { executeWithConcurrencyRetry } from "../src/engines/os/runtime/retry-coordinator.js";

describe("P3 OS Engine — Concurrency, Invariants & Recovery", { timeout: 30000 }, () => {
  let isDbConnected = false;
  let testPool = null;
  let p1Ops = null;
  let fixtureMgr = null;
  let harness = null;
  let recoveryTester = null;
  let guardBlockReason = null;

  beforeAll(async () => {
    try {
      validateTestDatabaseConfig(process.env);
      testPool = createIsolatedTestPool(process.env);
      p1Ops = createP1Operations(testPool);
      const health = await p1Ops.checkHealth();
      if (health.ok) {
        isDbConnected = true;
        fixtureMgr = new FixtureManager(testPool);
        harness = new ConcurrencyHarness({ p1Operations: p1Ops, fixtureManager: fixtureMgr, databasePool: testPool });
        recoveryTester = new RecoveryTester({ p1Operations: p1Ops, fixtureManager: fixtureMgr, databasePool: testPool });
      }
    } catch (err) {
      isDbConnected = false;
      guardBlockReason = err.message;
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

  // -------------------------------------------------------------
  // Milestone 1 Tests: Unsafe Baseline & Fixture Manager Safety
  // -------------------------------------------------------------
  describe("Milestone 1: Unsafe Baseline & Fixture Safety", () => {
    it("Barrier coordinates N workers to release simultaneously", async () => {
      const barrier = new Barrier(4);
      let releasedCount = 0;

      const workers = Array.from({ length: 4 }, async () => {
        await barrier.wait();
        releasedCount++;
      });

      await Promise.all(workers);
      expect(releasedCount).toBe(4);
    });

    it("Unsafe baseline reproduces race conditions and overselling without locks", async () => {
      const result = await runUnsafeSimulation({
        initialStock: 3,
        concurrency: 10,
        requestQty: 1,
        artificialDelayMs: 2,
      });

      expect(result.initialStock).toBe(3);
      expect(result.concurrency).toBe(10);
      expect(result.successfulReservations).toBe(10);
      expect(result.oversellCount).toBe(7);
      expect(result.raceConditionDetected).toBe(true);
      expect(result.explanation).toContain("Time-of-Check to Time-of-Use");
    });

    it("FixtureManager strictly validates test SKU prefixes and blocks production SKUs", () => {
      expect(FixtureManager.isTestFixtureSku(`${FIXTURE_SKU_PREFIX}123`)).toBe(true);
      expect(FixtureManager.isTestFixtureSku("TEST-FIXTURE-1")).toBe(true);
      expect(FixtureManager.isTestFixtureSku("85123A")).toBe(false);
      expect(FixtureManager.isTestFixtureSku("PROD-1002")).toBe(false);
      expect(FixtureManager.isTestFixtureSku("")).toBe(false);
    });

    it("FixtureManager refuses to clean up non-test production records", async (ctx) => {
      if (!isDbConnected) {
        ctx.skip();
        return;
      }

      const fakeProductionFixture = { productId: 1, sku: "85123A" };
      await expect(fixtureMgr.cleanupFixture(fakeProductionFixture)).rejects.toThrow(
        /SAFETY VIOLATION/
      );
    });
  });

  // -------------------------------------------------------------
  // Milestone 2 Tests: Protected Concurrency Harness & Invariants
  // -------------------------------------------------------------
  describe("Milestone 2: Protected P1 Concurrency & Invariant Verification", () => {
    it("Protected execution prevents overselling under heavy concurrency (C=10 on Stock=3)", async (ctx) => {
      if (!isDbConnected) {
        ctx.skip();
        return;
      }

      const fixture = await fixtureMgr.createFixture({
        initialStock: 3,
        description: "Vitest Concurrency Test C=10",
      });

      try {
        const result = await harness.runConcurrentReservations({
          productId: fixture.productId,
          concurrency: 10,
          quantityPerRequest: 1,
          useBarrier: true,
        });

        expect(result.oversellCount).toBe(0);
        expect(result.successfulReservations).toBe(3);
        expect(result.rejectedRequests).toBe(7);
        expect(result.finalAvailable).toBe(0);
        expect(result.finalReserved).toBe(3);
        expect(result.finalOnHand).toBe(3);
        expect(result.invariantsSatisfied).toBe(true);
        expect(result.invariants.noOverselling).toBe(true);
        expect(result.invariants.stockNonNegative).toBe(true);
        expect(result.invariants.onHandEqualsAvailablePlusReserved).toBe(true);
      } finally {
        await fixtureMgr.cleanupFixture(fixture.productId);
      }
    });

    it("Last-unit contention: exactly 1 worker wins when only 1 unit is available", async (ctx) => {
      if (!isDbConnected) {
        ctx.skip();
        return;
      }

      const fixture = await fixtureMgr.createFixture({
        initialStock: 1,
        description: "Vitest Last-Unit Contention C=5",
      });

      try {
        const result = await harness.runConcurrentReservations({
          productId: fixture.productId,
          concurrency: 5,
          quantityPerRequest: 1,
          useBarrier: true,
        });

        expect(result.oversellCount).toBe(0);
        expect(result.successfulReservations).toBe(1);
        expect(result.rejectedRequests).toBe(4);
        expect(result.finalAvailable).toBe(0);
        expect(result.finalReserved).toBe(1);
        expect(result.invariantsSatisfied).toBe(true);
      } finally {
        await fixtureMgr.cleanupFixture(fixture.productId);
      }
    });
  });

  // -------------------------------------------------------------
  // Milestone 3 Tests: Performance & Metrics Collector
  // -------------------------------------------------------------
  describe("Milestone 3: Metrics Collector & Statistics", () => {
    it("Computes empirical p50, p95, p99 latencies and throughput accurately", () => {
      const collector = new MetricsCollector();
      collector.start();

      for (let i = 1; i <= 10; i++) {
        collector.recordSample({ latencyMs: i * 10, success: i <= 8, isExpectedRejection: i > 8 });
      }

      const metrics = collector.computeMetrics(1000);

      expect(metrics.totalRequests).toBe(10);
      expect(metrics.successCount).toBe(8);
      expect(metrics.rejectionCount).toBe(2);
      expect(metrics.unexpectedFailureCount).toBe(0);
      expect(metrics.minLatencyMs).toBe(10);
      expect(metrics.maxLatencyMs).toBe(100);
      expect(metrics.avgLatencyMs).toBe(55);
      expect(metrics.p50Ms).toBe(60);
      expect(metrics.p95Ms).toBe(100);
      expect(metrics.throughputRps).toBe(10);
    });
  });

  // -------------------------------------------------------------
  // Milestone 4 Tests: Deadlock Prevention, Rollback & Recovery
  // -------------------------------------------------------------
  describe("Milestone 4: Deadlock Prevention, Rollback & Recovery", () => {
    it("Multi-item inverted order reservations execute without deadlocks", async (ctx) => {
      if (!isDbConnected) {
        ctx.skip();
        return;
      }

      const dlResult = await recoveryTester.testDeadlockPrevention({ concurrency: 4 });
      expect(dlResult.deadlocksDetected).toBe(0);
      expect(dlResult.deadlockFree).toBe(true);
      expect(dlResult.successfulOrders).toBe(4);
      expect(dlResult.itemA_Invariants).toBe(true);
      expect(dlResult.itemB_Invariants).toBe(true);
    });

    it("Atomic rollback preserves stock when any item in a multi-item batch fails", async (ctx) => {
      if (!isDbConnected) {
        ctx.skip();
        return;
      }

      const rbResult = await recoveryTester.testAtomicRollback();
      expect(rbResult.rolledBackCleanly).toBe(true);
      expect(rbResult.itemA_availableAfter).toBe(5);
      expect(rbResult.itemA_reservedAfter).toBe(0);
      expect(rbResult.reservationsCreated).toBe(false);
      expect(rbResult.errorEncountered).toContain("Insufficient available stock");
    });

    it("Transaction failure recovery maintains connection pool sanity", async (ctx) => {
      if (!isDbConnected) {
        ctx.skip();
        return;
      }

      const recResult = await recoveryTester.testFailureRecovery();
      expect(recResult.abortedTransactionRolledBack).toBe(true);
      expect(recResult.subsequentTransactionSucceeded).toBe(true);
      expect(recResult.poolHealthy).toBe(true);
    });
  });

  // -------------------------------------------------------------
  // Milestone 5 Tests: P3 Runtime Concurrency Helpers
  // -------------------------------------------------------------
  describe("Milestone 5: P3 Runtime Concurrency Helpers", () => {
    it("Aggregates duplicate product IDs and orders lock targets deterministically", () => {
      const aggregated = aggregateItemsByProductId([
        { product_id: 20, stock_code: "SKU-20", description: "B", unit_price: "5.00", requestedQty: 2 },
        { product_id: 10, stock_code: "SKU-10", description: "A", unit_price: "3.00", requestedQty: 1 },
        { product_id: 20, stock_code: "SKU-20", description: "B", unit_price: "5.00", requestedQty: 3 },
      ]);

      expect(aggregated.map((item) => [item.product_id, item.requestedQty])).toEqual([
        [10, 1],
        [20, 5],
      ]);
      expect(getOrderedProductIds(aggregated)).toEqual([10, 20]);
    });

    it("Validates lock timeout bounds and classifies retryable vs broken-connection errors", () => {
      expect(() => validateLockTimeoutMs(50)).not.toThrow();
      expect(() => validateLockTimeoutMs(60000)).not.toThrow();
      expect(() => validateLockTimeoutMs(10)).toThrow(TypeError);
      expect(() => validateLockTimeoutMs(70000)).toThrow(TypeError);

      expect(isLockTimeout({ code: "55P03" })).toBe(true);
      expect(isRetryable({ code: "40P01" })).toBe(true);
      expect(isRetryable({ code: "55P03" })).toBe(true);
      expect(isRetryable({ code: "ECONNRESET" })).toBe(true);
      expect(isRetryable({ code: "23505" })).toBe(false);

      expect(isBrokenConnection({ code: "ECONNRESET" })).toBe(true);
      expect(isBrokenConnection({ code: "08006" })).toBe(true);
      expect(isBrokenConnection({ code: "40P01" })).toBe(false);
    });

    it("Destroys broken or unrolled-back clients instead of returning them to the pool", () => {
      const released = [];
      const mockClient = {
        release(err) {
          released.push(err ?? null);
        },
      };

      releaseDatabaseClient(mockClient, null, null);
      releaseDatabaseClient(mockClient, { code: "40P01" }, null);
      releaseDatabaseClient(mockClient, { code: "ECONNRESET" }, null);
      releaseDatabaseClient(mockClient, { code: "40P01" }, new Error("rollback failed"));

      expect(released[0]).toBeNull();
      expect(released[1]).toBeNull();
      expect(released[2]).toEqual({ code: "ECONNRESET" });
      expect(released[3]).toBeInstanceOf(Error);
    });

    it("Retries complete transactions on 40P01/55P03 with fresh clients and does not retry business errors", async () => {
      let attempt = 0;
      const clientsUsed = [];

      const mockPool = {
        async connect() {
          attempt += 1;
          const id = attempt;
          const releaseCalls = [];
          clientsUsed.push({ id, releaseCalls });
          return {
            async query(sql) {
              if (sql.startsWith("BEGIN") || sql.startsWith("SELECT set_config") || sql === "ROLLBACK" || sql === "COMMIT;") {
                return { rows: [] };
              }
              return { rows: [] };
            },
            release(err) {
              releaseCalls.push(err ?? null);
            },
          };
        },
      };

      const result = await executeWithConcurrencyRetry(
        mockPool,
        async () => {
          if (attempt < 3) {
            const err = new Error("deadlock detected");
            err.code = attempt === 1 ? "40P01" : "55P03";
            throw err;
          }
          return { ok: true, attempts: attempt };
        },
        { maxAttempts: 4, lockTimeoutMs: 100 }
      );

      expect(result).toEqual({ ok: true, attempts: 3 });
      expect(clientsUsed).toHaveLength(3);

      // Non-retryable error must fail on first attempt without retry
      let nonRetryCalls = 0;
      await expect(
        executeWithConcurrencyRetry(
          mockPool,
          async () => {
            nonRetryCalls += 1;
            const err = new Error("Insufficient available stock");
            err.code = "INSUFFICIENT_STOCK";
            throw err;
          },
          { maxAttempts: 4, lockTimeoutMs: 100 }
        )
      ).rejects.toThrow("Insufficient available stock");
      expect(nonRetryCalls).toBe(1);
    });

    it("Does not retry COMMIT failures with uncertain connection errors (ECONNRESET, 08006) and destroys the client", async () => {
      for (const failureCode of ["ECONNRESET", "08006"]) {
        let attempts = 0;
        const releaseCalls = [];

        const mockPool = {
          async connect() {
            attempts += 1;
            return {
              async query(sql) {
                if (sql === "COMMIT;") {
                  const err = new Error(`Connection error during COMMIT (${failureCode})`);
                  err.code = failureCode;
                  throw err;
                }
                return { rows: [] };
              },
              release(err) {
                releaseCalls.push(err ?? null);
              },
            };
          },
        };

        await expect(
          executeWithConcurrencyRetry(mockPool, async () => ({ ok: true }), {
            maxAttempts: 4,
            lockTimeoutMs: 100,
          })
        ).rejects.toMatchObject({ code: failureCode });

        expect(attempts).toBe(1);
        expect(releaseCalls).toHaveLength(1);
        expect(releaseCalls[0]).toMatchObject({ code: failureCode });
      }
    });

    it("Retries confirmed serialization abort (40001) on COMMIT in a fresh transaction", async () => {
      let attempts = 0;
      const releaseCalls = [];

      const mockPool = {
        async connect() {
          attempts += 1;
          const attemptId = attempts;
          return {
            async query(sql) {
              if (sql === "COMMIT;" && attemptId === 1) {
                const err = new Error("could not serialize access due to concurrent update");
                err.code = "40001";
                throw err;
              }
              return { rows: [] };
            },
            release(err) {
              releaseCalls.push(err ?? null);
            },
          };
        },
      };

      const result = await executeWithConcurrencyRetry(
        mockPool,
        async () => ({ ok: true, attempt: attempts }),
        { maxAttempts: 4, lockTimeoutMs: 100 }
      );

      expect(result).toEqual({ ok: true, attempt: 2 });
      expect(attempts).toBe(2);
      expect(releaseCalls).toEqual([null, null]);
    });

    it("Aggregates duplicate product lines in reserveOrder to prevent overselling", async (ctx) => {
      if (!isDbConnected) {
        ctx.skip();
        return;
      }

      const fixture = await fixtureMgr.createFixture({
        initialStock: 3,
        description: "Duplicate Line Aggregation Test",
      });

      try {
        await expect(
          p1Ops.reserveOrder({
            customerName: "dup_line_reject",
            items: [
              { productId: fixture.productId, quantity: 2 },
              { productId: fixture.productId, quantity: 2 },
            ],
          })
        ).rejects.toThrow(/Insufficient available stock/);

        const stateAfterReject = await fixtureMgr.verifyFixture(fixture.productId);
        expect(stateAfterReject.available).toBe(3);
        expect(stateAfterReject.reserved).toBe(0);

        const okOrder = await p1Ops.reserveOrder({
          customerName: "dup_line_ok",
          items: [
            { productId: fixture.productId, quantity: 1 },
            { productId: fixture.productId, quantity: 2 },
          ],
        });
        expect(okOrder.id).toBeTruthy();

        const stateAfterAccept = await fixtureMgr.verifyFixture(fixture.productId);
        expect(stateAfterAccept.available).toBe(0);
        expect(stateAfterAccept.reserved).toBe(3);
      } finally {
        await fixtureMgr.cleanupFixture(fixture.productId);
      }
    });

    it("Enforces lock_timeout (55P03) when another transaction holds a row lock", async (ctx) => {
      if (!isDbConnected) {
        ctx.skip();
        return;
      }

      const fixture = await fixtureMgr.createFixture({
        initialStock: 5,
        description: "Lock Timeout Test",
      });

      const holder = await testPool.connect();
      try {
        await holder.query("BEGIN;");
        await holder.query("SELECT * FROM inventory WHERE product_id = $1 FOR UPDATE;", [fixture.productId]);

        await expect(
          p1Ops.reserveOrder(
            {
              customerName: "lock_timeout_customer",
              items: [{ productId: fixture.productId, quantity: 1 }],
            },
            { maxAttempts: 1, lockTimeoutMs: 50 }
          )
        ).rejects.toMatchObject({ code: "55P03" });

        await holder.query("ROLLBACK;");
      } finally {
        holder.release();
        await fixtureMgr.cleanupFixture(fixture.productId);
      }
    });
  });
});
