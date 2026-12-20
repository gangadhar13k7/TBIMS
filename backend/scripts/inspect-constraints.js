import pool from "../src/engines/dbms/pool.js";

async function inspect() {
  try {
    // 1. Constraints
    const consRes = await pool.query(`
      SELECT 
        conrelid::regclass AS table_name,
        conname AS constraint_name,
        contype,
        pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c
      JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = 'public'
      ORDER BY table_name, contype;
    `);
    console.log("=== DATABASE CONSTRAINTS ===");
    for (const row of consRes.rows) {
      console.log(`${row.table_name} | ${row.constraint_name} (${row.contype}): ${row.definition}`);
    }

    // 2. Triggers
    const trigRes = await pool.query(`
      SELECT 
        event_object_table AS table_name,
        trigger_name,
        event_manipulation AS event,
        action_statement,
        action_timing
      FROM information_schema.triggers
      WHERE trigger_schema = 'public'
      ORDER BY event_object_table;
    `);
    console.log("\n=== DATABASE TRIGGERS ===");
    for (const row of trigRes.rows) {
      console.log(`${row.table_name} | ${row.trigger_name} (${row.action_timing} ${row.event}): ${row.action_statement}`);
    }

    await pool.end();
  } catch (err) {
    console.error("Inspection error:", err);
    process.exit(1);
  }
}

inspect();
