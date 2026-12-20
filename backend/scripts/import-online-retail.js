import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import pool, { closeDatabasePool } from "../src/engines/dbms/pool.js";

const csvPath = fileURLToPath(
  new URL("../../dataset/online_retail_staging.csv", import.meta.url),
);

function parseCsvLine(line) {
  const fields = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') { inQuotes = false; }
      else { cur += ch; }
    } else if (ch === '"') { inQuotes = true; }
    else if (ch === ",") { fields.push(cur); cur = ""; }
    else { cur += ch; }
  }
  fields.push(cur);
  return fields;
}

const rl = createInterface({ input: createReadStream(csvPath, "utf8"), crlfDelay: Infinity });
let isHeader = true;
const map = new Map();
for await (const line of rl) {
  if (isHeader) { isHeader = false; continue; }
  if (!line) continue;
  const [, stockCodeRaw, descRaw, , , unitPriceRaw] = parseCsvLine(line);
  const stockCode = (stockCodeRaw || "").trim();
  if (!stockCode) continue;
  const desc = (descRaw || "").trim();
  const price = Number(unitPriceRaw);
  const validPrice = Number.isFinite(price) && price >= 0 ? Number(price.toFixed(2)) : 0;
  const existing = map.get(stockCode);
  if (!existing) {
    map.set(stockCode, { stock_code: stockCode, description: desc || null, unit_price: validPrice });
  } else {
    if (!existing.description && desc) existing.description = desc;
    if (existing.unit_price === 0 && validPrice > 0) existing.unit_price = validPrice;
  }
}

const items = [...map.values()];
const client = await pool.connect();
try {
  await client.query("BEGIN");
  const pRes = await client.query(
    `INSERT INTO products (stock_code, description, unit_price)
     SELECT * FROM UNNEST($1::varchar[], $2::text[], $3::numeric[])
     ON CONFLICT (stock_code) DO NOTHING RETURNING product_id`,
    [items.map((x) => x.stock_code), items.map((x) => x.description), items.map((x) => x.unit_price)]
  );
  const iRes = await client.query(
    `INSERT INTO inventory (product_id, available_qty, reserved_qty)
     SELECT p.product_id, 0, 0 FROM products p
     LEFT JOIN inventory i ON i.product_id = p.product_id
     WHERE i.product_id IS NULL ON CONFLICT (product_id) DO NOTHING RETURNING product_id`
  );
  await client.query("COMMIT");
  console.log(`Imported products: ${pRes.rowCount}, inventory rows: ${iRes.rowCount}`);
} catch (err) {
  await client.query("ROLLBACK");
  throw err;
} finally {
  client.release();
  await closeDatabasePool();
}
