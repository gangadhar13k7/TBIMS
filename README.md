# Transaction-Based Inventory Management System (TBIMS)

TBIMS is a web-based inventory and order management application built to prevent overselling and stock inconsistencies under concurrent requests. It replaces naive read-then-write stock updates with PostgreSQL row-level locking, explicit stock reservations, and an append-only movement ledger.

---

## System Architecture

TBIMS integrates four core components into a single Express + React application:

- **P1 — DBMS (`backend/src/engines/dbms/`, `database/`)**: Manages PostgreSQL connection pooling (`pool.js`) and transactional operations (`p1-operations.js`) for products, stock receiving, order reservations, confirmations, cancellations, returns, and ledger/audit persistence.
- **P2 — DSA (`backend/src/engines/dsa/`)**: Provides product search (`search.js`, `product-search.js`), a min-heap priority queue for low-stock alerts (`low-stock-priority-queue.js`), and a FIFO waitlist queue (`fifo-reservation-queue.js`).
- **P3 — OS / Concurrency (`backend/src/engines/os/`)**: Provides sorted multi-row locking (`mutual-exclusion.js`, `product-concurrency.js`), retry coordination (`retry-coordinator.js`), runtime concurrency metrics (`concurrency-metrics.js`), and isolated test-database guardrails (`test-db-guard.js`).
- **P4 — WT + SE (`frontend/src/`, `backend/src/routes/`, `backend/src/auth/`, `backend/src/services/`)**: Implements the React + Vite web interface, REST API routes, HMAC-SHA256 bearer authentication, and role-based access control.

---

## Main Functionality

- **Authentication & Role-Based Access**: Five roles (`owner`, `admin`, `inventoryManager`, `staff`, `customer`) authenticated via `/api/auth/*` against configured `AUTH_USERS`.
- **Product & Inventory Management**: View, search, filter, create (`POST /api/products`), and update (`PUT /api/products/:id`) products. *(Hard product deletion is not implemented to preserve ledger and order foreign-key integrity.)*
- **Stock Receiving & Order Lifecycle**: Atomic stock receiving (`/api/inventory/receive`), order creation with stock reservation (`/api/orders`), confirmation, cancellation, and customer returns, recorded in `stock_transactions`, `stock_ledger` (protected by `UPDATE`/`DELETE` database triggers), and `audit_logs`.
- **Search, Low-Stock Heap & Optional Waitlist**: Paginated search (`/api/shop/products`), min-heap low-stock queue (`/api/inventory/low-stock`), and optional FIFO waitlist (`database/migrations/003_reservation_queue.sql`).
- **Customer Shop & Dashboards**: Customer catalogue, cart, and checkout (`/api/shop/checkout`), plus operational KPIs and reports.

---

## Technology Stack

- **Frontend**: React 19, Vite 8, Recharts
- **Backend**: Node.js, Express 4, Zod, `pg`
- **Database**: PostgreSQL (Neon)
- **Testing**: Vitest, Supertest, Node `node:test`

---

## Project Structure

```text
├── backend/
│   ├── src/
│   │   ├── auth/            # Credential hashing & JWT session service
│   │   ├── engines/         # P1 (dbms), P2 (dsa), P3 (os), P4 (wtse)
│   │   ├── middleware/      # Auth, request ID, error handling
│   │   ├── routes/          # Express API routers
│   │   ├── services/        # Product service & P1 adapter
│   │   └── server.js        # Application entry point
│   ├── scripts/             # DB verification, user seeding, benchmarks
│   └── tests/               # Vitest test suites
├── frontend/
│   ├── src/                 # React views, services, and demo state
│   └── tests/               # Frontend unit tests (node --test)
├── database/                # Core SQL schema (01–05) and optional migration 003
├── dataset/                 # UCI Online Retail dataset and prep scripts
├── engines/                 # Navigation guides for P1, P2, P3, and P4
├── docs/TEAM_GITHUB_WORKFLOW.md
└── render.yaml              # Render deployment blueprint
```

---

## Running Locally

### Prerequisites
- Node.js 20+ and npm
- A PostgreSQL database (local PostgreSQL or Neon)

### 1. Install Dependencies
```powershell
npm --prefix backend install
npm --prefix frontend install
```

### 2. Configure Environment Variables
Copy the example templates and fill in your own local values (never commit `.env` files):
```powershell
Copy-Item backend\.env.example backend\.env
Copy-Item frontend\.env.example frontend\.env.local
```
- **Backend (`backend/.env`)**: `PORT`, `DATABASE_URL` (or `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`), `AUTH_TOKEN_SECRET` (minimum 32 bytes), `AUTH_USERS`, and optional `TEST_DATABASE_URL` for isolated concurrency tests.
- Generate `AUTH_USERS` interactively:
  ```powershell
  npm --prefix backend run auth:seed
  ```

### 3. Initialize Database Schema
Run the SQL files in `database/` against your `DATABASE_URL` in dependency order:
1. `database/01_create_products.sql`
2. `database/01_historical_tables.sql`
3. `database/02_live_inventory.sql`
4. `database/03_transactions_ledger.sql`
5. `database/04_ledger_protection.sql`
6. `database/05_create_staging.sql`
7. `database/migrations/003_reservation_queue.sql` *(optional FIFO waitlist)*

Verify the schema:
```powershell
npm --prefix backend run db:verify
```

### 4. Start the Application
```powershell
# Terminal 1 — Backend (http://localhost:4000)
npm --prefix backend start

# Terminal 2 — Frontend (http://localhost:5173)
npm --prefix frontend run dev
```

### 5. Tests & Production Build
```powershell
npm --prefix backend test
npm --prefix frontend test
npm --prefix frontend run build
```

---

## Team Development Workflow

- `main` holds the official integrated application and is managed by the repository owner.
- Each teammate works on their assigned engine branch (`p1/dbms-engine`, `p2/dsa-engine`, `p3/os-engine`, `p4/wt-se-engine`) and notifies the owner when ready for review and integration.
- `integration/p2-p3-p4` is retained as a reference branch.
- See [`docs/TEAM_GITHUB_WORKFLOW.md`](docs/TEAM_GITHUB_WORKFLOW.md) for the full branch rules.
