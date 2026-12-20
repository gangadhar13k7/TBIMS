import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import pg from "pg";
import pool, { closeDatabasePool } from "../src/engines/dbms/pool.js";
import { createP1Operations } from "../src/engines/dbms/p1-operations.js";
import { validateTestDatabaseConfig } from "../src/engines/os/test-db-guard.js";
import { validateProductionDatabaseConfig } from "./import-historical.js";

const { Pool } = pg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_TEMPLATE_PATH = path.resolve(__dirname, "../../dataset/opening_stock_template.csv");

function parseCsvLine(line) {
  const cols = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') { cur += '"'; i += 1; }
      else inQ = !inQ;
    } else if (ch === "," && !inQ) { cols.push(cur); cur = ""; }
    else cur += ch;
  }
  cols.push(cur);
  return cols;
}

export async function parseOpeningStockCsv(csvPath = DEFAULT_TEMPLATE_PATH) {
  const rl = readline.createInterface({
    input: fs.createReadStream(csvPath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  const rows = [];
  const allProducts = [];
  const seenIds = new Set();
  const seenSkus = new Set();
  let header = true;
  let lineNum = 0;

  for await (const line of rl) {
    lineNum += 1;
    if (header) {
      header = false;
      if (line.trim() !== "product_id,sku,name,opening_quantity") {
        throw new Error("Invalid opening stock CSV header. Expected: product_id,sku,name,opening_quantity");
      }
      continue;
    }
    if (!line.trim()) continue;
    const cols = parseCsvLine(line);
    if (cols.length !== 4) {
      throw new Error(`Malformed CSV row at line ${lineNum}.`);
    }
    const productId = Number.parseInt(cols[0].trim(), 10);
    const sku = cols[1].trim();
    const name = cols[2].trim();
    const rawQty = cols[3].trim();

    if (!Number.isInteger(productId) || productId < 1 || !sku) {
      throw new Error(`Invalid product_id or sku at line ${lineNum}.`);
    }
    if (seenIds.has(productId) || seenSkus.has(sku)) {
      throw new Error(`Duplicate product_id or sku at line ${lineNum}.`);
    }
    seenIds.add(productId);
    seenSkus.add(sku);
    allProducts.push({ productId, sku, name });

    if (rawQty === "") continue;
    if (!/^\d+$/.test(rawQty)) {
      throw new Error(`Invalid opening_quantity "${rawQty}" at line ${lineNum}. Must be a non-negative integer.`);
    }
    const qty = Number(rawQty);
    if (!Number.isSafeInteger(qty) || qty < 0) {
      throw new Error(`Invalid opening_quantity "${rawQty}" at line ${lineNum}. Must be a non-negative integer.`);
    }
    if (qty > 0) {
      rows.push({ productId, sku, name, quantity: qty });
    }
  }

  return { rows, totalTemplateRows: allProducts.length, allProducts };
}

export async function reconcileOpeningStockAgainstDb(dbPool, entries) {
  if (!entries.length) return { matched: 0, missing: [], mismatched: [] };
  const ids = entries.map((e) => e.productId);
  const res = await dbPool.query(
    `SELECT product_id, stock_code FROM public.products WHERE product_id = ANY($1::int[]);`,
    [ids]
  );
  const byId = new Map(res.rows.map((r) => [Number(r.product_id), r.stock_code]));
  const missing = [];
  const mismatched = [];

  for (const e of entries) {
    if (!byId.has(e.productId)) {
      missing.push(e);
    } else if (byId.get(e.productId) !== e.sku) {
      mismatched.push({ ...e, dbSku: byId.get(e.productId) });
    }
  }

  return { matched: entries.length - missing.length - mismatched.length, missing, mismatched };
}

export async function importOpeningStock({
  csvPath = DEFAULT_TEMPLATE_PATH,
  confirm = false,
  production = false,
  connectionString = undefined,
  performedBy = "owner",
  actorRole = "owner",
  pool: suppliedPool = null,
} = {}) {
  if (!confirm) {
    throw new Error("Refusing opening stock import: --confirm-import is required.");
  }

  const parsed = await parseOpeningStockCsv(csvPath);
  if (parsed.rows.length === 0) {
    return {
      ok: true,
      applied: 0,
      totalTemplateRows: parsed.totalTemplateRows,
      message: "No positive opening_quantity values found in CSV.",
    };
  }

  let targetPool = suppliedPool;
  let ownsPool = false;

  if (!targetPool) {
    if (production) {
      if (process.env.TBIMS_CONFIRM_PRODUCTION_OPENING_STOCK !== "YES") {
        throw new Error("Refusing production opening stock import without TBIMS_CONFIRM_PRODUCTION_OPENING_STOCK=YES.");
      }
      const prodUrl = connectionString || process.env.DATABASE_URL;
      validateProductionDatabaseConfig(prodUrl);
      targetPool = pool;
    } else {
      const testUrl = connectionString ?? process.env.TEST_DATABASE_URL;
      validateTestDatabaseConfig({ ...process.env, TEST_DATABASE_URL: testUrl });
      targetPool = new Pool({ connectionString: testUrl });
      ownsPool = true;
    }
  }

  try {
    const reconciliation = await reconcileOpeningStockAgainstDb(targetPool, parsed.rows);
    if (reconciliation.missing.length > 0 || reconciliation.mismatched.length > 0) {
      throw new Error(
        `Opening stock reconciliation failed: ${reconciliation.missing.length} missing product(s), ${reconciliation.mismatched.length} SKU mismatch(es).`
      );
    }

    const ops = createP1Operations(targetPool);
    let applied = 0;
    let totalUnits = 0;
    for (const item of parsed.rows) {
      await ops.receiveStock({
        productId: item.productId,
        sku: item.sku,
        quantity: item.quantity,
        referenceId: `OPENING-STOCK-${item.productId}`,
        description: `Authorized opening stock balance for ${item.sku}`,
        performedBy,
        actorRole,
        strictAttribution: true,
        idempotencyKey: `OPENING-${item.productId}`,
      });
      applied += 1;
      totalUnits += item.quantity;
    }

    return { ok: true, applied, totalUnits };
  } finally {
    if (ownsPool && targetPool) {
      await targetPool.end();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  loadEnv({ path: path.resolve(__dirname, "../.env") });
  const args = new Set(process.argv.slice(2));
  const csvArg = process.argv.find((a) => a.startsWith("--file="))?.slice(7);
  importOpeningStock({
    ...(csvArg ? { csvPath: path.resolve(csvArg) } : {}),
    confirm: args.has("--confirm-import"),
    production: args.has("--production"),
  })
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
      return closeDatabasePool();
    })
    .then(() => process.exit(0))
    .catch(async (err) => {
      console.error(err?.message || "Opening stock import failed.");
      await closeDatabasePool().catch(() => {});
      process.exit(1);
    });
}
