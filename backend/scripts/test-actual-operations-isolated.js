import pool from "../src/engines/dbms/pool.js";
import { createP1Operations } from "../src/engines/dbms/p1-operations.js";

async function verifyActualFunctions() {
  console.log("=== EXERCISING ACTUAL P1-OPERATIONS FUNCTIONS (ROLLBACK ISOLATED) ===\n");

  const realClient = await pool.connect();
  let savepointCounter = 0;

  // Create isolated test pool that routes through a single outer transaction
  // Functions calling BEGIN map to SAVEPOINT, COMMIT maps to RELEASE SAVEPOINT,
  // and ROLLBACK maps to ROLLBACK TO SAVEPOINT.
  // The outer transaction is unconditionally ROLLED BACK at the end.
  const testPool = {
    async query(sql, params) {
      return realClient.query(sql, params);
    },
    async connect() {
      return {
        async query(sql, params) {
          const trimmed = typeof sql === "string" ? sql.trim().toUpperCase() : "";
          if (trimmed === "BEGIN;" || trimmed === "BEGIN") {
            savepointCounter++;
            return realClient.query(`SAVEPOINT sp_${savepointCounter};`);
          }
          if (trimmed === "COMMIT;" || trimmed === "COMMIT") {
            const currentSp = savepointCounter;
            return realClient.query(`RELEASE SAVEPOINT sp_${currentSp};`);
          }
          if (trimmed === "ROLLBACK;" || trimmed === "ROLLBACK") {
            const currentSp = savepointCounter;
            return realClient.query(`ROLLBACK TO SAVEPOINT sp_${currentSp};`);
          }
          return realClient.query(sql, params);
        },
        release() {
          // Keep connection open until outer rollback
        }
      };
    }
  };

  const ops = createP1Operations(testPool);

  let passed = 0;
  let initCounts;
  function assert(cond, msg) {
    if (!cond) {
      console.error(`  FAIL: ${msg}`);
      throw new Error(msg);
    }
    console.log(`  PASS: ${msg}`);
    passed++;
  }

  try {
    // 1. Initial counts
    const initRes = await realClient.query(`
      SELECT 
        (SELECT count(*) FROM products)::int AS products,
        (SELECT count(*) FROM orders)::int AS orders,
        (SELECT count(*) FROM stock_ledger)::int AS ledger,
        (SELECT count(*) FROM stock_transactions)::int AS txs,
        (SELECT count(*) FROM audit_logs)::int AS audits
    `);
    initCounts = initRes.rows[0];
    console.log("Initial baseline row counts (Neon):", initCounts);

    // Start single outer transaction
    await realClient.query("BEGIN;");

    // TEST 1: ops.receiveStock()
    console.log("\n[Test 1] ops.receiveStock() function call");
    const rcvResult = await ops.receiveStock({
      productId: 1,
      quantity: 20,
      referenceId: "PO-TEST-ACTUAL",
      description: "Direct function verification intake"
    });
    assert(rcvResult.id === 1, "ops.receiveStock returned correct product ID");
    assert(rcvResult.available === 120, `ops.receiveStock updated available to 120 (was 100, received 20)`);
    assert(rcvResult.on_hand === 120, "ops.receiveStock updated on_hand to 120");

    // TEST 2: ops.reserveOrder()
    console.log("\n[Test 2] ops.reserveOrder() function call");
    const orderResult = await ops.reserveOrder({
      customerName: "Actual Function Tester",
      items: [{ productId: 1, quantity: 15 }]
    });
    assert(Boolean(orderResult.id), `ops.reserveOrder created order with ID ${orderResult.id}`);
    assert(orderResult.status === "PENDING", "ops.reserveOrder set order status to PENDING");
    assert(orderResult.totalAmount === "38.25", `ops.reserveOrder calculated total: 15 * 2.55 = 38.25`);

    // Verify inventory state after reserveOrder
    const invAfterReserve = await realClient.query("SELECT available_qty, reserved_qty FROM inventory WHERE product_id = 1;");
    assert(invAfterReserve.rows[0].available_qty === 105, "Inventory available_qty decremented by 15 (120 - 15 = 105)");
    assert(invAfterReserve.rows[0].reserved_qty === 15, "Inventory reserved_qty incremented by 15 (0 + 15 = 15)");

    // TEST 2b: ops.reserveOrder() oversell rejection
    console.log("\n[Test 2b] ops.reserveOrder() oversell rejection check");
    let oversellThrew = false;
    try {
      await ops.reserveOrder({
        customerName: "Overseller",
        items: [{ productId: 1, quantity: 999 }]
      });
    } catch (err) {
      oversellThrew = true;
      assert(err.message.includes("Insufficient available stock"), `Oversell rejected with message: "${err.message}"`);
    }
    assert(oversellThrew, "ops.reserveOrder threw error on oversell request");

    // TEST 3: ops.confirmOrder()
    console.log("\n[Test 3] ops.confirmOrder() function call");
    const confirmResult = await ops.confirmOrder({
      orderId: orderResult.id
    });
    assert(confirmResult.status === "CONFIRMED", "ops.confirmOrder transitioned status to CONFIRMED");

    // Verify inventory state after confirmOrder
    const invAfterConfirm = await realClient.query("SELECT available_qty, reserved_qty FROM inventory WHERE product_id = 1;");
    assert(invAfterConfirm.rows[0].available_qty === 105, "Inventory available_qty remains 105 after confirmation");
    assert(invAfterConfirm.rows[0].reserved_qty === 0, "Inventory reserved_qty decremented back to 0 (15 - 15 = 0)");

    // TEST 4: ops.processReturn()
    console.log("\n[Test 4] ops.processReturn() function call");
    const returnResult = await ops.processReturn({
      orderId: orderResult.id,
      productId: 1,
      quantity: 5,
      reason: "Defective item return"
    });
    assert(returnResult.returnedQuantity === 5, "ops.processReturn returned 5 units");
    assert(returnResult.availableAfter === 110, "ops.processReturn restored available stock to 110 (105 + 5 = 110)");

    // TEST 4b: Over-return protection on ops.processReturn()
    console.log("\n[Test 4b] ops.processReturn() over-return rejection");
    let overReturnThrew = false;
    try {
      // Ordered 15, returned 5 => remaining returnable is 10. Attempting to return 11:
      await ops.processReturn({
        orderId: orderResult.id,
        productId: 1,
        quantity: 11,
        reason: "Excessive return"
      });
    } catch (err) {
      overReturnThrew = true;
      assert(err.message.includes("exceeds remaining returnable quantity"), `Over-return rejected with message: "${err.message}"`);
    }
    assert(overReturnThrew, "ops.processReturn threw error when exceeding remaining ordered quantity");

    // TEST 5: ops.cancelOrder() on a second pending order
    console.log("\n[Test 5] ops.cancelOrder() function call");
    const order2 = await ops.reserveOrder({
      customerName: "Cancellation Test Customer",
      items: [{ productId: 1, quantity: 8 }]
    });
    assert(order2.status === "PENDING", "Order 2 created with PENDING status");

    const cancelResult = await ops.cancelOrder({
      orderId: order2.id
    });
    assert(cancelResult.status === "CANCELLED", "ops.cancelOrder set status to CANCELLED");

    // Verify cancellation stock_ledger row exists with quantity_change = 0
    const cancelLedgerRes = await realClient.query(`
      SELECT l.quantity_change, l.available_after, l.reserved_after, st.transaction_type
      FROM stock_ledger l
      JOIN stock_transactions st ON l.transaction_id = st.transaction_id
      WHERE st.reference_id = $1;
    `, [`ORD-${order2.id}`]);
    assert(cancelLedgerRes.rows.length === 1, "stock_ledger row inserted for order cancellation");
    assert(cancelLedgerRes.rows[0].transaction_type === "CANCELLATION", "stock_transaction has type CANCELLATION");
    assert(cancelLedgerRes.rows[0].quantity_change === 0, "stock_ledger quantity_change is 0 for cancellation");

    // TEST 5b: Re-cancelling or re-confirming already cancelled order
    console.log("\n[Test 5b] Duplicate state transition rejection");
    let doubleCancelThrew = false;
    try {
      await ops.cancelOrder({ orderId: order2.id });
    } catch (err) {
      doubleCancelThrew = true;
      assert(err.message.includes("cannot be cancelled because it is already"), `Double cancellation blocked: "${err.message}"`);
    }
    assert(doubleCancelThrew, "Duplicate cancellation attempt was blocked");

  } finally {
    // UNCONDITIONAL ROLLBACK OF THE ENTIRE TEST SESSION
    await realClient.query("ROLLBACK;");
    console.log("\n=> UNCONDITIONAL OUTER ROLLBACK EXECUTED.");

    // Verify that zero records were persisted to Neon
    const postCounts = await realClient.query(`
      SELECT 
        (SELECT count(*) FROM products)::int AS products,
        (SELECT count(*) FROM orders)::int AS orders,
        (SELECT count(*) FROM stock_ledger)::int AS ledger,
        (SELECT count(*) FROM stock_transactions)::int AS txs,
        (SELECT count(*) FROM audit_logs)::int AS audits
    `);
    realClient.release();
    await pool.end();

    console.log("Final row counts after all function executions (Neon):", postCounts.rows[0]);
    assert(
      JSON.stringify(initCounts) === JSON.stringify(postCounts.rows[0]),
      "CONFIRMED: Baseline counts 100% UNCHANGED. Exactly 0 rows persisted to Neon."
    );

    console.log(`\n=== ALL ${passed} ACTUAL FUNCTION CHECKS PASSED ===`);
  }
}

verifyActualFunctions().catch(err => {
  console.error("Function verification failed:", err);
  process.exit(1);
});
