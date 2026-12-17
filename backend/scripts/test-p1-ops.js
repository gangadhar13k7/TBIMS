import pool from "../src/engines/dbms/pool.js";
import { createP1Operations } from "../src/engines/dbms/p1-operations.js";

async function testApi() {
  const p1 = createP1Operations(pool);

  console.log("=== CHECK HEALTH ===");
  const health = await p1.checkHealth();
  console.log(health);

  console.log("\n=== DASHBOARD KPIS ===");
  const kpis = await p1.getDashboardKpis();
  console.log(kpis);

  console.log("\n=== LIST PRODUCTS (FIRST 5) ===");
  const products = await p1.listProducts({ limit: 5 });
  console.log(products);

  console.log("\n=== LIST STOCK LEDGER (FIRST 5) ===");
  const ledger = await p1.listStockLedger({ limit: 5 });
  console.log(ledger);

  await pool.end();
}

testApi();
