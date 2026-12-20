import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createIsolatedTestPool, validateTestDatabaseConfig } from "../src/engines/os/test-db-guard.js";
import { runMigrations } from "../scripts/migrate.js";
import {
  importOpeningStock,
  parseOpeningStockCsv,
  reconcileOpeningStockAgainstDb,
} from "../scripts/import-opening-stock.js";

const hasLiveDb = Boolean(process.env.TEST_DATABASE_URL);

function writeTempCsv(content) {
  const filePath = path.join(os.tmpdir(), `tbims-opening-${Date.now()}-${Math.random().toString(16).slice(2)}.csv`);
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

describe("Opening stock template & importer safety", () => {
  it("validates the 4,071-row opening_stock_template.csv has zero quantities and no duplicate SKUs", async () => {
    const parsed = await parseOpeningStockCsv();
    expect(parsed.totalTemplateRows).toBe(4071);
    expect(parsed.rows.length).toBe(0);
  });

  it("rejects negative, decimal, duplicate SKU, and unconfirmed imports", async () => {
    const negCsv = writeTempCsv("product_id,sku,name,opening_quantity\n1,SKU1,Prod 1,-5\n");
    const decCsv = writeTempCsv("product_id,sku,name,opening_quantity\n1,SKU1,Prod 1,2.5\n");
    const dupCsv = writeTempCsv("product_id,sku,name,opening_quantity\n1,SKU1,Prod 1,5\n2,SKU1,Prod 2,5\n");
    try {
      await expect(parseOpeningStockCsv(negCsv)).rejects.toThrow("Invalid opening_quantity");
      await expect(parseOpeningStockCsv(decCsv)).rejects.toThrow("Invalid opening_quantity");
      await expect(parseOpeningStockCsv(dupCsv)).rejects.toThrow("Duplicate product_id or sku");
      await expect(importOpeningStock({ confirm: false })).rejects.toThrow("--confirm-import");
      await expect(
        importOpeningStock({
          csvPath: writeTempCsv("product_id,sku,name,opening_quantity\n1,SKU1,Prod 1,5\n"),
          confirm: true,
          production: true,
        })
      ).rejects.toThrow("TBIMS_CONFIRM_PRODUCTION_OPENING_STOCK=YES");
    } finally {
      for (const f of [negCsv, decCsv, dupCsv]) {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      }
    }
  });

  let pool;

  beforeAll(async () => {
    if (!hasLiveDb) return;
    validateTestDatabaseConfig(process.env);
    pool = await createIsolatedTestPool();
    await runMigrations({ connectionString: process.env.TEST_DATABASE_URL });
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it.skipIf(!hasLiveDb)("reconciles SKUs, applies opening stock idempotently via receiveStock, and rejects mismatched SKUs", async () => {
    const tag = `OPEN-${Date.now()}`;
    const userRes = await pool.query(
      `INSERT INTO public.users (username, password_hash, role)
       VALUES ($1, '!AUTH_USERS_MANAGED!', 'owner')
       ON CONFLICT (username) DO UPDATE SET role = EXCLUDED.role
       RETURNING user_id;`,
      [`${tag.toLowerCase()}_owner`]
    );
    const ownerUsername = `${tag.toLowerCase()}_owner`;
    const ownerId = Number(userRes.rows[0].user_id);

    const pRes = await pool.query(
      `INSERT INTO public.products (stock_code, description, unit_price)
       VALUES ($1, 'Opening Test Item', 19.99)
       RETURNING product_id, stock_code;`,
      [`${tag}-SKU`]
    );
    const pid = pRes.rows[0].product_id;
    const sku = pRes.rows[0].stock_code;
    await pool.query(
      `INSERT INTO public.inventory (product_id, available_qty, reserved_qty) VALUES ($1, 0, 0);`,
      [pid]
    );

    const badCsv = writeTempCsv(`product_id,sku,name,opening_quantity\n${pid},WRONG-SKU,Opening Test Item,10\n`);
    const goodCsv = writeTempCsv(`product_id,sku,name,opening_quantity\n${pid},${sku},Opening Test Item,12\n`);
    try {
      const badCheck = await reconcileOpeningStockAgainstDb(pool, [{ productId: pid, sku: "WRONG-SKU" }]);
      expect(badCheck.mismatched.length).toBe(1);

      await expect(
        importOpeningStock({
          csvPath: badCsv,
          confirm: true,
          pool,
          performedBy: ownerUsername,
          actorRole: "owner",
        })
      ).rejects.toThrow("reconciliation failed");

      const first = await importOpeningStock({
        csvPath: goodCsv,
        confirm: true,
        pool,
        performedBy: ownerUsername,
        actorRole: "owner",
      });
      expect(first.applied).toBe(1);
      expect(first.totalUnits).toBe(12);

      // Rerun must be idempotent (available_qty stays 12, not 24)
      await importOpeningStock({
        csvPath: goodCsv,
        confirm: true,
        pool,
        performedBy: ownerUsername,
        actorRole: "owner",
      });

      const inv = (await pool.query("SELECT available_qty, reserved_qty FROM public.inventory WHERE product_id = $1;", [pid])).rows[0];
      expect(inv.available_qty).toBe(12);
      expect(inv.reserved_qty).toBe(0);

      const tx = (await pool.query("SELECT user_id, quantity FROM public.stock_transactions WHERE product_id = $1;", [pid])).rows;
      expect(tx.length).toBe(1);
      expect(Number(tx[0].user_id)).toBe(ownerId);
      expect(tx[0].quantity).toBe(12);
    } finally {
      if (fs.existsSync(badCsv)) fs.unlinkSync(badCsv);
      if (fs.existsSync(goodCsv)) fs.unlinkSync(goodCsv);
    }
  });
});
