import pool from "../src/engines/dbms/pool.js";

async function inspect() {
  try {
    const dbRes = await pool.query("SELECT current_database() AS db, current_schema() AS schema, current_user AS usr;");
    console.log("=== DATABASE INFO ===");
    console.log(JSON.stringify(dbRes.rows[0], null, 2));

    const tablesRes = await pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name;"
    );
    const tableNames = tablesRes.rows.map((r) => r.table_name);
    console.log("\n=== PUBLIC TABLES ===");
    console.log(tableNames);

    console.log("\n=== TABLE DETAILS & COUNTS ===");
    for (const t of tableNames) {
      const colRes = await pool.query(
        "SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position;",
        [t]
      );
      const countRes = await pool.query(`SELECT count(*)::int AS count FROM "${t}"`);
      console.log(`\nTable: "${t}" | Rows: ${countRes.rows[0].count}`);
      console.log("Columns:", colRes.rows.map((c) => `${c.column_name} (${c.data_type}${c.is_nullable === "NO" ? ", NOT NULL" : ""})`).join(", "));
    }

    // Retrieve sample products & inventory
    console.log("\n=== SAMPLE PRODUCTS (FIRST 5) ===");
    const prodRes = await pool.query("SELECT * FROM products ORDER BY product_id LIMIT 5;");
    console.log(JSON.stringify(prodRes.rows, null, 2));

    console.log("\n=== SAMPLE INVENTORY (FIRST 5) ===");
    const invRes = await pool.query("SELECT * FROM inventory ORDER BY product_id LIMIT 5;");
    console.log(JSON.stringify(invRes.rows, null, 2));

    // Join products & inventory
    console.log("\n=== JOINED PRODUCTS + INVENTORY (FIRST 5) ===");
    const joinedRes = await pool.query(`
      SELECT p.product_id, p.stock_code, p.description, p.unit_price, 
             COALESCE(i.available_qty, 0) AS available_qty,
             COALESCE(i.reserved_qty, 0) AS reserved_qty,
             (COALESCE(i.available_qty, 0) + COALESCE(i.reserved_qty, 0)) AS on_hand
      FROM products p
      LEFT JOIN inventory i ON p.product_id = i.product_id
      ORDER BY p.product_id
      LIMIT 5;
    `);
    console.log(JSON.stringify(joinedRes.rows, null, 2));

    await pool.end();
  } catch (err) {
    console.error("INSPECTION FAILED:", err);
    process.exit(1);
  }
}

inspect();
