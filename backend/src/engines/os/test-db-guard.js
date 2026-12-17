/**
 * P3 Permanent Test Database Safety Guard
 *
 * Enforces strict isolation between production and testing environments:
 * 1. Requires explicit TEST_DATABASE_URL for any real-database concurrency tests.
 * 2. Rejects missing, empty, or invalid configuration.
 * 3. Never silently falls back to DATABASE_URL or the production database pool.
 * 4. Compares normalized hostname, port, and database name to prevent pointing to production.
 * 5. Fails closed if the target database cannot be confidently distinguished from production.
 * 6. Never exposes connection strings, credentials, or tokens in logs or error messages.
 */

import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import pg from "pg";

try {
  config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });
} catch {
  // Ignore if .env is missing
}

export class TestDatabaseGuardError extends Error {
  constructor(message) {
    super(message);
    this.name = "TestDatabaseGuardError";
    this.code = "TEST_DB_GUARD_VIOLATION";
  }
}

/**
 * Normalizes a database path name (stripping leading slashes and query strings).
 * @param {string} pathname
 * @returns {string}
 */
export function normalizeDbName(pathname) {
  if (!pathname || typeof pathname !== "string") return "";
  const cleaned = pathname.split("?")[0].replace(/^\/+/, "").trim();
  return cleaned.toLowerCase();
}

/**
 * Validates database environment configuration to ensure tests run against an isolated database.
 *
 * @param {Record<string, string|undefined>} [env=process.env]
 * @returns {{ ok: true, host: string, database: string }}
 * @throws {TestDatabaseGuardError} if validation fails
 */
export function validateTestDatabaseConfig(env = process.env) {
  const testUrl = env?.TEST_DATABASE_URL;

  // 1. Missing or empty check
  if (!testUrl || typeof testUrl !== "string" || !testUrl.trim()) {
    throw new TestDatabaseGuardError(
      "BLOCKED: TEST_DATABASE_URL is not set. Concurrency tests will not execute against the live application database."
    );
  }

  // 2. URL Syntax check
  let parsedTest;
  try {
    parsedTest = new URL(testUrl.trim());
  } catch {
    throw new TestDatabaseGuardError(
      "BLOCKED: TEST_DATABASE_URL is not a valid database connection URL."
    );
  }

  // 3. Protocol check
  if (parsedTest.protocol !== "postgres:" && parsedTest.protocol !== "postgresql:") {
    throw new TestDatabaseGuardError(
      `BLOCKED: Invalid protocol "${parsedTest.protocol}". Expected "postgresql:" or "postgres:".`
    );
  }

  const testHost = (parsedTest.hostname || "").toLowerCase().trim();
  const testPort = parsedTest.port || "5432";
  const testDb = normalizeDbName(parsedTest.pathname);

  if (!testHost) {
    throw new TestDatabaseGuardError("BLOCKED: TEST_DATABASE_URL specifies no host.");
  }

  if (!testDb) {
    throw new TestDatabaseGuardError("BLOCKED: TEST_DATABASE_URL specifies no database name.");
  }

  // 4. Compare against DATABASE_URL (Live production database)
  const liveUrl = env?.DATABASE_URL;
  if (liveUrl && typeof liveUrl === "string" && liveUrl.trim()) {
    // Exact string match check
    if (testUrl.trim() === liveUrl.trim()) {
      throw new TestDatabaseGuardError(
        "BLOCKED: TEST_DATABASE_URL is identical to DATABASE_URL. Refusing to run tests against the live database."
      );
    }

    let parsedLive;
    try {
      parsedLive = new URL(liveUrl.trim());
    } catch {
      // If live URL cannot be parsed, fail closed
      throw new TestDatabaseGuardError(
        "BLOCKED: DATABASE_URL exists but cannot be parsed. Failing closed to prevent accidental live execution."
      );
    }

    const liveHost = (parsedLive.hostname || "").toLowerCase().trim();
    const livePort = parsedLive.port || "5432";
    const liveDb = normalizeDbName(parsedLive.pathname);

    // Host & Database collision check (e.g. differing only by query parameters or user credentials)
    if (testHost === liveHost && testPort === livePort && testDb === liveDb) {
      throw new TestDatabaseGuardError(
        `BLOCKED: TEST_DATABASE_URL points to the live production database host and name ("${testHost}/${testDb}"). Refusing to run tests against production.`
      );
    }

    // Fail closed if host matches production Neon host
    if (testHost === liveHost && testDb === "inventory_db") {
      throw new TestDatabaseGuardError(
        `BLOCKED: TEST_DATABASE_URL references the production database "${testDb}" on host "${testHost}". Execution halted.`
      );
    }
  }

  return {
    ok: true,
    host: testHost,
    database: testDb,
  };
}

/**
 * Asserts that a database pool instance is strictly an isolated test pool,
 * and does not point to the live application database.
 *
 * @param {import('pg').Pool} pool
 * @param {Record<string, string|undefined>} [env=process.env]
 * @throws {TestDatabaseGuardError}
 */
export function assertSafeTestPool(pool, env = process.env) {
  if (!pool || typeof pool.query !== "function") {
    throw new TestDatabaseGuardError(
      "BLOCKED: An explicit isolated test database pool is required. Never execute tests without a validated pool."
    );
  }

  const connStr = pool.options?.connectionString;
  if (connStr) {
    validateTestDatabaseConfig({ ...env, TEST_DATABASE_URL: connStr });
    return;
  }

  const poolHost = (pool.options?.host || "").toLowerCase().trim();
  const poolPort = String(pool.options?.port || "5432").trim();
  const poolDb = normalizeDbName(pool.options?.database || "");

  if (!poolHost || !poolDb) {
    throw new TestDatabaseGuardError(
      "BLOCKED: Pool must specify a valid isolated test host and database or connectionString. Failing closed."
    );
  }

  if (poolDb === "inventory_db") {
    throw new TestDatabaseGuardError(
      `BLOCKED: Provided pool targets the production database "${poolDb}" ("${poolHost}/${poolDb}"). Execution halted.`
    );
  }

  const liveUrl = env?.DATABASE_URL;
  if (liveUrl && typeof liveUrl === "string" && liveUrl.trim()) {
    let parsedLive;
    try {
      parsedLive = new URL(liveUrl.trim());
    } catch {
      throw new TestDatabaseGuardError(
        "BLOCKED: Cannot safely verify pool against DATABASE_URL. Failing closed."
      );
    }

    const liveHost = (parsedLive.hostname || "").toLowerCase().trim();
    const livePort = parsedLive.port || "5432";
    const liveDb = normalizeDbName(parsedLive.pathname);

    if (poolHost === liveHost && poolPort === livePort && poolDb === liveDb) {
      throw new TestDatabaseGuardError(
        `BLOCKED: Provided pool points to the live production database ("${poolHost}/${poolDb}"). Execution halted.`
      );
    }
  }

  // Require a valid isolated TEST_DATABASE_URL configuration even for option-based pools
  validateTestDatabaseConfig(env);
}

/**
 * Creates an isolated PostgreSQL connection pool for testing if and only if
 * TEST_DATABASE_URL passes strict safety validation.
 *
 * @param {Record<string, string|undefined>} [env=process.env]
 * @returns {import('pg').Pool}
 */
export function createIsolatedTestPool(env = process.env) {
  validateTestDatabaseConfig(env);
  const { Pool } = pg;
  return new Pool({ connectionString: env.TEST_DATABASE_URL.trim() });
}
