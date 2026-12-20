# P4 Product API Integration Requirements

**Status: original integration proposal and current integration-gap record.**
Product API implementation decisions are documented in `docs/API.md`, but the
local adapters and schema are not verified P1/P2 deliverables.

## Purpose and current state

This document lists the information P4 needs to integrate the product API with
P1's database operations and P2's product search. It does not change
`docs/ENGINE_CONTRACT.md` or `docs/API.md`.

Existing project requirements:

- The project has one Express backend and one PostgreSQL database.
- P1 owns the product schema, database connection and database operations.
- P2 owns product search and filtering; it must not independently write
  authoritative stock quantities.
- P4 owns API routes, boundary validation, middleware and integration tests.
- Product stock fields are proposed in `docs/API.md`: `id`, `sku`, `name`,
  optional `category`, `unit_price`, `on_hand`, `reserved` and derived
  `available`. The document does not finalize their exact types or API bodies.
- `on_hand >= 0`, `reserved >= 0`, `reserved <= on_hand`, and
  `available = on_hand - reserved`.
- Successful response shapes must be agreed and documented in `docs/API.md`
  before implementation.

The working tree contains product list/create DBMS functions, a product search
function, a PostgreSQL schema migration and API routes. The repository branch
audit found no corresponding P1/P2 engine implementation on the available
team branches. Treat these local modules as provisional integration code, not
as evidence that the team engines or a configured PostgreSQL database have
been verified. The remaining proposals in this document—especially
low-stock semantics—are not implemented.

## 1. P1 DBMS requirements

P1 owns and must confirm the schema and database behavior. The following
interfaces and details are **PROPOSED** for agreement; they do not describe
existing functions.

### Product schema to agree

The existing API proposal names these product fields:

| Field | Existing project meaning | Proposed database/API agreement needed |
|---|---|---|
| `id` | Product identifier | Choose database type and generated-ID behavior. |
| `sku` | Stock keeping unit; proposed unique | Choose normalization, maximum length and case-sensitivity rules. |
| `name` | Product name | Choose required status, maximum length and trimming rules. |
| `category` | Optional category | Choose nullability, type and matching rules. |
| `unit_price` | Non-negative price | Choose PostgreSQL type, precision/scale and API representation. |
| `on_hand` | Physical quantity | Confirm integer type, non-negative constraint and initial value. |
| `reserved` | Units held for pending orders | Confirm integer type, default and constraints; creation must not allow clients to set it. |
| `available` | `on_hand - reserved` | Confirm whether DBMS returns this derived value or P4 derives it for the response. It must not be independently stored or edited. |

P1 should also confirm the unique/check constraints, indexes, migration location
and whether any additional field is required for P2's low-stock filter. In
particular, no reorder-threshold field is currently specified in the product
field proposal.

### Database connection and operation interfaces

The older `DATABASE_URL` proposal below is superseded by the latest
`origin/main` inspection: `backend/src/config/db.js` creates a `pg.Pool` using
`DB_USER`, `DB_HOST`, `DB_NAME`, `DB_PASSWORD`, and `DB_PORT`, and exports only
that pool. No product, inventory, order, reservation, return, ledger, audit,
report, or user operation functions are exported. No P1 operations are
available to call from P4.

The following are **missing P1 exports**, not implemented functions. Names are
proposed only to make the integration request precise; P1 must confirm or
provide its actual names and signatures:

```js
listProducts({ limit, offset }) // -> Promise<JoinedProductRow[]>
getProductById(product_id) // -> Promise<JoinedProductRow | null>
createProduct({ stock_code, description, unit_price })
  // -> Promise<JoinedProductRow>; create products + zeroed inventory atomically
updateProduct(product_id, patch) // -> Promise<JoinedProductRow | null>
getInventory(product_id) // -> Promise<InventoryRow | null>
receiveStock({ product_id, quantity, user_id, reference_id, idempotency_key })
adjustStock({ product_id, quantity_change, reason, user_id, idempotency_key })
createOrder({ customer_name, items, user_id, idempotency_key })
reserveOrder({ order_id, user_id, idempotency_key })
confirmOrder({ order_id, user_id, idempotency_key })
cancelOrder({ order_id, user_id, idempotency_key })
processReturn({ transaction_id, quantity, user_id, idempotency_key })
listStockTransactions(filters)
listStockLedger(filters)
listAuditLogs(filters)
getInventorySummary(filters)
getUserByUsername(username) // only if P1 agrees this table is the auth source
```

`JoinedProductRow` is expected to contain `product_id`, `stock_code`,
`description`, `unit_price`, `available_qty`, and `reserved_qty`, with the
inventory meaning explicitly confirmed. `InventoryRow` is expected to contain
`product_id`, `available_qty`, `reserved_qty`, and `updated_at`. These names
come from the latest SQL; the JS return types and whether P1 returns a joined
row are unknown.

`createProduct` must accept P1 field names, create the companion `inventory`
row, and return a joined row; otherwise the current P4 product response cannot
include stock. It must not accept client-supplied stock. Because P1 has no
category column, P4 rejects non-empty category values at its adapter boundary.
P1 must confirm how opening quantity is recorded through `OPENING` transaction
and ledger rows, if any.

Every missing stock mutation must be one DB transaction: lock/conditionally
update inventory; write the matching `stock_transactions` row and
`stock_ledger` row; persist/replay the idempotency key; and rollback all on
failure. Order reservation/confirmation/cancellation must update
`orders`/`order_items`/`reservations` consistently. `processReturn` needs an
approved way to link to the original sale; the current DDL has no returns table
or explicit original-sale foreign key. P1 must supply stable typed errors for
not-found, duplicate SKU, invalid values, insufficient stock,
idempotency-conflict and database-unavailable cases. These are expected
behaviors to request, not claims about existing code.

### Validation and error behavior to agree

- P4 validates HTTP input; P1 must still enforce database constraints.
- P1 should expose stable, typed errors rather than requiring P4 to parse
  PostgreSQL error text.
- **PROPOSED error categories:** duplicate SKU; invalid/constraint-rejected
  product; database unavailable; unexpected database failure.
- P1 must specify the exported error type/code and which operations can throw
  each error. P4 will map these to the agreed public HTTP error format without
  returning SQL, credentials, stack traces or raw database messages.
- P1 must state whether a failed product creation can leave any partial state.

## 2. P2 DSA requirements

P2 owns the search/filter algorithm. P4 will not reimplement or duplicate it.
No P2-owned search function is available. The local
`backend/src/engines/dsa/product-search.js` is provisional, unverified P4
working-tree code and is not treated as P2's delivered engine. P4 currently
uses this local function as its default search adapter when a P1 product list
is injected; this does not establish P2 ownership or approval.

### Search interface

**PROPOSED interface** for P2 to review:

```js
searchProducts(products, filters) // -> Product[]
```

Proposed inputs:

```js
products: Product[] // actual Product rows returned by P1
filters: {
  sku?: string,       // exact SKU
  name?: string,      // product-name query
  category?: string,  // category filter
  lowStock?: boolean  // only if a threshold and its source are agreed
}
```

Proposed output: a new array containing the matching input product records,
without changing their stock fields or mutating the authoritative data. The
current local function has this signature and returns a filtered array, but P2
must still confirm the exported interface and matching/error contract.

The local function currently applies these behaviors; they are not yet P2
approval:

- SKU matching is exact; name matching is a case-insensitive substring.
- Category matching is exact and case-insensitive.
- Multiple supplied filters are combined with AND.
- Empty or omitted filters return all products in the input array.
- `lowStock` is unavailable until P1/P2 agree on the threshold field and
  semantics; it must not be inferred from stock values or hardcoded.
- P2 search does not create, update or independently calculate authoritative
  stock quantities.

### How P4 would call search

The current local P4 service validates query parameters, passes a P1-provided
product list and validated text filters to `searchProducts(products, filters)`,
then returns the matches. P1/P2 must confirm this data flow is appropriate for
expected inventory size. If pagination or database-side filtering is required,
the team must agree on the responsibility boundary. `lowStock` remains
unavailable because no threshold has been defined.

## 3. P4 API requirements

The existing `docs/API.md` lists both endpoints as proposals but does not
define their query/body or success response shapes. Everything below is
**PROPOSED** and requires agreement before routes are implemented.

### `GET /api/products`

Proposed query parameters:

| Parameter | Proposed meaning |
|---|---|
| `sku` | Exact SKU filter. |
| `name` | Product-name search text. |
| `category` | Category filter. |
| `lowStock` | Optional `true`/`false`; supported only after the threshold rule is agreed. |

Proposed behavior: validate query values at the API boundary, pass the
resulting filter object to P2, and return records sourced from P1's database
operation. When filters are combined, the proposed behavior is AND. Unknown
query parameters and empty-string behavior need a team decision.

Proposed success response (`200 OK`):

```json
{
  "ok": true,
  "data": {
    "products": [
      {
        "id": "database-defined",
        "sku": "SKU-001",
        "name": "Example product",
        "category": null,
        "unit_price": "12.50",
        "on_hand": 0,
        "reserved": 0,
        "available": 0
      }
    ]
  },
  "requestId": "server-generated-or-validated-id"
}
```

This is an illustrative **PROPOSED shape**, not a fixture or promise about
field types. P1/P4 must settle ID and price serialization, null handling,
whether `available` is returned, and whether pagination metadata is needed.
An empty result is proposed to return `200 OK` with `"products": []`.

### `POST /api/products`

Proposed JSON request body:

```json
{
  "sku": "SKU-001",
  "name": "Example product",
  "category": "Accessories",
  "unit_price": "12.50"
}
```

Proposed validation: `sku` and `name` are required non-empty strings;
`category` is optional; `unit_price` is required and non-negative. Exact
length, whitespace, decimal precision, numeric representation, unknown-field
handling and whether category may be `null` require agreement. Clients may not
set `id`, `reserved` or `available`. Starting `on_hand` behavior is the P1
decision described above and must be explicit in the final contract.

Proposed success response (`201 Created`):

```json
{
  "ok": true,
  "data": {
    "product": {
      "id": "database-defined",
      "sku": "SKU-001",
      "name": "Example product",
      "category": "Accessories",
      "unit_price": "12.50",
      "on_hand": 0,
      "reserved": 0,
      "available": 0
    }
  },
  "requestId": "server-generated-or-validated-id"
}
```

The shape and types are **PROPOSED** and require P1/P4 approval.

### Proposed HTTP/error mapping

Use the existing error envelope proposal from `docs/API.md`:

```json
{
  "ok": false,
  "error": {
    "code": "STABLE_ERROR_CODE",
    "message": "Safe, user-readable message."
  },
  "requestId": "request-id"
}
```

Proposed status mapping for agreement:

| Situation | Proposed status |
|---|---:|
| Invalid query parameter or JSON body | `400 Bad Request` |
| Product created | `201 Created` |
| Product list retrieved, including empty list | `200 OK` |
| Duplicate SKU | `409 Conflict` |
| Database temporarily unavailable | `503 Service Unavailable` |
| Unexpected internal failure | `500 Internal Server Error` |

P1 must provide the typed DBMS error codes needed for this mapping. Public
messages must not expose internal stack traces, SQL, database errors or secrets.

## 4. Team agreement checklist

### P1 approval required

- [ ] Product columns, types, nullability, defaults, unique/check constraints
  and indexes.
- [ ] Product ID and `unit_price` representation/serialization.
- [ ] Database connection module path, shared-pool lifecycle and exported
  connection interface.
- [ ] Product creation/list function names, parameters, Promise return types,
  and exact returned product structure.
- [ ] Duplicate SKU and database failure error types/codes.
- [ ] Initial-stock behavior and any required opening ledger event.
- [ ] Whether product listing can return all rows or requires pagination.

### P2 approval required

- [ ] Search function name, module path, parameter types and return structure.
- [ ] SKU/name/category matching rules and combination semantics.
- [ ] Empty/no-filter behavior and invalid-filter behavior.
- [ ] Whether low-stock filtering is supported; if so, its threshold source and
  exact rule.
- [ ] Whether P2 can search the complete P1 result set in memory or needs a
  different agreed data flow.

### Joint P1/P2/P4 approval required

- [ ] Canonical product field names and types shared by schema, DBMS return
  rows, DSA input/output and API JSON.
- [ ] Search/filter semantics, pagination responsibility and low-stock
  definition.
- [ ] Initial inventory behavior, including consistency with ledger rules.
- [ ] Stable public success/error shapes and status codes.
- [ ] API validation rules and mapping of P1 errors to public errors.

### Required shared-contract updates before implementation

After agreement, update `docs/ENGINE_CONTRACT.md` and `docs/API.md` through the
team's agreed process; do not treat this proposal as permission to edit them.

- [ ] In `ENGINE_CONTRACT.md`, finalize ownership-compatible product data
  flow, the DSA interface boundary, and any low-stock threshold definition.
- [ ] In `API.md`, finalize `GET /api/products` query parameters and successful
  response, `POST /api/products` body and successful response, product field
  types, validation rules, error codes, HTTP status codes and pagination.
- [ ] Ensure the final API contract agrees with P1's schema/functions and P2's
  exported search interface.
- [ ] Only begin product endpoint implementation after the approved contracts
  and P1/P2 functions are available in the integration branch.

## Integration audit — 2026-11-13

- The available `p1/dbms-engine` branch points to the starter baseline and
  contains no product schema or database functions. The `backend/src/engines`
  directories on the available branches contain ownership readmes and
  placeholders, not P1/P2/P3 operations.
- At the time of this 2026-11-13 local-worktree audit, no P3
  concurrency/load-test implementation or dataset import pipeline was present
  in `scripts/`, `database/`, or the backend. The subsequently inspected
  `origin/main` does contain dataset preparation files, but no P3 test harness.
- The frontend contains a product dashboard and a development-only role
  preview. The role preview is not authentication or authorization; other
  navigation pages remain explicitly unavailable pending APIs.
- This machine has no backend `.env` or `DATABASE_URL`, and `psql` is not
  installed. The PostgreSQL migration has not been applied and live database
  operations, inventory workflows and concurrency invariants are not
  verified. Product routes safely return `503 PRODUCT_DATA_UNAVAILABLE`
  without database configuration.
- `frontend/.env.local` enables demo mode. Demo data and browser-only product
  creation are visibly labeled and are not persistent database records.
- To complete integration, obtain the approved P1 schema/functions and P2
  search implementation, settle the shared contracts, and provide a
  disposable configured PostgreSQL database. Authentication, stock/order
  routes, ledger, reports, audit, user management and P3 testing also require
  their missing interfaces and contracts before they can be implemented
  safely.

## P4 continuation — 2026-11-16

The current P4 wiring deliberately leaves `defaultProductAdapters.p1` empty.
The default P2 adapter uses the local DSA search function, but P1 data is still
unavailable until an approved P1 operation is supplied. The local DBMS product
module is not invoked because its schema differs from latest `origin/main`.
No live PostgreSQL operation or P2 teammate delivery is claimed.

### Current local schema-to-P4 field map

The only SQL schema in the checked-out P4 worktree is the local candidate
`database/migrations/001_create_products.sql`. It defines a `products` table;
the migration is not applied. The following is a code-level mapping, not team
approval or a migration instruction:

| P4/API field | SQL column / derivation | Current SQL definition | Integration note |
|---|---|---|---|
| `id` | `products.id` | generated integer primary key | API proposal assumes a number; P1 must confirm returned JS type. |
| `sku` | `products.sku` | required `text`, unique, non-blank | API uses `sku`; case/normalization and maximum length remain to confirm. |
| `name` | `products.name` | required `text`, non-blank | API uses `name`; max length remains to confirm. |
| `category` | `products.category` | nullable `text`, non-blank when present | API accepts omitted/null; P1 must confirm whether these are equivalent. |
| `unit_price` | `products.unit_price` | `numeric(12,2)`, non-negative | API proposal serializes as decimal text; P1 must confirm serialization. |
| `on_hand` | `products.on_hand` | non-negative integer, default `0` | Managed only by stock operations, never by product create input. |
| `reserved` | `products.reserved` | non-negative integer, default `0`, at most `on_hand` | Managed only by atomic reservation/sale/cancel operations. |
| `available` | `on_hand - reserved` | not stored | Derived by the agreed P1 adapter or P4 response mapper, never updated independently. |

## Latest remote-main schema and adapter mapping

The latest fetched GitHub `origin/main` was
`22a39a98fadac22dd4f39219286c01db9ca477c7`; the published P4 branch remained
at `542dc214f7cea3bda6c3ecbcc1786fcd80dab49a`. Only `main` and
`p4/wt-se-engine` are published branches; there are no published P1/P2/P3
branches or pull requests. The local `p1/dbms-engine` is only a stale local
ref at the starter commit.

The current remote-main database directory contains six SQL files:
`01_create_products.sql`, `01_historical_tables.sql`,
`02_live_inventory.sql`, `03_transactions_ledger.sql`,
`04_ledger_protection.sql`, and `05_create_staging.sql`. They are not in the
checked-out P4 worktree and have not been copied or executed.

The latest remote-main product mapping is:

| P4/API field | Latest `origin/main` column | Mapping status |
|---|---|---|
| `id` | `products.product_id` (`SERIAL` primary key) | Direct identity mapping. |
| `sku` | `products.stock_code` (`VARCHAR(50) UNIQUE NOT NULL`) | Direct mapping; P4 adapter rejects codes over 50 characters. |
| `name` | `products.description` (`TEXT`, nullable) | Direct mapping; a null DB description cannot satisfy the required P4 name. |
| `category` | No column | Unsupported; never silently discard a supplied category. |
| `unit_price` | `products.unit_price` (`NUMERIC(10,2)`, default `0`) | Decimal text mapping; at most 8 integer digits, unlike the current P4 proposal. |
| `reserved` | `inventory.reserved_qty` (`INTEGER`, default `0`) | Column candidate; P1 must confirm its exact reservation semantics. |
| `available` | `inventory.available_qty` (`INTEGER`, default `0`) | Semantics ambiguous from name and DDL alone. |
| `on_hand` | No column | Requires P1 confirmation: either `available_qty` is physical stock, or `on_hand = available_qty + reserved_qty` if it is unreserved stock. |

Both inventory quantities have non-negative checks, but the schema does not
enforce `reserved_qty <= on_hand` or define how `available_qty` relates to
reservations. P4 now has a pure mapping boundary in
`backend/src/services/p1-product-adapter.js`; it requires an explicit
`availableQtyMeaning`, maps the actual product columns, rejects unsupported
categories and values beyond P1's column limits, and issues no SQL. It is not
wired to production because no P1 operation exports are available. Its tests
use injected mock functions, not PostgreSQL.

### Other actual tables, constraints and indexes

- `historical_customers(customer_id, country)`;
  `historical_invoices(invoice_no, invoice_date, customer_id, country)` with
  customer FK; `historical_products(stock_code, description)`; and
  `historical_invoice_items(historical_item_id, invoice_no, stock_code,
  quantity, unit_price)` with invoice/product FKs. Indexes cover invoice date,
  invoice customer and item stock code.
- `orders(order_id, customer_name, order_status, created_at)` restricts status
  to `PENDING`, `CONFIRMED`, `CANCELLED`, or `COMPLETED`.
  `order_items(order_item_id, order_id, product_id, quantity, unit_price)`
  has order/product FKs, positive-quantity and non-negative-price checks.
- `reservations(reservation_id, order_id, product_id, quantity,
  reservation_status, created_at)` has order/product FKs, positive quantity,
  and status checks (`ACTIVE`, `CONFIRMED`, `RELEASED`, `EXPIRED`).
- `users(user_id, username, password_hash, role, created_at)` has unique
  username and role checks (`ADMIN`, `MANAGER`, `STAFF`). This is schema only:
  no authentication/user CRUD operation is exported, and password algorithm
  and account lifecycle are unspecified.
- `stock_transactions(transaction_id, product_id, user_id, transaction_type,
  quantity, reference_id, description, created_at)` checks transaction type
  and positive quantity. `stock_ledger(ledger_id, transaction_id, product_id,
  quantity_change, available_after, reserved_after, created_at)` checks
  non-negative after-values. `audit_logs(audit_id, user_id, action, details,
  created_at)` stores audit rows. Indexes cover transaction product/date and
  ledger product.
- `04_ledger_protection.sql` defines
  `prevent_ledger_modification()` and triggers rejecting ledger UPDATE/DELETE.
  This is the only database function/trigger found; no inventory, reservation,
  product CRUD, idempotency, or transaction procedures are present.
- `online_retail_staging` contains text columns for invoice, stock code,
  description, quantity, date, unit price, customer and country. Dataset
  preparation scripts and the retail workbook/CSV are present on `main`.

The latest main backend has only `backend/src/config/db.js` and
`backend/src/server.js`. The connection module uses `DB_USER`, `DB_HOST`,
`DB_NAME`, `DB_PASSWORD`, and `DB_PORT`; there is no query/service layer. No
P1/P2/P3 engine exports, transaction boundaries, row locking, reservation
functions, idempotency storage, or stable DB error classes were found. The
schema has table constraints and the append-only ledger trigger, but not the
application operations needed to guarantee atomic inventory invariants.

The pre-existing local `backend/src/engines/dbms/products.js` is not a
compatible substitute: it queries `id`, `sku`, `name`, `category`, `on_hand`,
and `reserved`, while latest `origin/main` defines `product_id`, `stock_code`,
`description`, `available_qty`, and `reserved_qty`. Its pool also expects
`DATABASE_URL`, while latest main's connection module uses separate `DB_*`
variables. The local DSA search module is similarly provisional. Neither
local module is wired to the default P4 service; do not connect either until
the owning team provides compatible exports and confirms the contract.

The fetched main commit also removes the checked-in P4 frontend, docs, and
much of its backend (59 paths differ from the published P4 branch). Schemas
were inspected via GitHub rather than merged into the dirty P4 worktree.

## P4 continuation — 2026-11-17

A fresh fetch and GitHub check found only `main` and `p4/wt-se-engine` on the
remote, with no P1/P2/P3 branches or pull requests. Latest `main` contains the
P1 table DDL, dataset scripts, and a basic `pg.Pool` module; it has no P1
operation/service exports. P2/P3 engine implementations and concurrency tests
are absent from the published branches. P4 now connects its default search
adapter to the existing local DSA function without modifying that engine.

The local `backend/.env` remains absent, so Neon connectivity, live table
inventory, historical row count, and sample rows remain unverified. The
read-only verifier is available as `npm run db:verify`; it does not migrate or
write data. P1 operations, P2 approval/priority-queue/benchmark work, and P3
concurrency testing remain blocked by missing team deliverables.

### Exact database capabilities P4 will consume

P4 needs typed, transaction-safe P1 operation interfaces for:

1. **Products:** list/paginated list, lookup by ID/SKU, and create product
   (without client-controlled stock); expose duplicate-SKU and database
   errors as stable typed errors.
2. **Receiving/adjustment:** record a receipt or explicitly authorized stock
   adjustment; update on-hand and append the matching ledger movement in one
   transaction.
3. **Orders/reservations:** create and read orders; reserve inventory
   atomically across order lines with conditional updates/row locks and
   idempotency; confirm a reservation exactly once; cancel/release exactly
   once.
4. **Returns:** record a return against a prior sale, enforce the remaining
   returnable quantity, restore stock and append its ledger event atomically.
5. **Ledger and audit:** append stock movements within the business
   transaction; query append-only ledger history; write/query audit events
   with actor, action, entity, timestamp, and outcome after the team finalizes
   the audit contract.
6. **Read models/reports:** inventory totals, order/transaction history,
   ledger/audit queries and report aggregates. Any low-stock query must use
   an agreed threshold source; P4 will not infer one.
7. **Reliability primitives:** idempotency-key persistence/replay semantics
   and transaction/locking guarantees for stock mutations, owned by P1 rather
   than reimplemented in route handlers.

P4 will bind these methods through service adapters, map typed outcomes to
stable HTTP responses, and never treat a missing adapter as a successful
empty result. The current API path includes only list/create boundaries;
stock, order, reservation, return, ledger, report, and audit endpoints remain
unimplemented until the interfaces and shared contracts are agreed.

### Authentication and role boundary now present in P4

The backend supports `owner`, `admin`, `inventoryManager`, `staff`, and
`customer` accounts, scrypt password hashes, 30-minute signed bearer tokens,
server-side logout revocation, and route authorization. Product listing is
limited to internal roles; product creation requires `owner`, `admin`, or
`inventoryManager`. Customer accounts cannot read internal products. User
provisioning is local environment-based; no database user-management API is
claimed.
The development-only browser demo can preview roles but is clearly marked and
does not authenticate or authorize API requests. It is gated to Vite
development builds; there are no built-in username/password credentials.

Although the latest remote-main SQL contains a `users` table, no database user
repository or login function accompanies it. The table therefore does not
constitute an available approved authentication interface; environment
authentication remains the active P4 implementation.

Configure `AUTH_TOKEN_SECRET` with at least 32 random bytes and run
`npm run auth:seed` from `backend`. The seed prompts for each missing initial
account password without echoing it and stores only scrypt hashes in
`backend/.env`. It is idempotent and never resets an existing account's
password. See the root README for exact setup instructions. Do not commit the
local `.env` or use default production passwords. There is no public seed or
user-management endpoint.

The token is held in tab-scoped `sessionStorage` and checked through
`/api/auth/me` after refresh. `/api/auth/logout` revokes the active token in
the running backend process; all tokens also expire after 30 minutes. No
profile, user-management, order, or reservation API is connected, so the
customer workspace reports these features as unavailable and does not request
internal inventory.
Deploy behind TLS and apply login rate limiting at the hosting/reverse-proxy
layer before exposing the service publicly.
