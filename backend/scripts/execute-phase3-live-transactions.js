import pool from "../src/engines/dbms/pool.js";

const API_BASE = "http://127.0.0.1:4000/api";
const AUTH_HEADER = {
  Authorization: "Bearer demo-bearer-token-admin",
  "Content-Type": "application/json",
};

async function executePhase3() {
  console.log("=================================================================");
  console.log("       TBIMS — PHASE 3: LIVE TRANSACTION EXECUTION SEQUENCE       ");
  console.log("=================================================================\n");

  // -------------------------------------------------------------
  // RULE 1: Recheck Product 1 immediately before write
  // -------------------------------------------------------------
  console.log("[Rule 1 Check] Rechecking Product ID 1 baseline inventory in Neon...");
  const preCheck = await pool.query(`
    SELECT p.product_id, p.stock_code, p.description, p.unit_price, 
           i.available_qty, i.reserved_qty, (i.available_qty + i.reserved_qty) AS on_hand
    FROM products p
    JOIN inventory i ON p.product_id = i.product_id
    WHERE p.product_id = 1;
  `);

  if (preCheck.rows.length === 0) {
    throw new Error("CRITICAL: Product ID 1 not found in Neon database!");
  }

  const p1 = preCheck.rows[0];
  console.log("Immediate pre-write state:", {
    productId: p1.product_id,
    sku: p1.stock_code,
    name: p1.description,
    available: p1.available_qty,
    reserved: p1.reserved_qty,
    on_hand: p1.on_hand,
  });

  if (p1.available_qty !== 100 || p1.reserved_qty !== 0) {
    throw new Error(`ABORT: Baseline quantities differ from approved baseline! Expected Available=100, Reserved=0. Found Available=${p1.available_qty}, Reserved=${p1.reserved_qty}`);
  }
  console.log("Baseline inventory confirmed: EXACTLY 100 available, 0 reserved.\n");

  const results = {
    steps: [],
    createdOrders: [],
    transactionReferences: [],
  };

  // -------------------------------------------------------------
  // STEP 1: Receive 2 units using reference PO-PHASE3-001
  // -------------------------------------------------------------
  console.log("-----------------------------------------------------------------");
  console.log("STEP 1: Execute Receive Stock (+2 units)");
  console.log("Endpoint: POST /api/inventory/receive");
  const step1Payload = {
    productId: 1,
    quantity: 2,
    referenceId: "PO-PHASE3-001",
    description: "[Phase 3] Intake 2 units",
  };
  console.log("Request Payload:", JSON.stringify(step1Payload));

  const res1 = await fetch(`${API_BASE}/inventory/receive`, {
    method: "POST",
    headers: AUTH_HEADER,
    body: JSON.stringify(step1Payload),
  });
  const data1 = await res1.json();
  console.log(`HTTP ${res1.status} Response:`, JSON.stringify(data1));

  if (!res1.ok || !data1.ok) {
    throw new Error(`Step 1 FAILED with status ${res1.status}: ${JSON.stringify(data1)}`);
  }
  if (data1.product?.available !== 102 || data1.product?.on_hand !== 102) {
    throw new Error(`Step 1 quantity mismatch: Expected available=102, on_hand=102. Got ${JSON.stringify(data1.product)}`);
  }
  console.log("Step 1 SUCCESS: 2 units received. Available=102, Reserved=0, On-hand=102.\n");
  results.steps.push({ step: 1, operation: "receiveStock", status: res1.status, data: data1 });
  results.transactionReferences.push("PO-PHASE3-001");

  // -------------------------------------------------------------
  // STEP 2: Reserve 1 unit for Phase 3 test customer
  // -------------------------------------------------------------
  console.log("-----------------------------------------------------------------");
  console.log("STEP 2: Reserve Order (1 unit)");
  console.log("Endpoint: POST /api/orders");
  const step2Payload = {
    customerName: "Phase 3 Test Customer",
    items: [{ productId: 1, quantity: 1 }],
  };
  console.log("Request Payload:", JSON.stringify(step2Payload));

  const res2 = await fetch(`${API_BASE}/orders`, {
    method: "POST",
    headers: AUTH_HEADER,
    body: JSON.stringify(step2Payload),
  });
  const data2 = await res2.json();
  console.log(`HTTP ${res2.status} Response:`, JSON.stringify(data2));

  if (!res2.ok || !data2.ok || !data2.order?.id) {
    throw new Error(`Step 2 FAILED with status ${res2.status}: ${JSON.stringify(data2)}`);
  }
  const orderId1 = data2.order.id;
  results.createdOrders.push({ orderId: orderId1, orderNumber: data2.order.orderNumber, purpose: "confirmed-and-returned" });
  console.log(`Step 2 SUCCESS: Order ${orderId1} (${data2.order.orderNumber}) reserved. Status: ${data2.order.status}.\n`);
  results.steps.push({ step: 2, operation: "reserveOrder", status: res2.status, data: data2 });

  // -------------------------------------------------------------
  // STEP 3: Confirm the first order
  // -------------------------------------------------------------
  console.log("-----------------------------------------------------------------");
  console.log(`STEP 3: Confirm Order ${orderId1}`);
  console.log(`Endpoint: POST /api/orders/${orderId1}/confirm`);

  const res3 = await fetch(`${API_BASE}/orders/${orderId1}/confirm`, {
    method: "POST",
    headers: AUTH_HEADER,
    body: JSON.stringify({}),
  });
  const data3 = await res3.json();
  console.log(`HTTP ${res3.status} Response:`, JSON.stringify(data3));

  if (!res3.ok || !data3.ok || data3.order?.status !== "CONFIRMED") {
    throw new Error(`Step 3 FAILED with status ${res3.status}: ${JSON.stringify(data3)}`);
  }
  console.log(`Step 3 SUCCESS: Order ${orderId1} confirmed. Status: CONFIRMED.\n`);
  results.steps.push({ step: 3, operation: "confirmOrder", status: res3.status, data: data3 });
  results.transactionReferences.push(`ORD-${orderId1}`);

  // -------------------------------------------------------------
  // STEP 4: Process a return of 1 unit against the first confirmed order
  // -------------------------------------------------------------
  console.log("-----------------------------------------------------------------");
  console.log(`STEP 4: Process Return of 1 unit on Order ${orderId1}`);
  console.log(`Endpoint: POST /api/orders/${orderId1}/return`);
  const step4Payload = {
    productId: 1,
    quantity: 1,
    reason: "[Phase 3] Customer return test verification",
  };
  console.log("Request Payload:", JSON.stringify(step4Payload));

  const res4 = await fetch(`${API_BASE}/orders/${orderId1}/return`, {
    method: "POST",
    headers: AUTH_HEADER,
    body: JSON.stringify(step4Payload),
  });
  const data4 = await res4.json();
  console.log(`HTTP ${res4.status} Response:`, JSON.stringify(data4));

  if (!res4.ok || !data4.ok || data4.return?.returnedQuantity !== 1) {
    throw new Error(`Step 4 FAILED with status ${res4.status}: ${JSON.stringify(data4)}`);
  }
  console.log(`Step 4 SUCCESS: Return of 1 unit processed. Available stock restored to: ${data4.return.availableAfter}.\n`);
  results.steps.push({ step: 4, operation: "processReturn", status: res4.status, data: data4 });

  // -------------------------------------------------------------
  // STEP 5: Create a second reservation for 1 unit
  // -------------------------------------------------------------
  console.log("-----------------------------------------------------------------");
  console.log("STEP 5: Create Second Reservation (1 unit)");
  console.log("Endpoint: POST /api/orders");
  const step5Payload = {
    customerName: "Phase 3 Cancellation Customer",
    items: [{ productId: 1, quantity: 1 }],
  };
  console.log("Request Payload:", JSON.stringify(step5Payload));

  const res5 = await fetch(`${API_BASE}/orders`, {
    method: "POST",
    headers: AUTH_HEADER,
    body: JSON.stringify(step5Payload),
  });
  const data5 = await res5.json();
  console.log(`HTTP ${res5.status} Response:`, JSON.stringify(data5));

  if (!res5.ok || !data5.ok || !data5.order?.id) {
    throw new Error(`Step 5 FAILED with status ${res5.status}: ${JSON.stringify(data5)}`);
  }
  const orderId2 = data5.order.id;
  results.createdOrders.push({ orderId: orderId2, orderNumber: data5.order.orderNumber, purpose: "cancelled" });
  console.log(`Step 5 SUCCESS: Order ${orderId2} (${data5.order.orderNumber}) reserved. Status: ${data5.order.status}.\n`);
  results.steps.push({ step: 5, operation: "reserveOrder (2nd)", status: res5.status, data: data5 });

  // -------------------------------------------------------------
  // STEP 6: Cancel the second reservation
  // -------------------------------------------------------------
  console.log("-----------------------------------------------------------------");
  console.log(`STEP 6: Cancel Second Reservation for Order ${orderId2}`);
  console.log(`Endpoint: POST /api/orders/${orderId2}/cancel`);

  const res6 = await fetch(`${API_BASE}/orders/${orderId2}/cancel`, {
    method: "POST",
    headers: AUTH_HEADER,
    body: JSON.stringify({}),
  });
  const data6 = await res6.json();
  console.log(`HTTP ${res6.status} Response:`, JSON.stringify(data6));

  if (!res6.ok || !data6.ok || data6.order?.status !== "CANCELLED") {
    throw new Error(`Step 6 FAILED with status ${res6.status}: ${JSON.stringify(data6)}`);
  }
  console.log(`Step 6 SUCCESS: Order ${orderId2} cancelled. Status: CANCELLED.\n`);
  results.steps.push({ step: 6, operation: "cancelOrder", status: res6.status, data: data6 });

  // -------------------------------------------------------------
  // POST-EXECUTION DATABASE VERIFICATION
  // -------------------------------------------------------------
  console.log("=================================================================");
  console.log("         POST-EXECUTION DATABASE VERIFICATION IN NEON            ");
  console.log("=================================================================\n");

  // 1. Final inventory for Product 1
  const finalInvRes = await pool.query(`
    SELECT p.product_id, p.stock_code, p.description, p.unit_price,
           i.available_qty, i.reserved_qty, (i.available_qty + i.reserved_qty) AS on_hand
    FROM products p
    JOIN inventory i ON p.product_id = i.product_id
    WHERE p.product_id = 1;
  `);
  const finalP1 = finalInvRes.rows[0];
  console.log("Product 1 Final Inventory State:", finalP1);

  const invariantSatisfied = finalP1.available_qty === (finalP1.on_hand - finalP1.reserved_qty);
  console.log(`Invariant available (${finalP1.available_qty}) = on_hand (${finalP1.on_hand}) - reserved (${finalP1.reserved_qty}) satisfied: ${invariantSatisfied}`);

  if (finalP1.available_qty !== 102 || finalP1.reserved_qty !== 0 || finalP1.on_hand !== 102) {
    throw new Error(`FATAL: Final inventory mismatch! Expected 102/0/102. Found ${finalP1.available_qty}/${finalP1.reserved_qty}/${finalP1.on_hand}`);
  }

  // 2. Orders & order items
  const ordersRes = await pool.query(`
    SELECT o.order_id, o.customer_name, o.order_status, o.created_at,
           COUNT(oi.order_item_id)::int AS item_count,
           COALESCE(SUM(oi.quantity), 0)::int AS total_units
    FROM orders o
    LEFT JOIN order_items oi ON o.order_id = oi.order_id
    WHERE o.order_id IN ($1, $2)
    GROUP BY o.order_id, o.customer_name, o.order_status, o.created_at
    ORDER BY o.order_id;
  `, [orderId1, orderId2]);
  console.log("\nCreated Orders in Neon:", ordersRes.rows);

  // 3. Reservations
  const resRes = await pool.query(`
    SELECT reservation_id, order_id, product_id, quantity, reservation_status, created_at
    FROM reservations
    WHERE order_id IN ($1, $2)
    ORDER BY reservation_id;
  `, [orderId1, orderId2]);
  console.log("\nCreated Reservations in Neon:", resRes.rows);

  // 4. Stock Transactions
  const txRes = await pool.query(`
    SELECT transaction_id, product_id, transaction_type, quantity, reference_id, description, created_at
    FROM stock_transactions
    WHERE product_id = 1 AND transaction_id > 1
    ORDER BY transaction_id;
  `);
  console.log("\nNew Stock Transactions for Product 1:", txRes.rows);

  // 5. Stock Ledger
  const ledgerRes = await pool.query(`
    SELECT l.ledger_id, l.transaction_id, l.product_id, l.quantity_change, 
           l.available_after, l.reserved_after, st.transaction_type, st.reference_id, l.created_at
    FROM stock_ledger l
    JOIN stock_transactions st ON l.transaction_id = st.transaction_id
    WHERE l.product_id = 1 AND l.ledger_id > 1
    ORDER BY l.ledger_id;
  `);
  console.log("\nNew Stock Ledger Rows for Product 1:", ledgerRes.rows);

  // 6. Audit Logs
  const auditRes = await pool.query(`
    SELECT audit_id, user_id, action, details, created_at
    FROM audit_logs
    ORDER BY audit_id;
  `);
  console.log("\nGenerated Audit Logs in Neon:", auditRes.rows);

  // 7. Verify no other products changed
  const countChangedRes = await pool.query(`
    SELECT count(*)::int AS changed_products_count
    FROM inventory
    WHERE (available_qty + reserved_qty) != 100;
  `);
  console.log(`\nUnrelated product protection check: Products with on_hand != 100: ${countChangedRes.rows[0].changed_products_count} (EXACTLY 1 expected: Product 1)`);
  if (countChangedRes.rows[0].changed_products_count !== 1) {
    throw new Error(`CRITICAL: Unrelated products were changed! Changed count = ${countChangedRes.rows[0].changed_products_count}`);
  }

  // 8. Global row counts
  const globalCounts = await pool.query(`
    SELECT 
      (SELECT count(*) FROM products)::int AS products,
      (SELECT count(*) FROM inventory)::int AS inventory,
      (SELECT count(*) FROM orders)::int AS orders,
      (SELECT count(*) FROM order_items)::int AS order_items,
      (SELECT count(*) FROM reservations)::int AS reservations,
      (SELECT count(*) FROM stock_ledger)::int AS stock_ledger,
      (SELECT count(*) FROM stock_transactions)::int AS stock_transactions,
      (SELECT count(*) FROM audit_logs)::int AS audit_logs;
  `);
  console.log("\nFinal Global Database Row Counts:", globalCounts.rows[0]);

  console.log("\n=================================================================");
  console.log("    PHASE 3 LIVE TRANSACTION EXECUTION COMPLETED SUCCESSFULLY    ");
  console.log("=================================================================");

  await pool.end();
}

executePhase3().catch(err => {
  console.error("\nFATAL ERROR DURING PHASE 3 LIVE EXECUTION:", err);
  process.exit(1);
});
