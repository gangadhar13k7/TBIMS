import pool from "./pool.js";
import { executeWithConcurrencyRetry } from "../os/runtime/retry-coordinator.js";
import { lockInventoryRows } from "../os/runtime/mutual-exclusion.js";
import { getOrderedProductIds, aggregateItemsByProductId } from "../os/runtime/product-concurrency.js";
import { FIFOReservationQueue } from "../dsa/fifo-reservation-queue.js";
import { withIdempotency } from "./idempotency.js";

const DEFAULT_WAITLIST_TTL_SECONDS = 900;

function createWaitlistUnavailableError() {
  const err = new Error(
    "FIFO waitlist is currently unavailable because the waitlist queue schema is not installed."
  );
  err.code = "WAITLIST_UNAVAILABLE";
  return err;
}

async function isWaitlistSchemaAvailable(queryable) {
  const result = await queryable.query(`
    SELECT
      to_regclass('public.reservation_queue') IS NOT NULL AS has_queue_table,
      EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'reservations'
          AND column_name = 'expires_at'
      ) AS has_expires_at;
  `);
  const row = result?.rows?.[0];
  return Boolean(row?.has_queue_table && row?.has_expires_at);
}

async function rebalanceProductQueue(client, productId) {
  // Two-phase offset avoids transient unique(product_id, queue_position) collisions
  await client.query(
    "UPDATE reservation_queue SET queue_position = queue_position + 1000000 WHERE product_id = $1;",
    [productId]
  );
  await client.query(
    `WITH ranked AS (
       SELECT reservation_id,
              ROW_NUMBER() OVER (ORDER BY queue_position ASC, reservation_id ASC) AS position
       FROM reservation_queue
       WHERE product_id = $1
     )
     UPDATE reservation_queue AS q
     SET queue_position = ranked.position
     FROM ranked
     WHERE q.reservation_id = ranked.reservation_id;`,
    [productId]
  );
}

async function promoteEligibleWaitlistOrders(client, seedProductIds, verifiedUserId, performedBy) {
  if (!Array.isArray(seedProductIds) || seedProductIds.length === 0) {
    return [];
  }

  const candidateOrdersRes = await client.query(
    `SELECT q.order_id
     FROM (
       SELECT r.order_id,
              MIN(q.queue_position) AS min_pos,
              MIN(r.reservation_id) AS min_res_id
       FROM reservation_queue q
       JOIN reservations r ON r.reservation_id = q.reservation_id
       WHERE q.product_id = ANY($1::int[])
         AND r.reservation_status = 'WAITING'
       GROUP BY r.order_id
     ) q
     ORDER BY q.min_pos ASC, q.min_res_id ASC;`,
    [seedProductIds]
  );

  const promotedOrderIds = [];
  const affectedProductIds = new Set();

  for (const row of candidateOrdersRes.rows) {
    const orderId = row.order_id;
    const resRows = await client.query(
      `SELECT reservation_id, product_id, quantity
       FROM reservations
       WHERE order_id = $1 AND reservation_status = 'WAITING'
       ORDER BY product_id ASC, reservation_id ASC
       FOR UPDATE;`,
      [orderId]
    );

    if (resRows.rows.length === 0) {
      continue;
    }

    const requiredProductIds = getOrderedProductIds(resRows.rows);
    const inventoryById = await lockInventoryRows(client, requiredProductIds);

    let canPromoteAll = true;
    for (const r of resRows.rows) {
      const inv = inventoryById.get(r.product_id);
      if (!inv || inv.available_qty < r.quantity) {
        canPromoteAll = false;
        break;
      }
    }

    if (!canPromoteAll) {
      continue;
    }

    for (const r of resRows.rows) {
      const inv = inventoryById.get(r.product_id);
      const nextAvail = inv.available_qty - r.quantity;
      const nextReserved = inv.reserved_qty + r.quantity;
      inv.available_qty = nextAvail;
      inv.reserved_qty = nextReserved;

      await client.query(
        "UPDATE inventory SET available_qty = $1, reserved_qty = $2, updated_at = NOW() WHERE product_id = $3;",
        [nextAvail, nextReserved, r.product_id]
      );
      await client.query(
        "UPDATE reservations SET reservation_status = 'ACTIVE', expires_at = NULL WHERE reservation_id = $1;",
        [r.reservation_id]
      );
      await client.query(
        "DELETE FROM reservation_queue WHERE reservation_id = $1;",
        [r.reservation_id]
      );
      affectedProductIds.add(r.product_id);
    }

    await client.query(
      `INSERT INTO audit_logs (user_id, action, details)
       VALUES ($1, 'ORDER_PROMOTED', $2);`,
      [
        verifiedUserId,
        `Promoted waitlisted order ORD-2026-${orderId} to ACTIVE${performedBy ? ` (triggered by ${performedBy})` : ""}.`,
      ]
    );
    promotedOrderIds.push(orderId);
  }

  for (const pid of [...affectedProductIds].sort((a, b) => a - b)) {
    await rebalanceProductQueue(client, pid);
  }

  return promotedOrderIds;
}

function mapDbError(error) {
  if (error?.code === "23505") {
    const err = new Error("A record with this unique identifier already exists.");
    err.code = "DUPLICATE_KEY";
    return err;
  }
  if (error?.code === "23514" || error?.code === "23502") {
    const err = new Error("The operation violated database constraints.");
    err.code = "CONSTRAINT_VIOLATION";
    return err;
  }
  if (error?.code === "23503") {
    const err = new Error("Foreign key constraint violation: referenced entity does not exist.");
    err.code = "FOREIGN_KEY_VIOLATION";
    return err;
  }
  if (error?.code === "40P01") {
    const err = new Error("Transaction deadlock detected. Operation was rolled back.");
    err.code = "DEADLOCK_DETECTED";
    return err;
  }
  if (error?.code === "DATABASE_UNAVAILABLE" || error?.code === "ECONNREFUSED" || error?.code?.startsWith("08")) {
    const err = new Error("PostgreSQL database is currently unavailable.");
    err.code = "DATABASE_UNAVAILABLE";
    return err;
  }
  return error;
}

function createAttributionError(message = "Authenticated user does not map to a valid database user record.") {
  const err = new Error(message);
  err.code = "USER_ATTRIBUTION_MISSING";
  err.statusCode = 403;
  return err;
}

async function resolveDbUserId(client, userOrOptions) {
  const options =
    userOrOptions !== null && typeof userOrOptions === "object"
      ? userOrOptions
      : { userId: userOrOptions };
  const { userId = null, performedBy = null, actorRole = null, strictAttribution = false } = options;

  const n = Number(userId);
  if (Number.isInteger(n) && n > 0) {
    const res = await client.query("SELECT user_id, role FROM users WHERE user_id = $1;", [n]);
    if (res.rows.length > 0) {
      if (!actorRole || String(res.rows[0].role).toLowerCase() === String(actorRole).toLowerCase()) {
        return Number(res.rows[0].user_id);
      }
      if (strictAttribution) {
        throw createAttributionError("Authenticated user role does not match the database user record.");
      }
      return null;
    }
    if (strictAttribution) {
      throw createAttributionError();
    }
    return null;
  }

  if (typeof performedBy === "string" && performedBy.trim()) {
    const res = await client.query(
      "SELECT user_id, role FROM users WHERE LOWER(BTRIM(username)) = LOWER(BTRIM($1));",
      [performedBy]
    );
    if (res.rows.length === 1) {
      if (!actorRole || String(res.rows[0].role).toLowerCase() === String(actorRole).toLowerCase()) {
        return Number(res.rows[0].user_id);
      }
      if (strictAttribution) {
        throw createAttributionError("Authenticated user role does not match the database user record.");
      }
      return null;
    }
    if (strictAttribution) {
      throw createAttributionError();
    }
    return null;
  }

  if (strictAttribution) {
    throw createAttributionError();
  }
  return null;
}

export function createP1Operations(databasePool = pool) {
  return {
    async checkHealth() {
      try {
        const result = await databasePool.query(
          "SELECT current_database() AS database, NOW() AS server_time, version() AS version;"
        );
        return {
          ok: true,
          database: result.rows[0].database,
          serverTime: result.rows[0].server_time,
          version: result.rows[0].version,
        };
      } catch (error) {
        return {
          ok: false,
          code: error?.code || "DATABASE_ERROR",
          message: error?.message || "Failed to connect to PostgreSQL.",
        };
      }
    },

    async inspectDatabase() {
      try {
        // Query public tables
        const tablesRes = await databasePool.query(`
          SELECT table_name
          FROM information_schema.tables
          WHERE table_schema = 'public'
          ORDER BY table_name;
        `);
        const tables = tablesRes.rows.map((r) => r.table_name);

        const counts = {};
        for (const tbl of tables) {
          try {
            // Safe parameterized table count using regclass
            const countRes = await databasePool.query(
              `SELECT count(*)::int AS count FROM ${tbl};`
            );
            counts[tbl] = countRes.rows[0].count;
          } catch {
            counts[tbl] = -1;
          }
        }

        const waitlistAvailable = await isWaitlistSchemaAvailable(databasePool);

        return { ok: true, tables, counts, waitlistAvailable };
      } catch (error) {
        throw mapDbError(error);
      }
    },

    async isWaitlistAvailable() {
      try {
        return await isWaitlistSchemaAvailable(databasePool);
      } catch (error) {
        throw mapDbError(error);
      }
    },

    async listProducts() {
      try {
        const result = await databasePool.query(`
          SELECT
            p.product_id AS id,
            p.stock_code AS sku,
            p.description AS name,
            p.unit_price::text AS unit_price,
            COALESCE(i.available_qty + i.reserved_qty, 0) AS on_hand,
            COALESCE(i.reserved_qty, 0) AS reserved,
            COALESCE(i.available_qty, 0) AS available,
            p.created_at
          FROM products p
          LEFT JOIN inventory i ON p.product_id = i.product_id
          ORDER BY p.product_id;
        `);
        return result.rows;
      } catch (error) {
        throw mapDbError(error);
      }
    },

    async createProduct({ sku, name, unit_price }) {
      const client = await databasePool.connect();
      try {
        await client.query("BEGIN;");

        const insertProductRes = await client.query(`
          INSERT INTO products (stock_code, description, unit_price)
          VALUES ($1, $2, $3)
          RETURNING product_id AS id, stock_code AS sku, description AS name, unit_price::text AS unit_price, created_at;
        `, [sku, name, unit_price]);

        const newProd = insertProductRes.rows[0];

        // Companion inventory row
        await client.query(`
          INSERT INTO inventory (product_id, available_qty, reserved_qty)
          VALUES ($1, 0, 0);
        `, [newProd.id]);

        await client.query("COMMIT;");

        return {
          ...newProd,
          on_hand: 0,
          reserved: 0,
          available: 0,
        };
      } catch (error) {
        await client.query("ROLLBACK;");
        throw mapDbError(error);
      } finally {
        client.release();
      }
    },

    async receiveStock({ productId, sku, productSku, quantity, referenceId = "", description = "", userId = null, performedBy = null, actorRole = null, strictAttribution = false, idempotencyKey = null }) {
      const qty = parseInt(quantity, 10);
      if (!Number.isInteger(qty) || qty <= 0) {
        throw new Error("Received quantity must be a positive integer.");
      }

      return executeWithConcurrencyRetry(databasePool, async (client) => {
        const verifiedUserId = await resolveDbUserId(client, { userId, performedBy, actorRole, strictAttribution });
        return withIdempotency(
          client,
          {
            operationType: "RECEIVE",
            idempotencyKey,
            actorScope: performedBy || (verifiedUserId ? String(verifiedUserId) : "system"),
            actorUserId: verifiedUserId,
            payload: { productId: productId ?? null, sku: sku || productSku || null, quantity: qty, referenceId, description },
          },
          async () => {

        // Resolve product_id if sku provided
        let targetId = productId;
        let targetName = "";
        let targetSku = sku || productSku;
        if (!targetId && targetSku) {
          const pRes = await client.query("SELECT product_id, stock_code, description FROM products WHERE stock_code = $1", [targetSku]);
          if (pRes.rows.length === 0) throw new Error(`Product with SKU ${targetSku} not found.`);
          targetId = pRes.rows[0].product_id;
          targetName = pRes.rows[0].description;
          targetSku = pRes.rows[0].stock_code;
        } else {
          const pRes = await client.query("SELECT product_id, stock_code, description FROM products WHERE product_id = $1", [targetId]);
          if (pRes.rows.length === 0) throw new Error(`Product with ID ${targetId} not found.`);
          targetName = pRes.rows[0].description;
          targetSku = pRes.rows[0].stock_code;
        }

        // Lock inventory row via P3 mutual exclusion helper
        const lockedInventory = await lockInventoryRows(client, [targetId]);
        const currentInv = lockedInventory.get(targetId);

        let newAvailable = qty;
        let newReserved = 0;

        if (!currentInv) {
          // Initialize inventory if companion missing
          await client.query(
            "INSERT INTO inventory (product_id, available_qty, reserved_qty) VALUES ($1, $2, 0);",
            [targetId, qty]
          );
        } else {
          newAvailable = currentInv.available_qty + qty;
          newReserved = currentInv.reserved_qty;

          await client.query(
            "UPDATE inventory SET available_qty = $1, updated_at = NOW() WHERE product_id = $2;",
            [newAvailable, targetId]
          );
        }

        // Insert stock_transactions
        const txRes = await client.query(`
          INSERT INTO stock_transactions (product_id, user_id, transaction_type, quantity, reference_id, description)
          VALUES ($1, $2, 'PURCHASE', $3, $4, $5)
          RETURNING transaction_id;
        `, [targetId, verifiedUserId, qty, referenceId, description || "Stock intake received"]);

        const txId = txRes.rows[0].transaction_id;

        // Insert stock_ledger (append-only)
        await client.query(`
          INSERT INTO stock_ledger (transaction_id, product_id, quantity_change, available_after, reserved_after, damaged_after, quarantine_after)
          VALUES ($1, $2, $3, $4, $5, $6, $7);
        `, [txId, targetId, qty, newAvailable, newReserved, currentInv.damaged_qty, currentInv.quarantine_qty]);

        // Insert audit_logs
        await client.query(`
          INSERT INTO audit_logs (user_id, action, details)
          VALUES ($1, 'STOCK_RECEIVED', $2);
        `, [verifiedUserId, `Received ${qty} units of "${targetName}" (${targetSku})${performedBy ? ` (by ${performedBy})` : ''}. Reference: ${referenceId || 'N/A'}`]);

        let promotedOrders = [];
        if (await isWaitlistSchemaAvailable(client)) {
          promotedOrders = await promoteEligibleWaitlistOrders(client, [targetId], verifiedUserId, performedBy);
        }

        const latestInvRes = await client.query(
          "SELECT available_qty, reserved_qty FROM inventory WHERE product_id = $1;",
          [targetId]
        );
        const finalAvail = latestInvRes.rows[0]?.available_qty ?? newAvailable;
        const finalResv = latestInvRes.rows[0]?.reserved_qty ?? newReserved;

        return {
          id: targetId,
          sku: targetSku,
          name: targetName,
          on_hand: finalAvail + finalResv,
          reserved: finalResv,
          available: finalAvail,
          promotedOrders,
        };
          }
        );
      }, { mapError: mapDbError });
    },

    async reserveOrder(
      {
        customerName,
        items,
        userId = null,
        performedBy = null,
        actorRole = null,
        strictAttribution = false,
        idempotencyKey = null,
        allowWaitlist = false,
        ttlSeconds = DEFAULT_WAITLIST_TTL_SECONDS,
      },
      concurrencyOptions = {}
    ) {
      if (!customerName || !customerName.trim()) {
        throw new Error("Customer name is required.");
      }
      if (!Array.isArray(items) || items.length === 0) {
        throw new Error("At least one order item is required.");
      }

      const safeTtl = Number.isInteger(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : DEFAULT_WAITLIST_TTL_SECONDS;

      return executeWithConcurrencyRetry(databasePool, async (client) => {
        const verifiedUserId = await resolveDbUserId(client, { userId, performedBy, actorRole, strictAttribution });
        return withIdempotency(
          client,
          {
            operationType: "RESERVE",
            idempotencyKey,
            actorScope: performedBy || customerName.trim(),
            actorUserId: verifiedUserId,
            payload: { customerName: customerName.trim(), items, allowWaitlist: Boolean(allowWaitlist), ttlSeconds: safeTtl },
          },
          async () => {

        // 1. Resolve all items (including SKU-to-ID) before acquiring locks
        const resolvedItems = [];
        for (const item of items) {
          const qty = parseInt(item.quantity, 10);
          if (!Number.isInteger(qty) || qty <= 0) {
            throw new Error(`Quantity for item must be a positive integer.`);
          }

          const pRes = await client.query(
            "SELECT product_id, stock_code, description, unit_price FROM products WHERE product_id = $1 OR stock_code = $2;",
            [item.productId || null, item.productSku || ""]
          );
          if (pRes.rows.length === 0) {
            throw new Error(`Product not found.`);
          }
          resolvedItems.push({ ...pRes.rows[0], requestedQty: qty });
        }

        // 2. Aggregate duplicate product IDs and sort deterministically by product_id ASC
        const aggregatedItems = aggregateItemsByProductId(resolvedItems);
        const orderedProductIds = getOrderedProductIds(aggregatedItems);

        // 3. Batch-lock all requested inventory rows in deterministic order
        const inventoryById = await lockInventoryRows(client, orderedProductIds);

        // 4. Validate stock sufficiency across aggregated quantities before any writes
        let lackingItem = null;
        let lackingAvail = 0;
        for (const prod of aggregatedItems) {
          const currentInv = inventoryById.get(prod.product_id);
          if (!currentInv || currentInv.available_qty < prod.requestedQty) {
            lackingItem = prod;
            lackingAvail = currentInv?.available_qty || 0;
            break;
          }
        }

        if (lackingItem && !allowWaitlist) {
          const err = new Error(
            `Insufficient available stock for "${lackingItem.description}" (${lackingItem.stock_code}). Requested: ${lackingItem.requestedQty}, Available: ${lackingAvail}.`
          );
          err.code = "INSUFFICIENT_STOCK";
          throw err;
        }

        const isWaitlisted = Boolean(lackingItem && allowWaitlist);
        if (isWaitlisted && !(await isWaitlistSchemaAvailable(client))) {
          throw createWaitlistUnavailableError();
        }

        // 5. Create order
        const orderRes = await client.query(`
          INSERT INTO orders (customer_name, order_status)
          VALUES ($1, 'PENDING')
          RETURNING order_id, customer_name, order_status, created_at;
        `, [customerName.trim()]);
        const order = orderRes.rows[0];

        let totalAmount = 0;
        const queuePositions = [];

        if (isWaitlisted) {
          // Atomic all-or-nothing waitlist: reserve ZERO partial stock, queue every item
          for (const prod of aggregatedItems) {
            const qty = prod.requestedQty;

            await client.query(`
              INSERT INTO order_items (order_id, product_id, quantity, unit_price)
              VALUES ($1, $2, $3, $4);
            `, [order.order_id, prod.product_id, qty, prod.unit_price]);

            const resInsert = await client.query(`
              INSERT INTO reservations (order_id, product_id, quantity, reservation_status, expires_at)
              VALUES ($1, $2, $3, 'WAITING', NOW() + ($4::int * INTERVAL '1 second'))
              RETURNING reservation_id, expires_at;
            `, [order.order_id, prod.product_id, qty, safeTtl]);

            const reservationId = resInsert.rows[0].reservation_id;
            const queueInsert = await client.query(`
              INSERT INTO reservation_queue (reservation_id, product_id, queue_position)
              VALUES (
                $1,
                $2,
                COALESCE((SELECT MAX(queue_position) + 1 FROM reservation_queue WHERE product_id = $2), 1)
              )
              RETURNING queue_position;
            `, [reservationId, prod.product_id]);

            queuePositions.push({
              productId: prod.product_id,
              sku: prod.stock_code,
              reservationId,
              queuePosition: queueInsert.rows[0].queue_position,
              expiresAt: resInsert.rows[0].expires_at,
            });

            totalAmount += Number(prod.unit_price) * qty;
          }

          await client.query(`
            INSERT INTO audit_logs (user_id, action, details)
            VALUES ($1, 'ORDER_WAITLISTED', $2);
          `, [verifiedUserId, `Waitlisted order ORD-2026-${order.order_id} for ${customerName.trim()}${performedBy ? ` (by ${performedBy})` : ''} with ${aggregatedItems.length} line item(s).`]);

          return {
            id: order.order_id,
            orderNumber: `ORD-2026-${String(order.order_id).padStart(3, '0')}`,
            customerName: order.customer_name,
            status: order.order_status,
            waitlisted: true,
            queuePositions,
            totalAmount: totalAmount.toFixed(2),
            createdAt: order.created_at,
          };
        }

        for (const prod of aggregatedItems) {
          const qty = prod.requestedQty;
          const currentInv = inventoryById.get(prod.product_id);
          const nextAvail = currentInv.available_qty - qty;
          const nextReserved = currentInv.reserved_qty + qty;

          // Reserve stock
          await client.query(
            "UPDATE inventory SET available_qty = $1, reserved_qty = $2, updated_at = NOW() WHERE product_id = $3;",
            [nextAvail, nextReserved, prod.product_id]
          );

          // Insert order_items
          await client.query(`
            INSERT INTO order_items (order_id, product_id, quantity, unit_price)
            VALUES ($1, $2, $3, $4);
          `, [order.order_id, prod.product_id, qty, prod.unit_price]);

          // Insert reservations
          await client.query(`
            INSERT INTO reservations (order_id, product_id, quantity, reservation_status)
            VALUES ($1, $2, $3, 'ACTIVE');
          `, [order.order_id, prod.product_id, qty]);

          totalAmount += Number(prod.unit_price) * qty;
        }

        // Insert audit_logs
        await client.query(`
          INSERT INTO audit_logs (user_id, action, details)
          VALUES ($1, 'ORDER_CREATED', $2);
        `, [verifiedUserId, `Created order ORD-2026-${order.order_id} for ${customerName.trim()}${performedBy ? ` (by ${performedBy})` : ''} with ${aggregatedItems.length} line item(s).`]);

        return {
          id: order.order_id,
          orderNumber: `ORD-2026-${String(order.order_id).padStart(3, '0')}`,
          customerName: order.customer_name,
          status: order.order_status,
          waitlisted: false,
          totalAmount: totalAmount.toFixed(2),
          createdAt: order.created_at,
        };
          }
        );
      }, { ...concurrencyOptions, mapError: mapDbError });
    },

    async confirmOrder({ orderId, userId = null, performedBy = null, actorRole = null, strictAttribution = false, idempotencyKey = null }) {
      return executeWithConcurrencyRetry(databasePool, async (client) => {
        const verifiedUserId = await resolveDbUserId(client, { userId, performedBy, actorRole, strictAttribution });
        return withIdempotency(
          client,
          {
            operationType: "CONFIRM_RESERVATION",
            idempotencyKey,
            actorScope: performedBy || (verifiedUserId ? String(verifiedUserId) : "system"),
            actorUserId: verifiedUserId,
            payload: { orderId: String(orderId) },
          },
          async () => {

        const orderRes = await client.query(
          "SELECT order_id, customer_name, order_status FROM orders WHERE order_id = $1 FOR UPDATE;",
          [orderId]
        );
        if (orderRes.rows.length === 0) throw new Error(`Order ${orderId} not found.`);
        const order = orderRes.rows[0];

        if (order.order_status !== 'PENDING') {
          const err = new Error(`Order cannot be confirmed because it is already "${order.order_status}".`);
          err.code = "ORDER_NOT_CONFIRMABLE";
          throw err;
        }

        // Lock all reservations for this order and require every reservation to be ACTIVE
        const orderReservations = await client.query(
          `SELECT reservation_id, product_id, quantity, reservation_status
           FROM reservations
           WHERE order_id = $1
           ORDER BY product_id ASC, reservation_id ASC
           FOR UPDATE;`,
          [orderId]
        );

        if (orderReservations.rows.length === 0) {
          const err = new Error(`Order ${orderId} has no reservations to confirm.`);
          err.code = "ORDER_NOT_CONFIRMABLE";
          throw err;
        }

        if (orderReservations.rows.some((r) => r.reservation_status === 'WAITING')) {
          const err = new Error(`Order ${orderId} cannot be confirmed while it has WAITING reservations.`);
          err.code = "ORDER_HAS_WAITING_RESERVATIONS";
          throw err;
        }

        const nonActive = orderReservations.rows.find((r) => r.reservation_status !== 'ACTIVE');
        if (nonActive) {
          const err = new Error(
            `Order ${orderId} cannot be confirmed because reservation ${nonActive.reservation_id} is "${nonActive.reservation_status}".`
          );
          err.code = "ORDER_NOT_CONFIRMABLE";
          throw err;
        }

        // Update order status
        await client.query("UPDATE orders SET order_status = 'CONFIRMED' WHERE order_id = $1;", [orderId]);

        // Update reservations
        await client.query("UPDATE reservations SET reservation_status = 'CONFIRMED' WHERE order_id = $1;", [orderId]);

        // Get items in deterministic order
        const itemsRes = await client.query(`
          SELECT oi.order_item_id, oi.product_id, oi.quantity, p.stock_code, p.description
          FROM order_items oi
          JOIN products p ON oi.product_id = p.product_id
          WHERE oi.order_id = $1
          ORDER BY oi.product_id ASC;
        `, [orderId]);

        const inventoryById = await lockInventoryRows(client, getOrderedProductIds(itemsRes.rows));

        for (const item of itemsRes.rows) {
          const currentInv = inventoryById.get(item.product_id);
          if (!currentInv || currentInv.reserved_qty < item.quantity) {
            const err = new Error(
              `Insufficient reserved stock to confirm product ${item.product_id} for order ${orderId}.`
            );
            err.code = "ORDER_NOT_CONFIRMABLE";
            throw err;
          }
          const newReserved = currentInv.reserved_qty - item.quantity;

          await client.query(
            "UPDATE inventory SET reserved_qty = $1, updated_at = NOW() WHERE product_id = $2;",
            [newReserved, item.product_id]
          );

          // Stock transaction
          const txRes = await client.query(`
            INSERT INTO stock_transactions (product_id, user_id, transaction_type, quantity, reference_id, description, order_item_id)
            VALUES ($1, $2, 'SALE', $3, $4, 'Order confirmed and fulfilled', $5)
            RETURNING transaction_id;
          `, [item.product_id, verifiedUserId, item.quantity, `ORD-${orderId}`, item.order_item_id]);

          // Stock ledger
          await client.query(`
            INSERT INTO stock_ledger (transaction_id, product_id, quantity_change, available_after, reserved_after, damaged_after, quarantine_after)
            VALUES ($1, $2, $3, $4, $5, $6, $7);
          `, [txRes.rows[0].transaction_id, item.product_id, -item.quantity, currentInv.available_qty, newReserved, currentInv.damaged_qty, currentInv.quarantine_qty]);
        }

        await client.query(`
          INSERT INTO audit_logs (user_id, action, details)
          VALUES ($1, 'ORDER_CONFIRMED', $2);
        `, [verifiedUserId, `Confirmed order ORD-2026-${orderId} for ${order.customer_name}${performedBy ? ` (by ${performedBy})` : ''}. Stock deducted.`]);

        return {
          id: orderId,
          orderNumber: `ORD-2026-${String(orderId).padStart(3, '0')}`,
          status: 'CONFIRMED',
        };
          }
        );
      }, { mapError: mapDbError });
    },

    async cancelOrder({ orderId, userId = null, performedBy = null, actorRole = null, strictAttribution = false, idempotencyKey = null }) {
      return executeWithConcurrencyRetry(databasePool, async (client) => {
        const verifiedUserId = await resolveDbUserId(client, { userId, performedBy, actorRole, strictAttribution });
        return withIdempotency(
          client,
          {
            operationType: "CANCEL_RESERVATION",
            idempotencyKey,
            actorScope: performedBy || (verifiedUserId ? String(verifiedUserId) : "system"),
            actorUserId: verifiedUserId,
            payload: { orderId: String(orderId) },
          },
          async () => {

        const orderRes = await client.query(
          "SELECT order_id, customer_name, order_status FROM orders WHERE order_id = $1 FOR UPDATE;",
          [orderId]
        );
        if (orderRes.rows.length === 0) throw new Error(`Order ${orderId} not found.`);
        const order = orderRes.rows[0];

        if (order.order_status !== 'PENDING') {
          throw new Error(`Order cannot be cancelled because it is already "${order.order_status}".`);
        }

        // Lock reservations for this order to distinguish ACTIVE vs WAITING
        const resRows = await client.query(
          `SELECT reservation_id, product_id, quantity, reservation_status
           FROM reservations
           WHERE order_id = $1
           ORDER BY product_id ASC, reservation_id ASC
           FOR UPDATE;`,
          [orderId]
        );

        const hasWaitlistSchema = await isWaitlistSchemaAvailable(client);
        const activeReservations = resRows.rows.filter((r) => r.reservation_status === 'ACTIVE');
        const waitingReservations = resRows.rows.filter((r) => r.reservation_status === 'WAITING');

        // Update order status
        await client.query("UPDATE orders SET order_status = 'CANCELLED' WHERE order_id = $1;", [orderId]);

        // Update reservations
        if (hasWaitlistSchema) {
          await client.query(
            "UPDATE reservations SET reservation_status = 'RELEASED', expires_at = NULL WHERE order_id = $1 AND reservation_status IN ('ACTIVE', 'WAITING');",
            [orderId]
          );
        } else {
          await client.query(
            "UPDATE reservations SET reservation_status = 'RELEASED' WHERE order_id = $1 AND reservation_status = 'ACTIVE';",
            [orderId]
          );
        }

        const releasedProductIds = [];
        if (activeReservations.length > 0) {
          const inventoryById = await lockInventoryRows(client, getOrderedProductIds(activeReservations));

          for (const item of activeReservations) {
            const currentInv = inventoryById.get(item.product_id);
            const newReserved = Math.max(0, currentInv.reserved_qty - item.quantity);
            const newAvailable = currentInv.available_qty + item.quantity;
            currentInv.reserved_qty = newReserved;
            currentInv.available_qty = newAvailable;

            await client.query(
              "UPDATE inventory SET available_qty = $1, reserved_qty = $2, updated_at = NOW() WHERE product_id = $3;",
              [newAvailable, newReserved, item.product_id]
            );

            const txRes = await client.query(`
              INSERT INTO stock_transactions (product_id, user_id, transaction_type, quantity, reference_id, description)
              VALUES ($1, $2, 'CANCELLATION', $3, $4, 'Order cancelled, reserved units released')
              RETURNING transaction_id;
            `, [item.product_id, verifiedUserId, item.quantity, `ORD-${orderId}`]);

            await client.query(`
              INSERT INTO stock_ledger (transaction_id, product_id, quantity_change, available_after, reserved_after, damaged_after, quarantine_after)
              VALUES ($1, $2, 0, $3, $4, $5, $6);
            `, [txRes.rows[0].transaction_id, item.product_id, newAvailable, newReserved, currentInv.damaged_qty, currentInv.quarantine_qty]);

            releasedProductIds.push(item.product_id);
          }
        }

        if (hasWaitlistSchema && waitingReservations.length > 0) {
          const waitingResIds = waitingReservations.map((r) => r.reservation_id);
          await client.query(
            "DELETE FROM reservation_queue WHERE reservation_id = ANY($1::bigint[]);",
            [waitingResIds]
          );
          for (const pid of getOrderedProductIds(waitingReservations)) {
            await rebalanceProductQueue(client, pid);
          }
        }

        await client.query(`
          INSERT INTO audit_logs (user_id, action, details)
          VALUES ($1, 'ORDER_CANCELLED', $2);
        `, [
          verifiedUserId,
          `Cancelled order ORD-2026-${orderId}${performedBy ? ` (by ${performedBy})` : ''}. ${
            activeReservations.length > 0 ? "Released reserved inventory." : "Removed from waitlist queue."
          }`,
        ]);

        let promotedOrders = [];
        if (hasWaitlistSchema && releasedProductIds.length > 0) {
          promotedOrders = await promoteEligibleWaitlistOrders(
            client,
            [...new Set(releasedProductIds)],
            verifiedUserId,
            performedBy
          );
        }

        return {
          id: orderId,
          orderNumber: `ORD-2026-${String(orderId).padStart(3, '0')}`,
          status: 'CANCELLED',
          promotedOrders,
        };
          }
        );
      }, { mapError: mapDbError });
    },

    async expireReservations({ now = null, userId = null, performedBy = null } = {}) {
      return executeWithConcurrencyRetry(databasePool, async (client) => {
        if (!(await isWaitlistSchemaAvailable(client))) {
          throw createWaitlistUnavailableError();
        }
        const verifiedUserId = await resolveDbUserId(client, userId);
        const cutoff = now ? new Date(now) : null;
        const params = cutoff ? [cutoff] : [];
        const timeClause = cutoff ? "$1" : "NOW()";

        const overdueRes = await client.query(
          `SELECT reservation_id, order_id, product_id, quantity
           FROM reservations
           WHERE reservation_status = 'WAITING'
             AND expires_at IS NOT NULL
             AND expires_at <= ${timeClause}
           ORDER BY product_id ASC, reservation_id ASC
           FOR UPDATE;`,
          params
        );

        if (overdueRes.rows.length === 0) {
          return { expired: [], cancelledOrders: [], promoted: [] };
        }

        const affectedOrderIds = [...new Set(overdueRes.rows.map((r) => Number(r.order_id)))];

        // Lock parent PENDING orders and all WAITING reservations belonging to those orders
        await client.query(
          "SELECT order_id FROM orders WHERE order_id = ANY($1::bigint[]) ORDER BY order_id ASC FOR UPDATE;",
          [affectedOrderIds]
        );

        const allOrderWaitingRes = await client.query(
          `SELECT reservation_id, order_id, product_id, quantity
           FROM reservations
           WHERE order_id = ANY($1::bigint[])
             AND reservation_status = 'WAITING'
           ORDER BY product_id ASC, reservation_id ASC
           FOR UPDATE;`,
          [affectedOrderIds]
        );

        const expiredIds = allOrderWaitingRes.rows.map((r) => r.reservation_id);
        await client.query(
          `UPDATE reservations
           SET reservation_status = 'EXPIRED', expires_at = NULL
           WHERE reservation_id = ANY($1::bigint[]);`,
          [expiredIds]
        );

        await client.query(
          "DELETE FROM reservation_queue WHERE reservation_id = ANY($1::bigint[]);",
          [expiredIds]
        );

        for (const pid of getOrderedProductIds(allOrderWaitingRes.rows)) {
          await rebalanceProductQueue(client, pid);
        }

        // Cancel affected PENDING orders so expired orders cannot remain confirmable
        const cancelledRes = await client.query(
          `UPDATE orders
           SET order_status = 'CANCELLED'
           WHERE order_id = ANY($1::bigint[])
             AND order_status = 'PENDING'
           RETURNING order_id;`,
          [affectedOrderIds]
        );
        const cancelledOrders = cancelledRes.rows.map((r) => Number(r.order_id));

        await client.query(
          `INSERT INTO audit_logs (user_id, action, details)
           VALUES ($1, 'RESERVATION_EXPIRED', $2);`,
          [
            verifiedUserId,
            `Expired ${expiredIds.length} overdue WAITING reservation(s) across ${cancelledOrders.length} order(s)${performedBy ? ` (by ${performedBy})` : ""}.`,
          ]
        );

        return {
          expired: expiredIds,
          cancelledOrders,
          promoted: [],
        };
      }, { mapError: mapDbError });
    },

    async getReservationQueue(productId) {
      const id = Number(productId);
      if (!Number.isSafeInteger(id) || id < 1) {
        throw new TypeError("productId must be a positive integer");
      }
      try {
        if (!(await isWaitlistSchemaAvailable(databasePool))) {
          throw createWaitlistUnavailableError();
        }
        const result = await databasePool.query(
          `SELECT q.reservation_id, q.product_id, q.queue_position, q.enqueued_at,
                  r.order_id, r.quantity, r.reservation_status, r.expires_at
           FROM reservation_queue q
           JOIN reservations r ON r.reservation_id = q.reservation_id
           WHERE q.product_id = $1
             AND r.reservation_status = 'WAITING'
           ORDER BY q.queue_position ASC, q.reservation_id ASC;`,
          [id]
        );

        // Project through P2 FIFOReservationQueue to guarantee consistent queue structure
        const fifo = new FIFOReservationQueue();
        for (const row of result.rows) {
          fifo.enqueue({
            reservation_id: Number(row.reservation_id),
            product_id: Number(row.product_id),
            quantity: Number(row.quantity),
            order_id: Number(row.order_id),
            reservation_status: row.reservation_status,
            expires_at: row.expires_at,
            enqueued_at: row.enqueued_at,
          });
        }

        const queue = fifo.toArray(id);
        return {
          productId: id,
          count: queue.length,
          queue,
        };
      } catch (error) {
        throw mapDbError(error);
      }
    },

    async processReturn({ orderId, productId, sku, productSku, quantity, disposition = "RESTOCK", reason = "Customer return", userId = null, performedBy = null, actorRole = null, strictAttribution = false, idempotencyKey = null }) {
      const qty = parseInt(quantity, 10);
      if (!Number.isInteger(qty) || qty <= 0) throw new Error("Return quantity must be a positive integer.");
      const normalizedDisposition = typeof disposition === "string" ? disposition.toUpperCase() : "";
      if (!["RESTOCK", "DAMAGED", "QUARANTINE"].includes(normalizedDisposition)) {
        const err = new Error("Disposition must be RESTOCK, DAMAGED, or QUARANTINE.");
        err.code = "INVALID_DISPOSITION";
        err.statusCode = 400;
        throw err;
      }

      return executeWithConcurrencyRetry(databasePool, async (client) => {
        const verifiedUserId = await resolveDbUserId(client, { userId, performedBy, actorRole, strictAttribution });
        return withIdempotency(
          client,
          {
            operationType: "RETURN",
            idempotencyKey,
            actorScope: performedBy || (verifiedUserId ? String(verifiedUserId) : "system"),
            actorUserId: verifiedUserId,
            payload: { orderId: String(orderId), productId: productId ?? null, sku: sku || productSku || null, quantity: qty, disposition: normalizedDisposition, reason },
          },
          async () => {

        // Lock order row to prevent concurrent race conditions
        const orderRes = await client.query(
          "SELECT order_id, order_status FROM orders WHERE order_id = $1 FOR UPDATE;",
          [orderId]
        );
        if (orderRes.rows.length === 0) throw new Error(`Order ${orderId} not found.`);
        if (orderRes.rows[0].order_status !== 'CONFIRMED' && orderRes.rows[0].order_status !== 'COMPLETED') {
          throw new Error(`Returns can only be processed on CONFIRMED or COMPLETED orders.`);
        }

        let targetProductId = productId;
        const targetSku = sku || productSku;
        if (!targetProductId && targetSku) {
          const pRes = await client.query("SELECT product_id FROM products WHERE stock_code = $1;", [targetSku]);
          if (pRes.rows.length > 0) targetProductId = pRes.rows[0].product_id;
        }

        const itemRes = await client.query(
          "SELECT order_item_id, quantity FROM order_items WHERE order_id = $1 AND product_id = $2 ORDER BY order_item_id ASC LIMIT 1 FOR UPDATE;",
          [orderId, targetProductId]
        );
        if (itemRes.rows.length === 0) throw new Error(`Product ${targetProductId || targetSku} is not part of order ${orderId}.`);

        // Check already-returned quantity to prevent duplicate returns or over-returns
        const prevReturnsRes = await client.query(
          `SELECT (
             COALESCE((SELECT SUM(quantity) FROM public.stock_returns WHERE order_item_id = $1), 0)
             + COALESCE((SELECT SUM(quantity) FROM public.stock_transactions
                         WHERE order_item_id IS NULL AND reference_id = $2
                           AND product_id = $3 AND transaction_type = 'RETURN'), 0)
           )::int AS already_returned;`,
          [itemRes.rows[0].order_item_id, `ORD-${orderId}`, targetProductId]
        );
        const alreadyReturned = prevReturnsRes.rows[0]?.already_returned || 0;
        const remainingReturnable = itemRes.rows[0].quantity - alreadyReturned;

        if (qty > remainingReturnable) {
          throw new Error(`Return quantity (${qty}) exceeds remaining returnable quantity (${remainingReturnable}). Already returned: ${alreadyReturned}.`);
        }

        // Lock inventory via P3 mutual exclusion helper and restore available stock
        const lockedInventory = await lockInventoryRows(client, [targetProductId]);
        const currentInv = lockedInventory.get(targetProductId);
        const newAvailable = currentInv.available_qty + (normalizedDisposition === "RESTOCK" ? qty : 0);
        const newDamaged = (currentInv.damaged_qty || 0) + (normalizedDisposition === "DAMAGED" ? qty : 0);
        const newQuarantine = (currentInv.quarantine_qty || 0) + (normalizedDisposition === "QUARANTINE" ? qty : 0);

        await client.query(
          "UPDATE inventory SET available_qty = $1, damaged_qty = $2, quarantine_qty = $3, updated_at = NOW() WHERE product_id = $4;",
          [newAvailable, newDamaged, newQuarantine, targetProductId]
        );

        // Record RETURN transaction
        const txRes = await client.query(`
          INSERT INTO stock_transactions (product_id, user_id, transaction_type, quantity, reference_id, description, order_item_id)
          VALUES ($1, $2, 'RETURN', $3, $4, $5, $6)
          RETURNING transaction_id;
        `, [targetProductId, verifiedUserId, qty, `ORD-${orderId}`, reason || "Return processed", itemRes.rows[0].order_item_id]);

        await client.query(`
          INSERT INTO public.stock_returns (transaction_id, order_item_id, quantity, disposition, reason)
          VALUES ($1, $2, $3, $4, $5);
        `, [txRes.rows[0].transaction_id, itemRes.rows[0].order_item_id, qty, normalizedDisposition, reason || "Return processed"]);

        // Record stock_ledger
        await client.query(`
          INSERT INTO stock_ledger (transaction_id, product_id, quantity_change, available_after, reserved_after, damaged_after, quarantine_after)
          VALUES ($1, $2, $3, $4, $5, $6, $7);
        `, [txRes.rows[0].transaction_id, targetProductId, normalizedDisposition === "RESTOCK" ? qty : 0, newAvailable, currentInv.reserved_qty, newDamaged, newQuarantine]);

        // Audit log
        await client.query(`
          INSERT INTO audit_logs (user_id, action, details)
          VALUES ($1, 'RETURN_PROCESSED', $2);
        `, [verifiedUserId, `Processed return of ${qty} units for order ORD-2026-${orderId}${performedBy ? ` (by ${performedBy})` : ''}. Reason: ${reason}`]);

        const prodRes = await client.query(
          "SELECT product_id, stock_code, description FROM products WHERE product_id = $1;",
          [targetProductId]
        );
        const prod = prodRes.rows[0];

        return {
          productId: targetProductId,
          sku: prod?.stock_code || "",
          name: prod?.description || "",
          on_hand: newAvailable + currentInv.reserved_qty,
          reserved: currentInv.reserved_qty,
          available: newAvailable,
          damaged: newDamaged,
          quarantine: newQuarantine,
          disposition: normalizedDisposition,
          returnedQuantity: qty,
          availableAfter: newAvailable,
        };
          }
        );
      }, { mapError: mapDbError });
    },

    async updateProduct({ id, sku, name, unit_price }) {
      const client = await databasePool.connect();
      try {
        await client.query("BEGIN;");
        const normalizedSku = typeof sku === "string" && sku.trim() ? sku.trim() : null;
        const normalizedName = typeof name === "string" && name.trim() ? name.trim() : null;
        const res = await client.query(`
          UPDATE products
          SET stock_code = COALESCE($1, stock_code),
              description = COALESCE($2, description),
              unit_price = COALESCE($3, unit_price)
          WHERE product_id = $4 OR ($4 IS NULL AND stock_code = $5)
          RETURNING product_id AS id, stock_code AS sku, description AS name, unit_price::text AS unit_price, created_at;
        `, [normalizedSku, normalizedName, unit_price ?? null, id || null, normalizedSku]);
        if (res.rows.length === 0) {
          const err = new Error("Product not found.");
          err.code = "PRODUCT_NOT_FOUND";
          err.statusCode = 404;
          throw err;
        }
        await client.query("COMMIT;");
        return res.rows[0];
      } catch (error) {
        await client.query("ROLLBACK;");
        throw mapDbError(error);
      } finally {
        client.release();
      }
    },

    async deleteProduct({ id, userId = null, performedBy = null, actorRole = null, strictAttribution = false }) {
      const productId = Number(id);
      if (!Number.isInteger(productId) || productId < 1 || productId > 2147483647) {
        const err = new Error("Product ID must be a positive integer.");
        err.code = "INVALID_PRODUCT_ID";
        err.statusCode = 400;
        throw err;
      }

      const client = await databasePool.connect();
      try {
        await client.query("BEGIN;");
        const verifiedUserId = await resolveDbUserId(client, { userId, performedBy, actorRole, strictAttribution });

        const prodRes = await client.query(
          "SELECT product_id, stock_code, description FROM products WHERE product_id = $1 FOR UPDATE;",
          [productId]
        );
        if (prodRes.rows.length === 0) {
          const err = new Error("Product not found.");
          err.code = "PRODUCT_NOT_FOUND";
          err.statusCode = 404;
          throw err;
        }
        const product = prodRes.rows[0];

        const invRes = await client.query(
          "SELECT available_qty, reserved_qty FROM inventory WHERE product_id = $1 FOR UPDATE;",
          [productId]
        );
        const inv = invRes.rows[0];
        if (inv && (Number(inv.available_qty) > 0 || Number(inv.reserved_qty) > 0)) {
          const err = new Error("Product cannot be deleted while inventory quantities are non-zero.");
          err.code = "PRODUCT_IN_USE";
          err.statusCode = 409;
          throw err;
        }

        const refRes = await client.query(`
          SELECT
            EXISTS (SELECT 1 FROM order_items WHERE product_id = $1) AS has_orders,
            EXISTS (SELECT 1 FROM reservations WHERE product_id = $1) AS has_reservations,
            EXISTS (SELECT 1 FROM stock_transactions WHERE product_id = $1) AS has_transactions,
            EXISTS (SELECT 1 FROM stock_ledger WHERE product_id = $1) AS has_ledger;
        `, [productId]);
        const refs = refRes.rows[0];
        if (refs?.has_orders || refs?.has_reservations || refs?.has_transactions || refs?.has_ledger) {
          const err = new Error("Product cannot be deleted because historical orders, reservations, or stock ledger records reference it.");
          err.code = "PRODUCT_IN_USE";
          err.statusCode = 409;
          throw err;
        }

        await client.query("DELETE FROM inventory WHERE product_id = $1;", [productId]);
        await client.query("DELETE FROM products WHERE product_id = $1;", [productId]);
        await client.query(
          `INSERT INTO audit_logs (user_id, action, details)
           VALUES ($1, 'PRODUCT_DELETED', $2);`,
          [verifiedUserId, `Deleted unreferenced zero-stock product "${product.description}" (${product.stock_code}, ID ${productId})${performedBy ? ` (by ${performedBy})` : ""}.`]
        );

        await client.query("COMMIT;");
        return { id: productId, sku: product.stock_code, name: product.description, deleted: true };
      } catch (error) {
        try {
          await client.query("ROLLBACK;");
        } catch {
          // Preserve original error
        }
        throw mapDbError(error);
      } finally {
        client.release();
      }
    },

    async listOrders({ customerName } = {}) {
      try {
        const hasWaitlistSchema = await isWaitlistSchemaAvailable(databasePool);
        const waitlistSelect = hasWaitlistSchema
          ? `EXISTS (
              SELECT 1 FROM reservations r
              WHERE r.order_id = o.order_id AND r.reservation_status = 'WAITING'
            ) AS waitlisted,
            COALESCE((
              SELECT JSON_AGG(
                JSON_BUILD_OBJECT(
                  'productId', r.product_id,
                  'reservationId', r.reservation_id,
                  'queuePosition', rq.queue_position,
                  'expiresAt', r.expires_at
                ) ORDER BY rq.queue_position ASC, r.reservation_id ASC
              )
              FROM reservations r
              JOIN reservation_queue rq ON rq.reservation_id = r.reservation_id
              WHERE r.order_id = o.order_id AND r.reservation_status = 'WAITING'
            ), '[]'::json) AS "queuePositions",`
          : `FALSE AS waitlisted,
            '[]'::json AS "queuePositions",`;

        const result = await databasePool.query(`
          SELECT
            o.order_id AS id,
            'ORD-2026-' || LPAD(o.order_id::text, 3, '0') AS "orderNumber",
            o.customer_name AS "customerName",
            o.order_status AS status,
            o.created_at AS "createdAt",
            ${waitlistSelect}
            COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS "totalAmount",
            COALESCE(
              JSON_AGG(
                JSON_BUILD_OBJECT(
                  'orderItemId', oi.order_item_id,
                  'productId', oi.product_id,
                  'productSku', p.stock_code,
                  'productName', p.description,
                  'quantity', oi.quantity,
                  'unitPrice', oi.unit_price::text
                )
              ) FILTER (WHERE oi.order_item_id IS NOT NULL),
              '[]'::json
            ) AS items
          FROM orders o
          LEFT JOIN order_items oi ON o.order_id = oi.order_id
          LEFT JOIN products p ON oi.product_id = p.product_id
          WHERE ($1::text IS NULL OR o.customer_name = $1)
          GROUP BY o.order_id, o.customer_name, o.order_status, o.created_at
          ORDER BY o.order_id DESC;
        `, [customerName || null]);
        return result.rows;
      } catch (error) {
        throw mapDbError(error);
      }
    },

    async getOrderById(orderId) {
      try {
        const id = Number(orderId);
        if (!Number.isInteger(id)) return null;
        const hasWaitlistSchema = await isWaitlistSchemaAvailable(databasePool);
        const waitlistSelect = hasWaitlistSchema
          ? `EXISTS (
              SELECT 1 FROM reservations r
              WHERE r.order_id = o.order_id AND r.reservation_status = 'WAITING'
            ) AS waitlisted,
            COALESCE((
              SELECT JSON_AGG(
                JSON_BUILD_OBJECT(
                  'productId', r.product_id,
                  'reservationId', r.reservation_id,
                  'queuePosition', rq.queue_position,
                  'expiresAt', r.expires_at
                ) ORDER BY rq.queue_position ASC, r.reservation_id ASC
              )
              FROM reservations r
              JOIN reservation_queue rq ON rq.reservation_id = r.reservation_id
              WHERE r.order_id = o.order_id AND r.reservation_status = 'WAITING'
            ), '[]'::json) AS "queuePositions",`
          : `FALSE AS waitlisted,
            '[]'::json AS "queuePositions",`;

        const result = await databasePool.query(`
          SELECT
            o.order_id AS id,
            'ORD-2026-' || LPAD(o.order_id::text, 3, '0') AS "orderNumber",
            o.customer_name AS "customerName",
            o.order_status AS status,
            o.created_at AS "createdAt",
            ${waitlistSelect}
            COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS "totalAmount",
            COALESCE(
              JSON_AGG(
                JSON_BUILD_OBJECT(
                  'orderItemId', oi.order_item_id,
                  'productId', oi.product_id,
                  'productSku', p.stock_code,
                  'productName', p.description,
                  'quantity', oi.quantity,
                  'unitPrice', oi.unit_price::text
                )
              ) FILTER (WHERE oi.order_item_id IS NOT NULL),
              '[]'::json
            ) AS items
          FROM orders o
          LEFT JOIN order_items oi ON o.order_id = oi.order_id
          LEFT JOIN products p ON oi.product_id = p.product_id
          WHERE o.order_id = $1
          GROUP BY o.order_id, o.customer_name, o.order_status, o.created_at;
        `, [id]);
        return result.rows[0] || null;
      } catch (error) {
        throw mapDbError(error);
      }
    },

    async listCustomerProducts({ query = "", limit = 100, offset = 0 } = {}) {
      try {
        const searchPattern = query && query.trim() ? `%${query.trim()}%` : null;
        const safeLimit = Math.min(Math.max(1, Number(limit) || 100), 500);
        const safeOffset = Math.max(0, Number(offset) || 0);

        const result = await databasePool.query(`
          SELECT
            p.product_id AS id,
            p.stock_code AS sku,
            p.description AS name,
            p.unit_price::text AS unit_price,
            COALESCE(i.available_qty, 0) AS available,
            (COALESCE(i.available_qty, 0) > 0) AS in_stock
          FROM products p
          LEFT JOIN inventory i ON p.product_id = i.product_id
          WHERE ($1::text IS NULL OR p.stock_code ILIKE $1 OR p.description ILIKE $1)
          ORDER BY p.product_id ASC
          LIMIT $2 OFFSET $3;
        `, [searchPattern, safeLimit, safeOffset]);
        return result.rows;
      } catch (error) {
        throw mapDbError(error);
      }
    },

    async getCustomerProductById(productId) {
      try {
        const id = Number(productId);
        const isNumeric = Number.isInteger(id) && id > 0;
        const result = await databasePool.query(`
          SELECT
            p.product_id AS id,
            p.stock_code AS sku,
            p.description AS name,
            p.unit_price::text AS unit_price,
            COALESCE(i.available_qty, 0) AS available,
            (COALESCE(i.available_qty, 0) > 0) AS in_stock
          FROM products p
          LEFT JOIN inventory i ON p.product_id = i.product_id
          WHERE ($1::boolean AND p.product_id = $2) OR p.stock_code = $3;
        `, [isNumeric, isNumeric ? id : -1, String(productId)]);
        return result.rows[0] || null;
      } catch (error) {
        throw mapDbError(error);
      }
    },

    async listStockLedger() {
      try {
        const result = await databasePool.query(`
          SELECT
            l.ledger_id AS id,
            l.transaction_id AS "transactionId",
            st.transaction_type AS type,
            p.product_id AS "productId",
            p.stock_code AS "productSku",
            p.description AS "productName",
            l.quantity_change AS "quantityChange",
            l.available_after AS "availableAfter",
            l.reserved_after AS "reservedAfter",
            COALESCE(u.username, 'system') AS "performedBy",
            l.created_at AS "createdAt",
            COALESCE(st.description, '') AS description
          FROM stock_ledger l
          JOIN stock_transactions st ON l.transaction_id = st.transaction_id
          JOIN products p ON l.product_id = p.product_id
          LEFT JOIN users u ON st.user_id = u.user_id
          ORDER BY l.ledger_id DESC;
        `);
        return result.rows;
      } catch (error) {
        throw mapDbError(error);
      }
    },

    async listAuditLogs() {
      try {
        const result = await databasePool.query(`
          SELECT
            a.audit_id AS id,
            a.action,
            a.details,
            COALESCE(u.username, 'system') AS "performedBy",
            a.created_at AS "createdAt"
          FROM audit_logs a
          LEFT JOIN users u ON a.user_id = u.user_id
          ORDER BY a.audit_id DESC;
        `);
        return result.rows;
      } catch (error) {
        throw mapDbError(error);
      }
    },

    async getDashboardKpis() {
      try {
        const result = await databasePool.query(`
          SELECT
            COUNT(p.product_id)::int AS products,
            COALESCE(SUM(i.available_qty + i.reserved_qty), 0)::int AS "onHand",
            COALESCE(SUM(i.reserved_qty), 0)::int AS reserved,
            COALESCE(SUM(i.available_qty), 0)::int AS available,
            COUNT(CASE WHEN (COALESCE(i.available_qty, 0) + COALESCE(i.reserved_qty, 0)) <= 10 THEN 1 END)::int AS "lowStock"
          FROM products p
          LEFT JOIN inventory i ON p.product_id = i.product_id;
        `);
        return result.rows[0];
      } catch (error) {
        throw mapDbError(error);
      }
    },
  };
}

export const defaultP1Operations = createP1Operations();
