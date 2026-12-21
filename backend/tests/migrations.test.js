import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate.js";
import { validateTestDatabaseConfig } from "../src/engines/os/test-db-guard.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, "../../database/migrations");

describe("P1 migrations and tracker", () => {
  it("contains reconciled 003-007 migrations and adds return disposition buckets forward-only", () => {
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    expect(files).toContain("003_reservation_queue.sql");
    expect(files).toContain("004_ledger_truncate_protection.sql");
    expect(files).toContain("005_persistent_idempotency.sql");
    expect(files).toContain("006_user_role_alignment.sql");
    expect(files).toContain("007_return_dispositions.sql");
    const returnSql = fs.readFileSync(path.join(MIGRATIONS_DIR, "007_return_dispositions.sql"), "utf8");
    expect(returnSql).toContain("damaged_qty");
    expect(returnSql).toContain("quarantine_qty");
    expect(returnSql).toContain("stock_returns");

    const truncateSql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, "004_ledger_truncate_protection.sql"),
      "utf8"
    );
    expect(truncateSql).toContain("BEFORE TRUNCATE ON public.stock_ledger");
    expect(truncateSql).not.toContain("CREATE TRIGGER IF NOT EXISTS");
    expect(truncateSql).not.toContain("no_ledger_update");
    expect(truncateSql).not.toContain("no_ledger_delete");

    const roleSql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, "006_user_role_alignment.sql"),
      "utf8"
    );
    expect(roleSql).toContain("'inventoryManager'");
    expect(roleSql).toContain("'owner'");
    expect(roleSql).toContain("'customer'");
  });

  it("recognizes existing populated baseline + 003 without rerunning them and applies 004-006", async () => {
    const baselineTables = [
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
      "reservation_queue",
    ];
    const appliedVersions = new Map();
    const executedSql = [];

    const mockClient = {
      async query(sql, params = []) {
        if (sql.includes("pg_advisory_lock") || sql.includes("pg_advisory_unlock")) {
          return { rows: [] };
        }
        if (sql.includes("CREATE TABLE IF NOT EXISTS public.schema_migrations")) {
          return { rows: [] };
        }
        if (sql.includes("SELECT version, checksum FROM public.schema_migrations")) {
          return {
            rows: [...appliedVersions.entries()].map(([version, checksum]) => ({ version, checksum })),
          };
        }
        if (sql.includes("FROM information_schema.tables")) {
          return { rows: baselineTables.map((table_name) => ({ table_name })) };
        }
        if (sql.includes("FROM information_schema.columns")) {
          return { rows: [{ exists: 1 }] };
        }
        if (sql.includes("INSERT INTO public.schema_migrations")) {
          appliedVersions.set(params[0], params[2]);
          return { rows: [] };
        }
        if (sql === "BEGIN;" || sql === "COMMIT;" || sql === "ROLLBACK;") {
          return { rows: [] };
        }
        executedSql.push(sql);
        return { rows: [] };
      },
    };

    const first = await runMigrations({ client: mockClient });
    expect(first.baselined.length).toBe(7); // 6 baseline files + 003_reservation_queue.sql
    expect(first.applied).toEqual([
      "004_ledger_truncate_protection",
      "005_persistent_idempotency",
      "006_user_role_alignment",
      "007_return_dispositions",
    ]);
    expect(executedSql.length).toBe(4);

    const second = await runMigrations({ client: mockClient });
    expect(second.applied).toEqual([]);
    expect(second.skipped.length).toBe(11);
  });

  it("rolls back a failing migration without recording it in schema_migrations", async () => {
    const appliedVersions = new Map();
    const events = [];

    const mockClient = {
      async query(sql, params = []) {
        if (sql.includes("pg_advisory_")) return { rows: [] };
        if (sql.includes("CREATE TABLE IF NOT EXISTS public.schema_migrations")) return { rows: [] };
        if (sql.includes("SELECT version, checksum FROM public.schema_migrations")) {
          return { rows: [] };
        }
        if (sql.includes("FROM information_schema.tables")) return { rows: [] };
        if (sql.includes("FROM information_schema.columns")) return { rows: [] };
        if (sql === "BEGIN;" || sql === "COMMIT;" || sql === "ROLLBACK;") {
          events.push(sql);
          return { rows: [] };
        }
        if (sql.includes("BROKEN MIGRATION SQL")) {
          throw new Error("syntax error at or near BROKEN");
        }
        if (sql.includes("INSERT INTO public.schema_migrations")) {
          appliedVersions.set(params[0], params[2]);
        }
        return { rows: [] };
      },
    };

    await expect(
      runMigrations({
        client: mockClient,
        extraMigrations: [
          {
            version: "999_broken",
            filename: "migrations/999_broken.sql",
            sql: "BROKEN MIGRATION SQL;",
            checksum: "abc",
            kind: "migration",
          },
        ],
      })
    ).rejects.toThrow("syntax error");

    expect(events).toContain("ROLLBACK;");
    expect(appliedVersions.has("999_broken")).toBe(false);
  });

  const hasLiveDb = Boolean(process.env.TEST_DATABASE_URL);
  it.skipIf(!hasLiveDb)("runs migrations cleanly against isolated TEST_DATABASE_URL", async () => {
    validateTestDatabaseConfig(process.env);
    const res = await runMigrations({ connectionString: process.env.TEST_DATABASE_URL });
    expect(res).toHaveProperty("applied");
  });
});
