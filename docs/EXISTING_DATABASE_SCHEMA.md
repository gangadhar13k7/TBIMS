# Existing Authoritative Database Schema (Code-Verified)

**Status:** Observed from existing `backend/src/engines/dbms/p1-operations.js`, `backend/src/engines/os/*`, and `backend/scripts/*` against the normalized PostgreSQL database (`inventory_db` / `inventory_test`).  
**Note:** The untracked single-table migration [`database/migrations/001_create_products.sql`](../database/migrations/001_create_products.sql) (`id, sku, name, category, unit_price, on_hand, reserved`) is **not** the authoritative schema used by the active TBIMS application and is excluded from this specification.

---

## 1. Confirmed Core Tables & Columns

Only columns, types, and relationships directly observed in active SQL queries are listed below. Exact PostgreSQL column types, `CHECK` constraints, indexes, and triggers not visible in application SQL are marked **Requires Verification** (to be confirmed against the incoming P1 teammate ZIP / live `\d+` DDL).

### `products`
Referenced in `p1-operations.js`, `fixture-manager.js`, `inspect-db.js`:
- `product_id` — Primary Key (integer/serial/identity, referenced in `ORDER BY p.product_id`, `WHERE product_id = $1`, and foreign keys)
- `stock_code` — Unique SKU string (queried by `WHERE stock_code = $1`)
- `description` — Product name/description text
- `unit_price` — Numeric/decimal price (cast with `unit_price::text`)
- `created_at` — Timestamp

*Requires Verification:* Exact `VARCHAR`/`TEXT` lengths, `NUMERIC(p,s)` precision/scale, `NOT NULL` and `UNIQUE` constraint names, and `CHECK` constraints.

### `inventory`
Referenced in `p1-operations.js`, `fixture-manager.js`, `concurrency-harness.js`, `recovery-tester.js`:
- `product_id` — Primary Key / Foreign Key → `products(product_id)` (used with `ON CONFLICT (product_id)` in `fixture-manager.js` and `WHERE product_id = $1 FOR UPDATE`)
- `available_qty` — Integer (available units excluding reservations; physical `on_hand` is derived as `available_qty + reserved_qty`)
- `reserved_qty` — Integer (units held for `PENDING` orders)
- `updated_at` — Timestamp (`NOW()` on updates)

*Requires Verification:* `CHECK` constraints enforcing `available_qty >= 0` and `reserved_qty >= 0` (observed indirectly via `recovery-tester.js` inserting `-99` to trigger a constraint rollback).

### `orders`
Referenced in `p1-operations.js`:
- `order_id` — Primary Key (integer)
- `customer_name` — Text (`customer_name`)
- `order_status` — Text/enum (`'PENDING'`, `'CONFIRMED'`, `'CANCELLED'`, `'COMPLETED'`)
- `created_at` — Timestamp

*Requires Verification:* Allowed `order_status` values and `CHECK` constraint definition.

### `order_items`
Referenced in `p1-operations.js`, `fixture-manager.js`:
- `order_item_id` — Primary Key (referenced in `listOrders` / `getOrderById`)
- `order_id` — Foreign Key → `orders(order_id)`
- `product_id` — Foreign Key → `products(product_id)`
- `quantity` — Integer
- `unit_price` — Numeric/decimal

### `reservations`
Referenced in `p1-operations.js`, `fixture-manager.js`, `recovery-tester.js`:
- `order_id` — Foreign Key → `orders(order_id)`
- `product_id` — Foreign Key → `products(product_id)`
- `quantity` — Integer
- `reservation_status` — Text/enum (`'ACTIVE'`, `'CONFIRMED'`, `'RELEASED'` observed in `p1-operations.js`)

*Requires Verification:* Primary key column name (e.g., `reservation_id`) and any `created_at`/`updated_at` columns.

### `stock_transactions`
Referenced in `p1-operations.js`:
- `transaction_id` — Primary Key (integer, returned via `RETURNING transaction_id`)
- `product_id` — Foreign Key → `products(product_id)`
- `user_id` — Nullable Foreign Key → `users(user_id)`
- `transaction_type` — Text/enum (`'PURCHASE'`, `'SALE'`, `'CANCELLATION'`, `'RETURN'` observed in `p1-operations.js`)
- `quantity` — Integer
- `reference_id` — Text (e.g., `'ORD-<orderId>'` or intake reference string)
- `description` — Text

*Requires Verification:* `created_at` column, `CHECK` constraints on `transaction_type` and `quantity`.

### `stock_ledger` (Append-Only)
Referenced in `p1-operations.js`, `fixture-manager.js`:
- `ledger_id` — Primary Key (`ORDER BY l.ledger_id DESC`)
- `transaction_id` — Foreign Key → `stock_transactions(transaction_id)`
- `product_id` — Foreign Key → `products(product_id)`
- `quantity_change` — Integer (`+qty` on purchase/return, `-qty` on sale, `0` on reservation release)
- `available_after` — Integer
- `reserved_after` — Integer
- `created_at` — Timestamp

*Requires Verification:* Any database triggers enforcing append-only immutability (preventing `UPDATE`/`DELETE`).

### `audit_logs`
Referenced in `p1-operations.js`:
- `audit_id` — Primary Key (`ORDER BY a.audit_id DESC`)
- `user_id` — Nullable Foreign Key → `users(user_id)`
- `action` — Text (e.g., `'STOCK_RECEIVED'`, `'ORDER_CREATED'`, `'ORDER_CONFIRMED'`, `'ORDER_CANCELLED'`, `'RETURN_PROCESSED'`)
- `details` — Text
- `created_at` — Timestamp

### `users`
Referenced in `p1-operations.js` (`resolveDbUserId`, `listStockLedger`, `listAuditLogs`):
- `user_id` — Primary Key (integer)
- `username` — Text (joined in `listStockLedger` and `listAuditLogs`)

*Note:* Authentication credentials are currently stored in `AUTH_USERS` (`backend/.env`), not queried from `users` during login.

---

## 2. Historical / Staging Tables (Read-Only Verification)

Listed as required/observed tables in `backend/scripts/check-database.js` and `docs/LIVE_SYSTEM_VERIFICATION.md` (not mutated by `p1-operations.js`):
- `historical_customers`
- `historical_invoices`
- `historical_products`
- `historical_invoice_items` (observed column: `historical_item_id`, `quantity`, `unit_price`)
- `online_retail_staging` (observed in `LIVE_SYSTEM_VERIFICATION.md` `/api/health/db` output)

---

## 3. Entity Relationships (Observed)

```
products (1) ──── (1) inventory
products (1) ──── (*) order_items (*) ──── (1) orders
products (1) ──── (*) reservations (*) ─── (1) orders
products (1) ──── (*) stock_transactions ── (1) stock_ledger
users    (1) ──── (*) stock_transactions
users    (1) ──── (*) audit_logs
```

---

## 4. Schema Divergence Note (Non-Authoritative Candidate)

The following files use an incompatible single-table `products` schema (`id, sku, name, category, unit_price, on_hand, reserved`) and are **not** wired into any active Express route or P3 test:
- [`database/migrations/001_create_products.sql`](../database/migrations/001_create_products.sql)
- [`backend/src/engines/dbms/products.js`](../backend/src/engines/dbms/products.js)
- [`backend/tests/product-db.test.js`](../backend/tests/product-db.test.js)
