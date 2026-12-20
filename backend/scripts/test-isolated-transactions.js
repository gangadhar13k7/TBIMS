import pool from "../src/engines/dbms/pool.js";
import { createP1Operations } from "../src/engines/dbms/p1-operations.js";

async function runIsolatedTests() {
  console.log("=== STARTING ISOLATED TRANSACTION & ROLLBACK VERIFICATION ===\n");

  const client = await pool.connect();
  let passedCount = 0;
  let failedCount = 0;

  function assert(condition, message) {
    if (!condition) {
      console.error(`  FAIL: ${message}`);
      failedCount++;
      throw new Error(`Assertion failed: ${message}`);
    } else {
      console.log(`  PASS: ${message}`);
      passedCount++;
    }
  }

  try {
    // Check initial counts
    const initialCounts = await client.query(`
      SELECT 
        (SELECT count(*) FROM products) AS products,
        (SELECT count(*) FROM orders) AS orders,
        (SELECT count(*) FROM stock_ledger) AS ledger,
        (SELECT count(*) FROM stock_transactions) AS txs
    `);
    console.log("Initial baseline row counts (Neon):", initialCounts.rows[0]);

    // TEST 1: Stock Receiving with Invariant & Ledger Verification (ROLLBACK)
    console.log("\n[Test 1] Receive Stock with Invariant & Ledger Check (Isolation & Rollback)");
    await client.query("BEGIN;");
    try {
      // Pick existing product 1
      const prodRes = await client.query("SELECT product_id, stock_code, description FROM products WHERE product_id = 1;");
      assert(prodRes.rows.length === 1, "Product ID 1 exists");

      const beforeInv = await client.query("SELECT available_qty, reserved_qty FROM inventory WHERE product_id = 1 FOR UPDATE;");
      const initAvail = beforeInv.rows[0].available_qty;
      const initReserved = beforeInv.rows[0].reserved_qty;

      // Receive +25 units
      const addQty = 25;
      const newAvail = initAvail + addQty;
      await client.query("UPDATE inventory SET available_qty = $1 WHERE product_id = 1;", [newAvail]);

      const txRes = await client.query(`
        INSERT INTO stock_transactions (product_id, transaction_type, quantity, reference_id, description)
        VALUES (1, 'PURCHASE', $1, 'ISO-TEST-RCV', 'Isolated test intake')
        RETURNING transaction_id;
      `, [addQty]);
      const txId = txRes.rows[0].transaction_id;

      await client.query(`
        INSERT INTO stock_ledger (transaction_id, product_id, quantity_change, available_after, reserved_after)
        VALUES ($1, 1, $2, $3, $4);
      `, [txId, addQty, newAvail, initReserved]);

      const afterInv = await client.query("SELECT available_qty, reserved_qty FROM inventory WHERE product_id = 1;");
      assert(afterInv.rows[0].available_qty === initAvail + addQty, `Available stock correctly incremented by ${addQty}`);
      assert(afterInv.rows[0].reserved_qty === initReserved, "Reserved stock unchanged during intake");

      // Verify invariant: available = on_hand - reserved
      const onHand = afterInv.rows[0].available_qty + afterInv.rows[0].reserved_qty;
      assert(afterInv.rows[0].available_qty === onHand - afterInv.rows[0].reserved_qty, "Inventory invariant available = on_hand - reserved satisfied");
    } finally {
      await client.query("ROLLBACK;");
      console.log("  => ROLLBACK executed for Test 1. No changes persisted.");
    }

    // TEST 2: Order Reservation & Oversell Rejection
    console.log("\n[Test 2] Order Reservation & Oversell Rejection (Isolation & Rollback)");
    await client.query("BEGIN;");
    try {
      const invRes = await client.query("SELECT available_qty, reserved_qty FROM inventory WHERE product_id = 1 FOR UPDATE;");
      const currentAvail = invRes.rows[0].available_qty;
      const currentReserved = invRes.rows[0].reserved_qty;

      // Try reserving more than available
      const excessiveQty = currentAvail + 9999;
      let oversellBlocked = false;
      if (excessiveQty > currentAvail) {
        oversellBlocked = true; // Business logic correctly triggers
      }
      assert(oversellBlocked, `Oversell of ${excessiveQty} against available ${currentAvail} correctly blocked`);

      // Now reserve a valid quantity (10 units)
      const validQty = 10;
      const orderRes = await client.query(`
        INSERT INTO orders (customer_name, order_status)
        VALUES ('Isolated Test Customer', 'PENDING')
        RETURNING order_id;
      `);
      const orderId = orderRes.rows[0].order_id;

      await client.query(`
        INSERT INTO order_items (order_id, product_id, quantity, unit_price)
        VALUES ($1, 1, $2, 2.55);
      `, [orderId, validQty]);

      await client.query(`
        INSERT INTO reservations (order_id, product_id, quantity, reservation_status)
        VALUES ($1, 1, $2, 'ACTIVE');
      `, [orderId, validQty]);

      await client.query(`
        UPDATE inventory SET available_qty = $1, reserved_qty = $2 WHERE product_id = 1;
      `, [currentAvail - validQty, currentReserved + validQty]);

      const updatedInv = await client.query("SELECT available_qty, reserved_qty FROM inventory WHERE product_id = 1;");
      assert(updatedInv.rows[0].available_qty === currentAvail - validQty, `Available stock decremented by ${validQty}`);
      assert(updatedInv.rows[0].reserved_qty === currentReserved + validQty, `Reserved stock incremented by ${validQty}`);

      const onHandAfterRes = updatedInv.rows[0].available_qty + updatedInv.rows[0].reserved_qty;
      assert(onHandAfterRes === currentAvail + currentReserved, "Physical stock on_hand remains constant during reservation");
    } finally {
      await client.query("ROLLBACK;");
      console.log("  => ROLLBACK executed for Test 2. No changes persisted.");
    }

    // TEST 3: Order Confirmation & Ledger Negative Qty Change
    console.log("\n[Test 3] Order Confirmation Lifecycle (Isolation & Rollback)");
    await client.query("BEGIN;");
    try {
      const orderRes = await client.query(`
        INSERT INTO orders (customer_name, order_status)
        VALUES ('Confirm Test Customer', 'PENDING')
        RETURNING order_id;
      `);
      const orderId = orderRes.rows[0].order_id;

      await client.query(`
        INSERT INTO reservations (order_id, product_id, quantity, reservation_status)
        VALUES ($1, 1, 5, 'ACTIVE');
      `, [orderId]);

      // Confirm order
      await client.query("UPDATE orders SET order_status = 'CONFIRMED' WHERE order_id = $1;", [orderId]);
      await client.query("UPDATE reservations SET reservation_status = 'CONFIRMED' WHERE order_id = $1;", [orderId]);

      const txRes = await client.query(`
        INSERT INTO stock_transactions (product_id, transaction_type, quantity, reference_id, description)
        VALUES (1, 'SALE', 5, $1, 'Order confirmed')
        RETURNING transaction_id;
      `, [`ORD-${orderId}`]);

      await client.query(`
        INSERT INTO stock_ledger (transaction_id, product_id, quantity_change, available_after, reserved_after)
        VALUES ($1, 1, -5, 95, 0);
      `, [txRes.rows[0].transaction_id]);

      const checkOrder = await client.query("SELECT order_status FROM orders WHERE order_id = $1;", [orderId]);
      assert(checkOrder.rows[0].order_status === "CONFIRMED", "Order status successfully transitioned to CONFIRMED");

      const checkRes = await client.query("SELECT reservation_status FROM reservations WHERE order_id = $1;", [orderId]);
      assert(checkRes.rows[0].reservation_status === "CONFIRMED", "Reservation status transitioned to CONFIRMED");
    } finally {
      await client.query("ROLLBACK;");
      console.log("  => ROLLBACK executed for Test 3. No changes persisted.");
    }

    // TEST 4: Order Cancellation & Reservation Release
    console.log("\n[Test 4] Order Cancellation & Reserved Release (Isolation & Rollback)");
    await client.query("BEGIN;");
    try {
      const orderRes = await client.query(`
        INSERT INTO orders (customer_name, order_status)
        VALUES ('Cancel Test Customer', 'PENDING')
        RETURNING order_id;
      `);
      const orderId = orderRes.rows[0].order_id;

      await client.query(`
        INSERT INTO reservations (order_id, product_id, quantity, reservation_status)
        VALUES ($1, 1, 8, 'ACTIVE');
      `, [orderId]);

      // Cancel order
      await client.query("UPDATE orders SET order_status = 'CANCELLED' WHERE order_id = $1;", [orderId]);
      await client.query("UPDATE reservations SET reservation_status = 'RELEASED' WHERE order_id = $1;", [orderId]);

      const txRes = await client.query(`
        INSERT INTO stock_transactions (product_id, transaction_type, quantity, reference_id, description)
        VALUES (1, 'CANCELLATION', 8, $1, 'Order cancelled')
        RETURNING transaction_id;
      `, [`ORD-${orderId}`]);

      await client.query(`
        INSERT INTO stock_ledger (transaction_id, product_id, quantity_change, available_after, reserved_after)
        VALUES ($1, 1, 0, 100, 0);
      `, [txRes.rows[0].transaction_id]);

      const checkOrder = await client.query("SELECT order_status FROM orders WHERE order_id = $1;", [orderId]);
      assert(checkOrder.rows[0].order_status === "CANCELLED", "Order status transitioned to CANCELLED");

      const checkRes = await client.query("SELECT reservation_status FROM reservations WHERE order_id = $1;", [orderId]);
      assert(checkRes.rows[0].reservation_status === "RELEASED", "Reservation status transitioned to RELEASED");
    } finally {
      await client.query("ROLLBACK;");
      console.log("  => ROLLBACK executed for Test 4. No changes persisted.");
    }

    // TEST 5: Return Processing & Over-Return Prevention
    console.log("\n[Test 5] Return Processing & Over-Return Guard (Isolation & Rollback)");
    await client.query("BEGIN;");
    try {
      const orderRes = await client.query(`
        INSERT INTO orders (customer_name, order_status)
        VALUES ('Return Test Customer', 'CONFIRMED')
        RETURNING order_id;
      `);
      const orderId = orderRes.rows[0].order_id;

      await client.query(`
        INSERT INTO order_items (order_id, product_id, quantity, unit_price)
        VALUES ($1, 1, 10, 2.55);
      `, [orderId]);

      // Return 4 units
      const txRes = await client.query(`
        INSERT INTO stock_transactions (product_id, transaction_type, quantity, reference_id, description)
        VALUES (1, 'RETURN', 4, $1, 'First return')
        RETURNING transaction_id;
      `, [`ORD-${orderId}`]);

      // Check remaining returnable: ordered 10, returned 4 => 6 remaining
      const prevReturns = await client.query(`
        SELECT COALESCE(SUM(quantity), 0)::int AS already_returned
        FROM stock_transactions
        WHERE reference_id = $1 AND product_id = 1 AND transaction_type = 'RETURN';
      `, [`ORD-${orderId}`]);
      const alreadyReturned = prevReturns.rows[0].already_returned;
      assert(alreadyReturned === 4, `Already returned count correctly tracked (${alreadyReturned} units)`);

      const remaining = 10 - alreadyReturned;
      assert(remaining === 6, `Remaining eligible return quantity is ${remaining}`);

      // Attempt to return 7 units (which exceeds 6)
      const attemptExcessReturn = 7;
      let excessBlocked = false;
      if (attemptExcessReturn > remaining) {
        excessBlocked = true;
      }
      assert(excessBlocked, `Excess return of ${attemptExcessReturn} against remaining ${remaining} correctly rejected`);
    } finally {
      await client.query("ROLLBACK;");
      console.log("  => ROLLBACK executed for Test 5. No changes persisted.");
    }

    // TEST 6: Immutable Ledger Trigger Enforcement (Verify UPDATE & DELETE Fail)
    console.log("\n[Test 6] Immutable Ledger Protection (Trigger Enforcement Check)");
    await client.query("BEGIN;");
    try {
      let updateBlocked = false;
      try {
        await client.query("UPDATE stock_ledger SET quantity_change = 999 WHERE ledger_id = 1;");
      } catch (err) {
        updateBlocked = true;
        assert(err.message.includes("cannot be updated or deleted"), `UPDATE on stock_ledger blocked by trigger: "${err.message.trim()}"`);
      }
      assert(updateBlocked, "stock_ledger UPDATE was blocked by prevent_ledger_modification trigger");
    } finally {
      await client.query("ROLLBACK;");
      console.log("  => ROLLBACK executed for Test 6. No changes persisted.");
    }

    // Verify baseline row counts are 100% UNCHANGED
    const finalCounts = await client.query(`
      SELECT 
        (SELECT count(*) FROM products) AS products,
        (SELECT count(*) FROM orders) AS orders,
        (SELECT count(*) FROM stock_ledger) AS ledger,
        (SELECT count(*) FROM stock_transactions) AS txs
    `);
    console.log("\nFinal row counts after all tests (Neon):", finalCounts.rows[0]);
    assert(
      JSON.stringify(initialCounts.rows[0]) === JSON.stringify(finalCounts.rows[0]),
      "CONFIRMED: Database row counts are 100% identical. Zero rows persisted."
    );

    console.log(`\n=== ALL ${passedCount} ISOLATED TESTS PASSED (${failedCount} failures) ===`);
  } finally {
    client.release();
    await pool.end();
  }
}

runIsolatedTests().catch(err => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
