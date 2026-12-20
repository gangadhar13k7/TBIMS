import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { config as loadEnv } from "dotenv";
import { validateTestDatabaseConfig } from "../src/engines/os/test-db-guard.js";

const { Client } = pg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_CSV_PATH = path.resolve(__dirname, "../../dataset/online_retail_staging.csv");
const EXPECTED_HEADER = "InvoiceNo,StockCode,Description,Quantity,InvoiceDate,UnitPrice,CustomerID,Country";
const BATCH_SIZE = 5000;
const PRODUCTION_DATABASE_NAME = "inventory_db";
const PRODUCTION_NEON_HOST = "ep-dawn-rice-bdqw36ef-pooler.c-8.us-east-2.aws.neon.tech";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export function validateProductionDatabaseConfig(connectionString) {
  if (typeof connectionString !== "string" || !connectionString.trim()) {
    throw new Error("DATABASE_URL is required for production historical import.");
  }

  let parsed;
  try {
    parsed = new URL(connectionString.trim());
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL.");
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL must use postgres: or postgresql: protocol.");
  }

  const host = (parsed.hostname || "").replace(/^\[|\]$/g, "").toLowerCase().trim();
  const dbName = (parsed.pathname || "").split("?")[0].replace(/^\/+/, "").trim().toLowerCase();

  if (!host || LOOPBACK_HOSTS.has(host) || host !== PRODUCTION_NEON_HOST) {
    throw new Error(
      `Refusing production import: DATABASE_URL host must match exact production endpoint "${PRODUCTION_NEON_HOST}".`
    );
  }

  if (dbName !== PRODUCTION_DATABASE_NAME) {
    throw new Error(`Refusing production import: DATABASE_URL must target database "${PRODUCTION_DATABASE_NAME}".`);
  }

  return { host, database: dbName };
}

function parseCsvLine(line) {
  const cols = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cols.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  cols.push(current);
  return cols;
}

export async function parseHistoricalDataset(csvPath = DEFAULT_CSV_PATH) {
  const stream = fs.createReadStream(csvPath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  const customers = new Map();
  const products = new Map();
  const invoices = new Map();
  const items = [];

  let isHeader = true;
  let lineNumber = 0;
  let negativeQuantityCount = 0;
  let cancellationInvoiceCount = 0;
  let nullCustomerRowCount = 0;
  let emptyDescriptionRowCount = 0;

  for await (const rawLine of rl) {
    lineNumber += 1;
    if (isHeader) {
      isHeader = false;
      if (rawLine.trim() !== EXPECTED_HEADER) {
        throw new Error(`Unexpected CSV header at line 1.`);
      }
      continue;
    }
    if (!rawLine) continue;

    const cols = parseCsvLine(rawLine);
    if (cols.length !== 8) {
      throw new Error(`Malformed CSV row at line ${lineNumber}: expected 8 columns, got ${cols.length}.`);
    }

    const [invoiceNoRaw, stockCodeRaw, descRaw, qtyRaw, invoiceDateRaw, unitPriceRaw, customerIdRaw, countryRaw] = cols;
    const invoiceNo = invoiceNoRaw.trim();
    const stockCode = stockCodeRaw.trim();
    const description = descRaw.trim();
    const quantity = Number.parseInt(qtyRaw, 10);
    const invoiceDate = invoiceDateRaw.trim();
    const unitPriceNum = Number(unitPriceRaw);
    const customerId = customerIdRaw.trim() || null;
    const country = countryRaw.trim() || null;

    if (!invoiceNo || !stockCode || !invoiceDate || !Number.isInteger(quantity) || !Number.isFinite(unitPriceNum)) {
      throw new Error(`Invalid historical row data at line ${lineNumber}.`);
    }

    const unitPrice = unitPriceNum.toFixed(2);

    if (customerId) {
      if (!customers.has(customerId)) {
        customers.set(customerId, country);
      }
    } else {
      nullCustomerRowCount += 1;
    }

    if (!description) {
      emptyDescriptionRowCount += 1;
    }

    // Deterministic StockCode description: prefer first non-empty description
    if (!products.has(stockCode)) {
      products.set(stockCode, description || null);
    } else if (!products.get(stockCode) && description) {
      products.set(stockCode, description);
    }

    if (!invoices.has(invoiceNo)) {
      invoices.set(invoiceNo, { invoiceDate, customerId, country });
    }

    if (quantity < 0) negativeQuantityCount += 1;
    if (invoiceNo.startsWith("C")) cancellationInvoiceCount += 1;

    items.push({ invoiceNo, stockCode, quantity, unitPrice });
  }

  return {
    customers,
    products,
    invoices,
    items,
    stats: {
      totalRows: items.length,
      distinctCustomers: customers.size,
      distinctProducts: products.size,
      distinctInvoices: invoices.size,
      negativeQuantityCount,
      cancellationInvoiceCount,
      nullCustomerRowCount,
      emptyDescriptionRowCount,
    },
  };
}

async function batchInsertCustomers(client, customersMap) {
  const entries = [...customersMap.entries()];
  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    const slice = entries.slice(i, i + BATCH_SIZE);
    await client.query(
      `INSERT INTO public.historical_customers (customer_id, country)
       SELECT * FROM UNNEST($1::varchar[], $2::varchar[])
       ON CONFLICT (customer_id) DO NOTHING;`,
      [slice.map(([id]) => id), slice.map(([, country]) => country)]
    );
  }
}

async function batchInsertProducts(client, productsMap) {
  const entries = [...productsMap.entries()];
  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    const slice = entries.slice(i, i + BATCH_SIZE);
    await client.query(
      `INSERT INTO public.historical_products (stock_code, description)
       SELECT * FROM UNNEST($1::varchar[], $2::text[])
       ON CONFLICT (stock_code) DO NOTHING;`,
      [slice.map(([code]) => code), slice.map(([, desc]) => desc)]
    );
  }
}

async function batchInsertInvoices(client, invoicesMap) {
  const entries = [...invoicesMap.entries()];
  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    const slice = entries.slice(i, i + BATCH_SIZE);
    await client.query(
      `INSERT INTO public.historical_invoices (invoice_no, invoice_date, customer_id, country)
       SELECT * FROM UNNEST($1::varchar[], $2::timestamp[], $3::varchar[], $4::varchar[])
       ON CONFLICT (invoice_no) DO NOTHING;`,
      [
        slice.map(([no]) => no),
        slice.map(([, v]) => v.invoiceDate),
        slice.map(([, v]) => v.customerId),
        slice.map(([, v]) => v.country),
      ]
    );
  }
}

async function batchInsertItems(client, items) {
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const slice = items.slice(i, i + BATCH_SIZE);
    await client.query(
      `INSERT INTO public.historical_invoice_items (invoice_no, stock_code, quantity, unit_price)
       SELECT * FROM UNNEST($1::varchar[], $2::varchar[], $3::integer[], $4::numeric(12,2)[]);`,
      [
        slice.map((r) => r.invoiceNo),
        slice.map((r) => r.stockCode),
        slice.map((r) => r.quantity),
        slice.map((r) => r.unitPrice),
      ]
    );
  }
}

export async function importHistoricalDataset({
  csvPath = DEFAULT_CSV_PATH,
  confirm = false,
  production = false,
  connectionString = undefined,
  client: suppliedClient = null,
  injectFailureAfter = null,
} = {}) {
  if (!confirm) {
    throw new Error("Refusing historical import: explicit confirmation (--confirm-import / confirm: true) is required.");
  }

  let client = suppliedClient;
  let ownsClient = false;

  if (!client) {
    if (production) {
      if (process.env.TBIMS_CONFIRM_PRODUCTION_IMPORT !== "YES") {
        throw new Error(
          "Refusing production historical import: TBIMS_CONFIRM_PRODUCTION_IMPORT=YES must be set explicitly."
        );
      }
      const targetUrl = connectionString || process.env.DATABASE_URL;
      validateProductionDatabaseConfig(targetUrl);
      client = new Client({ connectionString: targetUrl, ssl: { rejectUnauthorized: true } });
    } else {
      const testUrl = connectionString ?? process.env.TEST_DATABASE_URL;
      validateTestDatabaseConfig({ ...process.env, TEST_DATABASE_URL: testUrl });
      client = new Client({ connectionString: testUrl });
    }
    await client.connect();
    ownsClient = true;
    if (production) {
      const identityRes = await client.query("SELECT current_database() AS db;");
      if (identityRes.rows[0]?.db !== PRODUCTION_DATABASE_NAME) {
        throw new Error(`Refusing production import: connected database does not match "${PRODUCTION_DATABASE_NAME}".`);
      }
    }
  }

  try {
    const parsed = await parseHistoricalDataset(csvPath);

    await client.query("BEGIN;");
    const existingRes = await client.query(`
      SELECT
        (SELECT COUNT(*)::int FROM public.historical_customers) AS historical_customers,
        (SELECT COUNT(*)::int FROM public.historical_products) AS historical_products,
        (SELECT COUNT(*)::int FROM public.historical_invoices) AS historical_invoices,
        (SELECT COUNT(*)::int FROM public.historical_invoice_items) AS historical_invoice_items;
    `);
    const existing = existingRes.rows[0];

    if (
      existing.historical_invoice_items > 0 ||
      existing.historical_invoices > 0 ||
      existing.historical_products > 0 ||
      existing.historical_customers > 0
    ) {
      await client.query("ROLLBACK;");
      return {
        ok: true,
        skipped: true,
        reason: "EXISTING_HISTORICAL_DATA",
        existingCounts: existing,
        sourceStats: parsed.stats,
      };
    }

    await batchInsertCustomers(client, parsed.customers);
    if (injectFailureAfter === "customers") throw new Error("Injected failure after customers.");

    await batchInsertProducts(client, parsed.products);
    if (injectFailureAfter === "products") throw new Error("Injected failure after products.");

    await batchInsertInvoices(client, parsed.invoices);
    if (injectFailureAfter === "invoices") throw new Error("Injected failure after invoices.");

    await batchInsertItems(client, parsed.items);
    if (injectFailureAfter === "items") throw new Error("Injected failure after items.");

    const finalRes = await client.query(`
      SELECT
        (SELECT COUNT(*)::int FROM public.historical_customers) AS historical_customers,
        (SELECT COUNT(*)::int FROM public.historical_products) AS historical_products,
        (SELECT COUNT(*)::int FROM public.historical_invoices) AS historical_invoices,
        (SELECT COUNT(*)::int FROM public.historical_invoice_items) AS historical_invoice_items;
    `);

    await client.query("COMMIT;");
    return {
      ok: true,
      skipped: false,
      importedCounts: finalRes.rows[0],
      sourceStats: parsed.stats,
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK;");
    } catch {
      // Preserve original error
    }
    throw error;
  } finally {
    if (ownsClient && client) {
      await client.end();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  loadEnv({ path: path.resolve(__dirname, "../.env") });
  const args = new Set(process.argv.slice(2));
  const confirm = args.has("--confirm-import");
  const production = args.has("--production");

  importHistoricalDataset({ confirm, production })
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((error) => {
      console.error(error?.message || "Historical import failed.");
      process.exit(1);
    });
}
