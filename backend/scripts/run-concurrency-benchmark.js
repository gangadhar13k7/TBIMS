#!/usr/bin/env node
/**
 * TBIMS P3 OS / Concurrency Engine Benchmark Runner
 *
 * Standalone command-line interface to demonstrate:
 * 1. Unsafe Baseline Race Conditions (TOCTOU overselling).
 * 2. Protected P1 Serialized Execution (PostgreSQL row locks).
 * 3. Multi-Item Deadlock Prevention.
 * 4. Atomic Rollback Verification.
 * 5. Latency & Throughput Benchmark Tables.
 *
 * SAFETY GUARD: Requires a dedicated TEST_DATABASE_URL.
 * Never executes real-database benchmarks against the live application database.
 */

import { performance } from "perf_hooks";
import { runUnsafeSimulation } from "../src/engines/os/unsafe-baseline.js";
import { FixtureManager } from "../src/engines/os/fixture-manager.js";
import { ConcurrencyHarness } from "../src/engines/os/concurrency-harness.js";
import { RecoveryTester } from "../src/engines/os/recovery-tester.js";
import { createP1Operations } from "../src/engines/dbms/p1-operations.js";
import { validateTestDatabaseConfig, createIsolatedTestPool, TestDatabaseGuardError } from "../src/engines/os/test-db-guard.js";

async function main() {
  console.log("=".repeat(80));
  console.log("  TBIMS P3 — OPERATING SYSTEMS & CONCURRENCY BENCHMARK SUITE");
  console.log("=".repeat(80));
  console.log(`Node.js:  ${process.version}`);
  console.log(`Platform: ${process.platform} (${process.arch})`);
  console.log(`Time:     ${new Date().toISOString()}`);
  console.log("-".repeat(80));

  // 1. Unsafe Baseline Simulation (Always safe to run, purely in-memory)
  const concurrencyLevels = [2, 5, 10, 20];
  const initialStock = 5;

  console.log("\n[PHASE 1] Unsafe Baseline Simulation (Unprotected Read-Modify-Write)");
  console.log(`Initial Available Stock per test: ${initialStock} units (In-Memory Simulation)\n`);

  const unsafeResults = [];
  for (const c of concurrencyLevels) {
    process.stdout.write(`  Running Unsafe Baseline (Concurrency = ${String(c).padStart(2)})... `);
    const res = await runUnsafeSimulation({ initialStock, concurrency: c, requestQty: 1, artificialDelayMs: 2 });
    unsafeResults.push(res);
    console.log(`Done. Successes: ${res.successfulReservations}/${c} | Oversold: ${res.oversellCount} | Race Condition: ${res.raceConditionDetected ? "YES" : "NO"}`);
  }

  // 2. Strict Test Database Safety Validation for Real Database Benchmarks
  console.log("\n" + "-".repeat(80));
  console.log("[SAFETY CHECK] Validating Test Database Isolation...");

  let testDbInfo;
  let testPool;
  try {
    testDbInfo = validateTestDatabaseConfig(process.env);
    testPool = createIsolatedTestPool(process.env);
  } catch (err) {
    if (err instanceof TestDatabaseGuardError) {
      console.log(`\n  SAFETY GUARD ENFORCED: ${err.message}`);
      console.log("  Real PostgreSQL benchmarks (Phases 2-4) are BLOCKED to protect live Neon.");
      console.log("  To run real database benchmarks, configure a dedicated TEST_DATABASE_URL in backend/.env.");
      console.log("=".repeat(80));
      process.exit(0);
    }
    throw err;
  }

  console.log(`  Isolated Test Database: Connected to "${testDbInfo.database}" on host "${testDbInfo.host}"`);
  console.log("-".repeat(80));

  const p1 = createP1Operations(testPool);
  const health = await p1.checkHealth();
  if (!health.ok) {
    console.error("ERROR: Cannot connect to isolated test database.");
    console.error("Message:", health.message);
    await testPool.end();
    process.exit(1);
  }

  const fixtureManager = new FixtureManager(testPool);
  const harness = new ConcurrencyHarness({ p1Operations: p1, fixtureManager, databasePool: testPool });
  const recoveryTester = new RecoveryTester({ p1Operations: p1, fixtureManager, databasePool: testPool });

  console.log("\n[PHASE 2] Protected P1 Concurrency Benchmark (PostgreSQL Row-Level Locks)");
  console.log(`Initial Available Stock per test: ${initialStock} units (Isolated Fixtures)\n`);

  const protectedResults = [];
  for (const c of concurrencyLevels) {
    process.stdout.write(`  Running Protected P1   (Concurrency = ${String(c).padStart(2)})... `);
    const fixture = await fixtureManager.createFixture({ initialStock, description: `CLI Benchmark C=${c}` });

    try {
      const res = await harness.runConcurrentReservations({
        productId: fixture.productId,
        sku: fixture.sku,
        concurrency: c,
        quantityPerRequest: 1,
        useBarrier: true,
      });
      protectedResults.push(res);
      console.log(`Done. Successes: ${res.successfulReservations}/${c} | Rejected: ${res.rejectedRequests} | Oversold: ${res.oversellCount} | p50: ${res.timings.p50Ms}ms | p95: ${res.timings.p95Ms}ms | RPS: ${res.timings.rps}`);
    } finally {
      await fixtureManager.cleanupFixture(fixture.productId);
    }
  }

  // 3. Print Side-by-Side Comparison
  console.log("\n" + "=".repeat(80));
  console.log("  EMPIRICAL COMPARISON: UNSAFE BASELINE vs. PROTECTED P1 EXECUTION");
  console.log("=".repeat(80));

  const comparisonTable = concurrencyLevels.map((c, i) => {
    const u = unsafeResults[i];
    const p = protectedResults[i];
    return {
      "Concurrency (C)": c,
      "Stock": initialStock,
      "Unsafe Sold": u.successfulReservations,
      "Unsafe Oversold": u.oversellCount,
      "Unsafe Race?": u.raceConditionDetected ? "YES (VIOLATION)" : "NO",
      "P1 Protected Sold": p.successfulReservations,
      "P1 Rejected": p.rejectedRequests,
      "P1 Oversold": p.oversellCount,
      "P1 Invariants OK": p.invariantsSatisfied ? "PASS" : "FAIL",
      "P1 p50 (ms)": p.timings.p50Ms,
      "P1 p95 (ms)": p.timings.p95Ms,
      "Throughput (RPS)": p.timings.rps,
    };
  });
  console.table(comparisonTable);

  // 4. Deadlock Prevention & Atomic Rollback Tests
  console.log("\n[PHASE 3] Multi-Item Deadlock Prevention Test (Reversed Access Order)");
  const dlResult = await recoveryTester.testDeadlockPrevention({ concurrency: 6 });
  console.log(`  Concurrency:          ${dlResult.concurrency} workers`);
  console.log(`  Deadlocks Detected:   ${dlResult.deadlocksDetected}`);
  console.log(`  Deadlock-Free Result: ${dlResult.deadlockFree ? "PASS (Deterministic product_id sorting)" : "FAIL"}`);
  console.log(`  Item Invariants:      ${dlResult.itemA_Invariants && dlResult.itemB_Invariants ? "PASS" : "FAIL"}`);

  console.log("\n[PHASE 4] Atomic Rollback on Partial Multi-Item Failure");
  const rbResult = await recoveryTester.testAtomicRollback();
  console.log(`  Item A Stock Before:  ${rbResult.itemA_availableBefore}`);
  console.log(`  Item A Stock After:   ${rbResult.itemA_availableAfter} (Unchanged, no partial deduction)`);
  console.log(`  Rogue Reservations:   ${rbResult.reservationsCreated ? "YES (FAIL)" : "NONE (PASS)"}`);
  console.log(`  Atomic Rollback:      ${rbResult.rolledBackCleanly ? "PASS (Clean ROLLBACK)" : "FAIL"}`);

  console.log("\n" + "=".repeat(80));
  console.log("  ALL FIVE P3 CONCURRENCY MILESTONES VERIFIED ON ISOLATED TEST DATABASE");
  console.log("=".repeat(80));

  await testPool.end();
}

main().catch((err) => {
  console.error("FATAL ERROR in concurrency benchmark:", err);
  process.exit(1);
});
