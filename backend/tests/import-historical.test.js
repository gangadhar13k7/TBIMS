import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createIsolatedTestPool, validateTestDatabaseConfig } from "../src/engines/os/test-db-guard.js";
import { runMigrations } from "../scripts/migrate.js";
import { importHistoricalDataset, parseHistoricalDataset, validateProductionDatabaseConfig } from "../scripts/import-historical.js";

const hasLiveDb = Boolean(process.env.TEST_DATABASE_URL);

describe("Historical dataset importer safety & live disposable DB verification", () => {
  it("refuses to run without explicit confirmation flag or with unsafe target", async () => {
    await expect(importHistoricalDataset({ confirm: false })).rejects.toThrow("explicit confirmation");
    await expect(
      importHistoricalDataset({
        confirm: true,
        production: true,
      })
    ).rejects.toThrow("TBIMS_CONFIRM_PRODUCTION_IMPORT=YES");
    await expect(
      importHistoricalDataset({
        confirm: true,
        production: false,
        connectionString: "postgresql://user:pass@localhost:5432/inventory_db",
      })
    ).rejects.toThrow();

    expect(() => validateProductionDatabaseConfig("")).toThrow("DATABASE_URL is required");
    expect(() => validateProductionDatabaseConfig("postgresql://u:p@localhost:5432/inventory_db")).toThrow("exact production endpoint");
    expect(() => validateProductionDatabaseConfig("postgresql://u:p@127.0.0.1:5432/inventory_db")).toThrow("exact production endpoint");
    expect(() => validateProductionDatabaseConfig("postgresql://u:p@db.example.com:5432/inventory_db")).toThrow("exact production endpoint");
    expect(() => validateProductionDatabaseConfig("postgresql://u:p@ep-other-branch-1234.us-east-2.aws.neon.tech/inventory_db")).toThrow("exact production endpoint");
    expect(() => validateProductionDatabaseConfig("postgresql://u:p@ep-dawn-rice-bdqw36ef-pooler.c-8.us-east-2.aws.neon.tech/inventory_db_test")).toThrow('database "inventory_db"');
    expect(() => validateProductionDatabaseConfig("postgresql://u:p@ep-dawn-rice-bdqw36ef-pooler.c-8.us-east-2.aws.neon.tech/")).toThrow('database "inventory_db"');
    expect(validateProductionDatabaseConfig("postgresql://u:p@ep-dawn-rice-bdqw36ef-pooler.c-8.us-east-2.aws.neon.tech/inventory_db?sslmode=require")).toEqual({
      host: "ep-dawn-rice-bdqw36ef-pooler.c-8.us-east-2.aws.neon.tech",
      database: "inventory_db",
    });
  });

  let pool;

  beforeAll(async () => {
    if (!hasLiveDb) return;
    validateTestDatabaseConfig(process.env);
    pool = await createIsolatedTestPool();
    await runMigrations({ connectionString: process.env.TEST_DATABASE_URL });
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it.skipIf(!hasLiveDb)("rolls back atomically on failure, imports all 541,909 rows, skips rerun, and leaves live tables untouched", async () => {
    const source = await parseHistoricalDataset();

    // Seed a live product + inventory row to verify live application tables remain untouched
    const prodRes = await pool.query(
      `INSERT INTO public.products (stock_code, description, unit_price)
       VALUES ('HIST-GUARD-SKU', 'Guard Product', 10.00)
       ON CONFLICT (stock_code) DO UPDATE SET description = EXCLUDED.description
       RETURNING product_id;`
    );
    const guardProductId = prodRes.rows[0].product_id;
    await pool.query(
      `INSERT INTO public.inventory (product_id, available_qty, reserved_qty)
       VALUES ($1, 7, 2)
       ON CONFLICT (product_id) DO NOTHING;`,
      [guardProductId]
    );

    const beforeLive = (
      await pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM public.products) AS products,
          (SELECT COUNT(*)::int FROM public.inventory) AS inventory,
          (SELECT COUNT(*)::int FROM public.orders) AS orders,
          (SELECT COUNT(*)::int FROM public.stock_transactions) AS stock_transactions,
          (SELECT COUNT(*)::int FROM public.stock_ledger) AS stock_ledger;
      `)
    ).rows[0];

    // 1. Injected failure must roll back cleanly leaving 0 historical rows
    await expect(
      importHistoricalDataset({
        confirm: true,
        connectionString: process.env.TEST_DATABASE_URL,
        injectFailureAfter: "invoices",
      })
    ).rejects.toThrow("Injected failure after invoices.");

    const afterRollback = (
      await pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM public.historical_customers) AS customers,
          (SELECT COUNT(*)::int FROM public.historical_products) AS products,
          (SELECT COUNT(*)::int FROM public.historical_invoices) AS invoices,
          (SELECT COUNT(*)::int FROM public.historical_invoice_items) AS items;
      `)
    ).rows[0];
    expect(afterRollback).toEqual({ customers: 0, products: 0, invoices: 0, items: 0 });

    // 2. Full import
    const imported = await importHistoricalDataset({
      confirm: true,
      connectionString: process.env.TEST_DATABASE_URL,
    });
    expect(imported.skipped).toBe(false);
    expect(imported.importedCounts).toEqual({
      historical_customers: source.stats.distinctCustomers,
      historical_products: source.stats.distinctProducts,
      historical_invoices: source.stats.distinctInvoices,
      historical_invoice_items: source.stats.totalRows,
    });

    // Reconcile negative quantities, cancellations, and null customers directly from DB
    const dbChecks = (
      await pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM public.historical_invoice_items WHERE quantity < 0) AS neg_qty,
          (SELECT COUNT(*)::int FROM public.historical_invoice_items WHERE invoice_no LIKE 'C%') AS cancel_items,
          (SELECT COUNT(*)::int FROM public.historical_invoice_items i JOIN public.historical_invoices h ON h.invoice_no = i.invoice_no WHERE h.customer_id IS NULL) AS null_cust_items;
      `)
    ).rows[0];
    expect(dbChecks.neg_qty).toBe(source.stats.negativeQuantityCount);
    expect(dbChecks.cancel_items).toBe(source.stats.cancellationInvoiceCount);
    expect(dbChecks.null_cust_items).toBe(source.stats.nullCustomerRowCount);

    // 3. Repeated execution must stop safely without duplicating any rows
    const rerun = await importHistoricalDataset({
      confirm: true,
      connectionString: process.env.TEST_DATABASE_URL,
    });
    expect(rerun.skipped).toBe(true);
    expect(rerun.reason).toBe("EXISTING_HISTORICAL_DATA");
    expect(rerun.existingCounts.historical_invoice_items).toBe(source.stats.totalRows);

    // 4. Live application tables must be 100% unchanged
    const afterLive = (
      await pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM public.products) AS products,
          (SELECT COUNT(*)::int FROM public.inventory) AS inventory,
          (SELECT COUNT(*)::int FROM public.orders) AS orders,
          (SELECT COUNT(*)::int FROM public.stock_transactions) AS stock_transactions,
          (SELECT COUNT(*)::int FROM public.stock_ledger) AS stock_ledger;
      `)
    ).rows[0];
    expect(afterLive).toEqual(beforeLive);
  }, 120000);
});
