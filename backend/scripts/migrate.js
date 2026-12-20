import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { validateTestDatabaseConfig } from "../src/engines/os/test-db-guard.js";

const { Client } = pg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATABASE_DIR = path.resolve(__dirname, "../../database");
const MIGRATIONS_DIR = path.resolve(DATABASE_DIR, "migrations");

const BASELINE_FILES = [
  "01_create_products.sql",
  "01_historical_tables.sql",
  "02_live_inventory.sql",
  "03_transactions_ledger.sql",
  "04_ledger_protection.sql",
  "05_create_staging.sql",
];

const BASELINE_TABLES = [
  "products",
  "historical_customers",
  "historical_invoices",
  "historical_products",
  "historical_invoice_items",
  "inventory",
  "orders",
  "order_items",
  "reservations",
  "users",
  "stock_transactions",
  "stock_ledger",
  "audit_logs",
  "staging_online_retail",
];

const LOCK_KEY = 1413631315;
const LOCK_SUBKEY = 1;

function sha256(content) {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

function listOrderedMigrations() {
  const baseline = BASELINE_FILES.map((filename) => {
    const fullPath = path.join(DATABASE_DIR, filename);
    const sql = fs.readFileSync(fullPath, "utf8");
    return {
      version: `baseline:${filename}`,
      filename,
      fullPath,
      sql,
      checksum: sha256(sql),
      kind: "baseline",
    };
  });

  const migrationFiles = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+_.*\.sql$/i.test(name) && Number.parseInt(name, 10) >= 3)
    .sort((a, b) => a.localeCompare(b, "en"));

  const migrations = migrationFiles.map((filename) => {
    const fullPath = path.join(MIGRATIONS_DIR, filename);
    const sql = fs.readFileSync(fullPath, "utf8");
    return {
      version: filename.replace(/\.sql$/i, ""),
      filename: `migrations/${filename}`,
      fullPath,
      sql,
      checksum: sha256(sql),
      kind: filename === "003_reservation_queue.sql" ? "waitlist" : "migration",
    };
  });

  return [...baseline, ...migrations];
}

async function ensureSchemaMigrationsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      version TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

async function inspectExistingSchema(client) {
  const tablesRes = await client.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE';
  `);
  const existingTables = new Set(tablesRes.rows.map((r) => r.table_name));
  const baselineFound = BASELINE_TABLES.filter((t) => existingTables.has(t));

  const expiresColRes = await client.query(`
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'reservations'
      AND column_name = 'expires_at';
  `);
  const hasWaitlistSchema =
    existingTables.has("reservation_queue") && expiresColRes.rows.length > 0;

  return {
    existingTables,
    baselineCount: baselineFound.length,
    baselineComplete: baselineFound.length === BASELINE_TABLES.length,
    hasWaitlistSchema,
  };
}

async function recordAppliedMigration(client, migration) {
  await client.query(
    `INSERT INTO public.schema_migrations (version, filename, checksum)
     VALUES ($1, $2, $3)
     ON CONFLICT (version) DO NOTHING;`,
    [migration.version, migration.filename, migration.checksum]
  );
}

/**
 * Runs pending TBIMS migrations against a validated isolated PostgreSQL database.
 * Uses P3's validateTestDatabaseConfig guard when no pre-configured client is supplied.
 */
export async function runMigrations({
  connectionString = process.env.TEST_DATABASE_URL,
  client: suppliedClient = null,
  extraMigrations = [],
} = {}) {
  let client = suppliedClient;
  let ownsClient = false;

  if (!client) {
    validateTestDatabaseConfig({
      ...process.env,
      TEST_DATABASE_URL: connectionString,
    });
    client = new Client({ connectionString });
    await client.connect();
    ownsClient = true;
  }

  try {
    await client.query("SELECT pg_advisory_lock($1, $2);", [LOCK_KEY, LOCK_SUBKEY]);
    await ensureSchemaMigrationsTable(client);

    const appliedRes = await client.query(
      "SELECT version, checksum FROM public.schema_migrations;"
    );
    const appliedMap = new Map(
      appliedRes.rows.map((row) => [row.version, row.checksum])
    );

    const schemaState = await inspectExistingSchema(client);
    if (schemaState.baselineCount > 0 && !schemaState.baselineComplete && appliedMap.size === 0) {
      throw new Error(
        "Partial baseline schema detected without schema_migrations tracking; refusing to run migrations."
      );
    }

    const ordered = [...listOrderedMigrations(), ...extraMigrations];
    const applied = [];
    const baselined = [];
    const skipped = [];

    for (const migration of ordered) {
      if (appliedMap.has(migration.version)) {
        const recordedChecksum = appliedMap.get(migration.version);
        if (recordedChecksum !== migration.checksum) {
          throw new Error(
            `Checksum mismatch for already-applied migration ${migration.version}.`
          );
        }
        skipped.push(migration.version);
        continue;
      }

      if (migration.kind === "baseline" && schemaState.baselineComplete) {
        await recordAppliedMigration(client, migration);
        appliedMap.set(migration.version, migration.checksum);
        baselined.push(migration.version);
        continue;
      }

      if (migration.kind === "waitlist" && schemaState.hasWaitlistSchema) {
        await recordAppliedMigration(client, migration);
        appliedMap.set(migration.version, migration.checksum);
        baselined.push(migration.version);
        continue;
      }

      await client.query("BEGIN;");
      try {
        await client.query(migration.sql);
        await recordAppliedMigration(client, migration);
        await client.query("COMMIT;");
        appliedMap.set(migration.version, migration.checksum);
        applied.push(migration.version);
      } catch (error) {
        try {
          await client.query("ROLLBACK;");
        } catch {
          // Preserve original migration failure
        }
        throw error;
      }
    }

    return { applied, baselined, skipped };
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock($1, $2);", [LOCK_KEY, LOCK_SUBKEY]);
    } catch {
      // Ignore unlock errors on failed connections
    }
    if (ownsClient) {
      await client.end();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runMigrations()
    .then((result) => {
      console.log(JSON.stringify({ ok: true, ...result }));
      process.exit(0);
    })
    .catch((error) => {
      console.error(error?.message || "Migration failed.");
      process.exit(1);
    });
}
