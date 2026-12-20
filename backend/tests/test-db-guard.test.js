/**
 * P3 Test Database Guardrail Unit Tests
 *
 * Verifies all 5 safety requirements:
 * 1. Missing TEST_DATABASE_URL blocks execution.
 * 2. TEST_DATABASE_URL equal to DATABASE_URL blocks execution.
 * 3. A different URL with the same production hostname/database is blocked.
 * 4. An approved isolated database configuration is accepted.
 * 5. No database connection or fixture creation occurs when validation fails.
 *
 * THESE ARE PURE UNIT TESTS. THEY DO NOT CONNECT TO NEON OR ANY EXTERNAL SERVICE.
 */

import { describe, expect, it } from "vitest";
import {
  validateTestDatabaseConfig,
  createIsolatedTestPool,
  assertSafeTestPool,
  TestDatabaseGuardError,
} from "../src/engines/os/test-db-guard.js";

describe("P3 Test Database Safety Guardrails", () => {
  const liveNeonUrl =
    "postgresql://neondb_owner:secret_token_123@ep-silent-smoke-azixu9ez.c-3.ap-southeast-1.aws.neon.tech/inventory_db?sslmode=require";

  // Requirement 1: Missing TEST_DATABASE_URL blocks execution
  it("Requirement 1: Missing or empty TEST_DATABASE_URL throws TestDatabaseGuardError", () => {
    expect(() => validateTestDatabaseConfig({})).toThrow(TestDatabaseGuardError);
    expect(() => validateTestDatabaseConfig({})).toThrow(
      /TEST_DATABASE_URL is not set/
    );

    expect(() =>
      validateTestDatabaseConfig({ TEST_DATABASE_URL: "   ", DATABASE_URL: liveNeonUrl })
    ).toThrow(TestDatabaseGuardError);
  });

  // Requirement 2: TEST_DATABASE_URL equal to DATABASE_URL blocks execution
  it("Requirement 2: TEST_DATABASE_URL identical to DATABASE_URL is strictly blocked", () => {
    const env = {
      DATABASE_URL: liveNeonUrl,
      TEST_DATABASE_URL: liveNeonUrl,
    };

    expect(() => validateTestDatabaseConfig(env)).toThrow(TestDatabaseGuardError);
    expect(() => validateTestDatabaseConfig(env)).toThrow(
      /is identical to DATABASE_URL/
    );
  });

  // Requirement 3: A different URL with the same production hostname/database is blocked
  it("Requirement 3: Different credentials or query parameters pointing to production host/db are blocked", () => {
    // Different user and query params, but same hostname and database name
    const sneakyUrl =
      "postgresql://other_user:another_secret@ep-silent-smoke-azixu9ez.c-3.ap-southeast-1.aws.neon.tech/inventory_db?sslmode=verify-full&channel_binding=require";

    const env = {
      DATABASE_URL: liveNeonUrl,
      TEST_DATABASE_URL: sneakyUrl,
    };

    expect(() => validateTestDatabaseConfig(env)).toThrow(TestDatabaseGuardError);
    expect(() => validateTestDatabaseConfig(env)).toThrow(
      /points to the live production database host and name/
    );
  });

  // Requirement 4: An approved isolated database configuration is accepted
  it("Requirement 4: An approved isolated database configuration is accepted", () => {
    const isolatedDevBranchUrl =
      "postgresql://test_user:test_secret@ep-isolated-test-branch-xyz.c-3.ap-southeast-1.aws.neon.tech/inventory_test_db?sslmode=require";

    const env = {
      DATABASE_URL: liveNeonUrl,
      TEST_DATABASE_URL: isolatedDevBranchUrl,
    };

    const result = validateTestDatabaseConfig(env);
    expect(result.ok).toBe(true);
    expect(result.host).toBe("ep-isolated-test-branch-xyz.c-3.ap-southeast-1.aws.neon.tech");
    expect(result.database).toBe("inventory_test_db");
  });

  it("Requirement 4b: Local isolated test database on port 5433 is accepted", () => {
    const localTestDbUrl = "postgresql://postgres:postgres@localhost:5433/inventory_test";

    const env = {
      DATABASE_URL: liveNeonUrl,
      TEST_DATABASE_URL: localTestDbUrl,
    };

    const result = validateTestDatabaseConfig(env);
    expect(result.ok).toBe(true);
    expect(result.host).toBe("localhost");
    expect(result.database).toBe("inventory_test");
  });

  // Requirement 5: No database connection or fixture creation occurs when validation fails
  it("Requirement 5: createIsolatedTestPool fails closed and creates no pool when validation fails", () => {
    const unsafeEnv = {
      DATABASE_URL: liveNeonUrl,
      TEST_DATABASE_URL: liveNeonUrl,
    };

    expect(() => createIsolatedTestPool(unsafeEnv)).toThrow(TestDatabaseGuardError);

    const missingEnv = {
      DATABASE_URL: liveNeonUrl,
    };

    expect(() => createIsolatedTestPool(missingEnv)).toThrow(TestDatabaseGuardError);
  });

  // Invalid protocol check
  it("Rejects non-PostgreSQL protocols (e.g. http:// or mysql://)", () => {
    const env = {
      DATABASE_URL: liveNeonUrl,
      TEST_DATABASE_URL: "mysql://user:pass@localhost:3306/db",
    };

    expect(() => validateTestDatabaseConfig(env)).toThrow(TestDatabaseGuardError);
    expect(() => validateTestDatabaseConfig(env)).toThrow(/Invalid protocol/);
  });

  // Entry-point direct execution protection
  it("Entry points block direct instantiation without validated test pool", async () => {
    const { FixtureManager } = await import("../src/engines/os/fixture-manager.js");
    const { ConcurrencyHarness } = await import("../src/engines/os/concurrency-harness.js");
    const { RecoveryTester } = await import("../src/engines/os/recovery-tester.js");
    const { runBenchmarkSuite } = await import("../src/engines/os/metrics-collector.js");

    // Direct instantiation without pool is blocked
    expect(() => new FixtureManager()).toThrow(TestDatabaseGuardError);
    expect(() => new ConcurrencyHarness()).toThrow(TestDatabaseGuardError);
    expect(() => new RecoveryTester()).toThrow(TestDatabaseGuardError);
    await expect(runBenchmarkSuite()).rejects.toThrow(TestDatabaseGuardError);

    // Instantiation with a mock production pool is blocked
    const mockProductionPool = {
      query: () => {},
      options: {
        host: "ep-silent-smoke-azixu9ez.c-3.ap-southeast-1.aws.neon.tech",
        database: "inventory_db",
      },
    };

    expect(() => new FixtureManager(mockProductionPool)).toThrow(TestDatabaseGuardError);
  });

  it("Host/database option pools targeting inventory_db or DATABASE_URL are rejected even with TEST_DATABASE_URL set", () => {
    const validEnv = {
      DATABASE_URL: liveNeonUrl,
      TEST_DATABASE_URL: "postgresql://postgres:postgres@localhost:5433/inventory_test",
    };

    const inventoryDbPool = {
      query: () => {},
      options: {
        host: "some-other-host.neon.tech",
        database: "inventory_db",
      },
    };
    expect(() => assertSafeTestPool(inventoryDbPool, validEnv)).toThrow(TestDatabaseGuardError);

    const matchingLivePool = {
      query: () => {},
      options: {
        host: "ep-silent-smoke-azixu9ez.c-3.ap-southeast-1.aws.neon.tech",
        port: 5432,
        database: "inventory_db",
      },
    };
    expect(() => assertSafeTestPool(matchingLivePool, validEnv)).toThrow(TestDatabaseGuardError);

    const unidentifiablePool = {
      query: () => {},
      options: {},
    };
    expect(() => assertSafeTestPool(unidentifiablePool, validEnv)).toThrow(TestDatabaseGuardError);

    const isolatedHostDbPool = {
      query: () => {},
      options: {
        host: "localhost",
        port: 5433,
        database: "inventory_test",
      },
    };
    expect(() => assertSafeTestPool(isolatedHostDbPool, validEnv)).not.toThrow();
  });
});
