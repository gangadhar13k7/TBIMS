# P1 Transaction Contract Gaps

This document records the investigation of P1 transaction contract requirements against the existing TBIMS codebase ([`backend/src/engines/dbms/p1-operations.js`](../backend/src/engines/dbms/p1-operations.js), [`backend/src/routes/orders.js`](../backend/src/routes/orders.js), [`backend/src/routes/shop.js`](../backend/src/routes/shop.js), [`backend/src/routes/inventory.js`](../backend/src/routes/inventory.js), and [`backend/src/middleware/error-handler.js`](../backend/src/middleware/error-handler.js)).

---

## 1. Summary Matrix

| Requirement | Current Status | Current Mechanism | Missing Dependency |
|---|---|---|---|
| **Database-persisted idempotency** | **Partially implemented (in-memory only)** | `POST /api/shop/checkout` uses an in-memory `Map` (`idempotencyCache`, max 1000 entries) in `shop.js`. Other stock-changing routes have no idempotency check. | Requires a P1-owned PostgreSQL `idempotency_keys` table + transactional check/save inside `p1-operations.js`. |
| **Consistent typed business error codes** | **Partially implemented** | `p1-operations.js` `mapDbError` sets `.code` for PostgreSQL errors (`DUPLICATE_KEY`, `CONSTRAINT_VIOLATION`, `FOREIGN_KEY_VIOLATION`, `DEADLOCK_DETECTED`, `DATABASE_UNAVAILABLE`), but business rejections throw plain `Error` without `.code`. | Incoming P1 engine must attach stable `.code` values (e.g., `INSUFFICIENT_STOCK`, `ORDER_NOT_FOUND`, `PRODUCT_NOT_FOUND`, `INVALID_ORDER_STATE`, `RETURN_LIMIT_EXCEEDED`) while preserving messages expected by P3 tests. |
| **Failed-operation audit logging** | **Missing** | `p1-operations.js` writes `audit_logs` inside the same `BEGIN ... COMMIT` transaction; on `ROLLBACK`, no audit record is persisted. | Requires P1/P4 agreement on failed-action names and a post-rollback `INSERT INTO audit_logs` helper using a fresh pool query. |

---

## 2. Database-Persisted Idempotency

### Current State
- [`backend/src/routes/shop.js`](../backend/src/routes/shop.js#L6-L109) uses an in-memory `Map` (`idempotencyCache`) keyed by `${req.user.username}:${key}`. It is lost on server restart and not shared across multiple backend instances.
- `POST /api/inventory/receive`, `POST /api/orders`, `POST /api/orders/:id/confirm`, `POST /api/orders/:id/cancel`, and `POST /api/orders/:id/return` do not accept or persist idempotency keys.

### Required Database Structure (Pending Incoming P1 ZIP)
Do **not** create this table until reconciled with the incoming P1 deliverable. A persistent implementation requires:
1. A dedicated `idempotency_keys` table with:
   - `idempotency_key` + `scope` (or `actor` + `endpoint`) with a `UNIQUE` constraint.
   - `request_hash` (to detect conflicting payload reuse with the same key).
   - `response_status` and `response_body` (`JSONB`) for deterministic replay.
   - `created_at` (and optional `expires_at`).
2. Transactional execution inside P1 (`BEGIN` → insert/lock idempotency key → perform stock mutation → store response → `COMMIT`).

---

## 3. Typed Business Error Codes

### Current State
- `p1-operations.js` `mapDbError` maps PostgreSQL `SQLSTATE` codes (`23505` → `DUPLICATE_KEY`, `23514`/`23502` → `CONSTRAINT_VIOLATION`, `23503` → `FOREIGN_KEY_VIOLATION`, `40P01` → `DEADLOCK_DETECTED`, `08*`/`ECONNREFUSED` → `DATABASE_UNAVAILABLE`).
- Safe non-breaking mappings have been added in `product-service.js` (`DUPLICATE_KEY` → `DUPLICATE_SKU`, `CONSTRAINT_VIOLATION` → `INVALID_PRODUCT_INPUT`) and `error-handler.js` (`DATABASE_UNAVAILABLE` → `503`, `DEADLOCK_DETECTED` → `409`, `INSUFFICIENT_STOCK` → `409`, `CONSTRAINT_VIOLATION` → `400`, `FOREIGN_KEY_VIOLATION` → `400`).
- However, business-rule rejections inside `p1-operations.js` (`Insufficient available stock...`, `Order ... not found`, `Order cannot be confirmed...`, `Return quantity exceeds...`) still throw plain `Error` instances without `.code`, so Express returns `500 INTERNAL_SERVER_ERROR` for those cases.

### Integration Note
When updating or replacing `p1-operations.js` with the incoming P1 ZIP, preserve the `"Insufficient available stock"` substring in `reserveOrder` error messages, as P3's [`ConcurrencyHarness`](../backend/src/engines/os/concurrency-harness.js#L123) and [`RecoveryTester`](../backend/src/engines/os/recovery-tester.js#L177) assert on it.

---

## 4. Audit Logging for Failed Operations

### How It Fits the Existing Architecture
Per [`docs/ENGINE_CONTRACT.md`](../docs/ENGINE_CONTRACT.md#L32), failed attempts may be recorded in `audit_logs` **after** the business transaction rolls back:
1. Execute `await client.query("ROLLBACK;")` in the `catch` block.
2. Call a non-throwing helper (e.g., `recordFailedAudit(databasePool, { userId, action, details })`) using `databasePool.query(...)` *outside* the rolled-back transaction so the failed-attempt record persists without leaking connection state.
3. Agree with P1/P3 on whether synthetic concurrency stress tests should opt out or tag failed-audit entries so `audit_logs` is not flooded during benchmarks.
