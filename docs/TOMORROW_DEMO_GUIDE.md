# TBIMS — College Project Demonstration Guide
**Project Title:** Transaction-Based Retail Inventory Management System (TBIMS)  
**Student Responsibility:** P4 — Web Technology + Software Engineering (Integration Lead)  
**Target Audience:** College Professor / Project Examiner / Project Guide  

---

## 1. Project Introduction & Problem Statement

In retail inventory management, the single biggest challenge is **inventory inconsistency** caused by race conditions, overselling, and unrecorded stock movements. 

Traditional naive systems update inventory using simple read-then-write logic in application code (e.g., `stock = stock - 1`). If two customers place an order simultaneously, both read the same stock level and oversell the merchandise. Furthermore, if an order is cancelled or returned, physical stock and available stock easily get out of sync.

**TBIMS solves this problem** by introducing a **transaction-based architecture** backed by PostgreSQL. Every stock mutation is strictly atomic, uses row-level database locking (`SELECT ... FOR UPDATE`), enforces mathematical invariants, and logs every movement into an **immutable, append-only stock ledger**.

---

## 2. Main Objectives

1. **Eliminate Overselling & Inconsistencies:** Guarantee that available stock can never fall below zero, even under simultaneous user requests.
2. **Two-Tier State Invariant:** Strictly maintain the relationship:
   $$\text{Available Stock} = \text{Physical On-Hand Stock} - \text{Reserved Stock}$$
3. **Immutable Audit Ledger:** Maintain a permanent, tamper-proof audit trail of every stock intake, reservation, confirmation, cancellation, and customer return.
4. **Role-Based Access Control (RBAC):** Provide tailored, secure workspaces for **Owner**, **Admin**, **Inventory Manager**, **Staff**, and **Customer**.
5. **Dual-Mode Operational Safety:** Deliver a **Live Database Mode** connected to a live cloud PostgreSQL database (Neon) alongside an **Emergency In-Memory Demo Mode** for safe offline presentation.

---

## 3. Technologies Used & Why

| Technology | Role | Why Selected |
| :--- | :--- | :--- |
| **React 19 + Vite** | Frontend User Interface | Ultra-fast rendering, responsive state management, and modern component architecture. |
| **Node.js + Express** | Backend REST API | Asynchronous I/O, lightweight middleware architecture, and robust connection pooling. |
| **PostgreSQL (Neon Cloud)** | Database Engine | ACID transaction compliance, strict table constraints, and trigger-enforced ledger protection. |
| **`pg` Connection Pool** | Database Client | Persistent client pooling with SSL security (`rejectUnauthorized: true`) and transaction support. |
| **Zod** | Schema Validation | Strict runtime payload validation at API boundaries to reject malformed data before reaching the database. |

---

## 4. System Architecture Diagram

```mermaid
flowchart TD
    subgraph Frontend["React 19 Frontend (Port 5173)"]
        UI["User Interface (Dashboard, Products, Orders, Ledger)"]
        State["State Manager (Live DB Mode vs. Demo Mode)"]
        APIClient["API Service Layer (inventory-api.js & products-api.js)"]
        UI --> State
        State --> APIClient
    end

    subgraph Backend["Express REST API Backend (Port 4000)"]
        MW["Middleware (CORS, Request-ID, Auth & Role Guard)"]
        Routes["API Routers (/health, /products, /orders, /inventory, /audit-logs)"]
        Adapter["P4 Transaction Engine (p1-operations.js)"]
        Pool["PostgreSQL Connection Pool (pool.js)"]
        APIClient -->|HTTP / JSON with Bearer Token| MW
        MW --> Routes
        Routes --> Adapter
        Adapter --> Pool
    end

    subgraph Database["PostgreSQL Database (Neon Cloud)"]
        Tables["Core Tables (products, inventory, orders, reservations)"]
        Ledger["Immutable Ledger & Transactions (stock_transactions, stock_ledger)"]
        Triggers["Database Triggers (prevent_ledger_modification)"]
        Pool -->|SSL Encrypted Direct Connection| Tables
        Tables --> Ledger
        Ledger --> Triggers
    end
```

---

## 5. Explanation of Frontend, Backend & Database

- **Frontend (Client Tier):** Built with React 19. Renders interactive dashboards, searchable product catalogs, and transactional order registers. Displays a prominent green **"Neon Connected (inventory_db)"** badge when Live DB Mode is active and recalculates inventory invariants in real-time.
- **Backend (API Tier):** Node.js Express server. Enforces role authentication, parses and validates inputs with Zod, and orchestrates database transactions (`BEGIN`, row locks, `COMMIT`, and `ROLLBACK`).
- **Database (Authoritative Tier):** PostgreSQL hosted on Neon. Holds 4,070 real retail catalog items, live inventory balances, order items, and trigger-protected stock ledgers.

---

## 6. Team Division of Responsibilities

The TBIMS project is divided across four engineering competencies:

| Team / Module | Domain | Key Responsibilities |
| :--- | :--- | :--- |
| **P1** | **DBMS Engine** | SQL DDL schema, primary/foreign key constraints, and ledger triggers (`database/*.sql`). |
| **P2** | **DSA Engine** | In-memory search algorithms, multi-attribute product filtering, and sorting heuristics. |
| **P3** | **OS / Concurrency** | Concurrency test harness, load simulations, and race-condition benchmarking. |
| **P4 (My Responsibility)**| **Web Tech + Software Engineering** | **Frontend UI, Express backend architecture, REST APIs, authentication/RBAC, and full end-to-end integration between UI and PostgreSQL.** |

---

## 7. My P4 Implementation & Integration Work

As the P4 lead, I implemented and integrated the following key components:

1. **`backend/src/engines/dbms/p1-operations.js`:** The complete transactional database service implementing atomic stock receiving, order reservation, order confirmation, order cancellation, and customer returns using PostgreSQL `SELECT ... FOR UPDATE` row locks.
2. **`backend/src/engines/dbms/pool.js`:** Secure database pool supporting Neon Direct Connection with verified SSL (`rejectUnauthorized: true`) and resilient DNS fallback.
3. **`backend/src/routes/*.js`:** Production Express routers mounting `/api/health`, `/api/products`, `/api/orders`, `/api/inventory`, and `/api/audit-logs`.
4. **`backend/src/middleware/authentication.js`:** Role-based access control protecting administrative endpoints and isolating customer privileges.
5. **`frontend/src/App.jsx` & Components:** Dual-mode architecture (Live DB Mode vs. Demo Mode), responsive 50-item client-side pagination, and real-time inventory invariant verification.

---

## 8. Authentication & Role-Based Access Control (RBAC)

The system supports five distinct system roles:

| Role | Username | Permitted Actions & Boundaries |
| :--- | :--- | :--- |
| **Owner** | `owner` | Full visibility across all modules, inventory valuation, financial KPIs, and audit trails. |
| **Admin** | `admin` | Full operational access: product creation, stock receiving, order confirmation, and cancellation. |
| **Inventory Manager** | `manager` | Warehouse operations: product creation, receiving inventory shipments, and stock auditing. |
| **Staff** | `staff` | Read-only product catalogue search and order processing; forbidden from creating new products. |
| **Customer** | `customer` | Customer view only; forbidden from internal product inventory and backend administrative APIs. |

*Security Rule:* In production mode (`NODE_ENV=production`), development role preview tokens are strictly rejected. Authentication fails closed safely if credentials or secrets are missing.

---

## 9. Product & Inventory Architecture

- **P1 Schema Mapping:**
  - `products.product_id` $\rightarrow$ `product.id`
  - `products.stock_code` $\rightarrow$ `product.sku`
  - `products.description` $\rightarrow$ `product.name`
  - `products.unit_price` $\rightarrow$ `product.unit_price`
  - Joined with `inventory`: `available_qty` and `reserved_qty`
- **Physical vs. Available Stock:**
  $$\text{On-Hand (Physical Stock)} = \text{Available Quantity} + \text{Reserved Quantity}$$
  $$\text{Available (Salable Stock)} = \text{On-Hand Quantity} - \text{Reserved Quantity}$$
- **Catalog Size:** **4,070 real retail products** loaded from the Online Retail dataset.

---

## 10. Core Inventory Workflows (Step-by-Step)

### A. Stock Receiving (Shipment Intake)
1. Acquires row lock on `inventory` via `SELECT ... FOR UPDATE WHERE product_id = $1`.
2. Increments `available_qty` by received quantity ($+Q$).
3. Inserts a row into `stock_transactions` with `transaction_type = 'PURCHASE'`.
4. Inserts an append-only row into `stock_ledger` recording `quantity_change = +Q`.
5. Records audit log `STOCK_RECEIVED`.

### B. Order Reservation (Customer Check-Out)
1. Creates order with status `'PENDING'`.
2. Validates availability: if requested quantity exceeds `available_qty`, the transaction **aborts and rolls back immediately**.
3. Locks `inventory` row and shifts quantity from available to reserved:
   $$\text{available\_qty} = \text{available\_qty} - Q, \quad \text{reserved\_qty} = \text{reserved\_qty} + Q$$
   *(Notice: Physical on-hand stock does not change during reservation).*
4. Creates reservation row with status `'ACTIVE'`.
5. Records audit log `ORDER_CREATED`.

### C. Order Confirmation (Fulfillment & Dispatch)
1. Validates order status is `'PENDING'`.
2. Transitions order status to `'CONFIRMED'`.
3. Transitions reservation status to `'CONFIRMED'`.
4. Deducts physical stock:
   $$\text{reserved\_qty} = \text{reserved\_qty} - Q$$
5. Inserts a row into `stock_transactions` with `transaction_type = 'SALE'`.
6. Inserts a row into `stock_ledger` recording `quantity_change = -Q`.
7. Records audit log `ORDER_CONFIRMED`.

### D. Order Cancellation (Customer Cancels Before Dispatch)
1. Validates order status is `'PENDING'`.
2. Transitions order status to `'CANCELLED'`.
3. Transitions reservation status to `'RELEASED'`.
4. Releases reserved stock back to available:
   $$\text{reserved\_qty} = \text{reserved\_qty} - Q, \quad \text{available\_qty} = \text{available\_qty} + Q$$
5. Inserts a row into `stock_transactions` with `transaction_type = 'CANCELLATION'`.
6. Inserts a companion row into `stock_ledger` recording `quantity_change = 0`.
7. Records audit log `ORDER_CANCELLED`.

### E. Customer Returns (Reverse Logistics)
1. Validates order status is `'CONFIRMED'` or `'COMPLETED'`.
2. **Cumulative Return Protection:** Queries past returns for that order and SKU. Ensures cumulative returns cannot exceed the original ordered quantity.
3. Restores physical and available stock:
   $$\text{available\_qty} = \text{available\_qty} + Q$$
4. Inserts a row into `stock_transactions` with `transaction_type = 'RETURN'`.
5. Inserts a row into `stock_ledger` recording `quantity_change = +Q`.
6. Records audit log `RETURN_PROCESSED`.

---

## 11. Database Tables Actually Used in PostgreSQL

| Table Name | Primary Purpose | Record Count |
| :--- | :--- | :---: |
| **`products`** | Master catalogue of retail products (SKU, title, unit price). | 4,070 rows |
| **`inventory`** | Real-time stock levels (`available_qty`, `reserved_qty`). | 4,070 rows |
| **`orders`** | Customer orders (`order_status`: PENDING, CONFIRMED, CANCELLED). | 2 rows |
| **`order_items`** | Line items for each order (product ID, quantity, unit price). | 2 rows |
| **`reservations`** | Active and historical stock reservations (`reservation_status`). | 2 rows |
| **`stock_transactions`** | Transaction event log (`PURCHASE`, `SALE`, `RETURN`, `CANCELLATION`). | 4,074 rows |
| **`stock_ledger`** | Immutable append-only inventory balance ledger. | 4,074 rows |
| **`audit_logs`** | Chronological security and lifecycle audit log. | 6 rows |

---

## 12. Important REST API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health/db` | Health probe returning database status, server timestamp, and row counts. |
| `GET` | `/api/products` | Paginated product listing with SKU, name, and stock status filters. |
| `POST` | `/api/inventory/receive` | Receives new stock intake into inventory with ledger update. |
| `POST` | `/api/orders` | Creates a customer order and atomically reserves inventory. |
| `POST` | `/api/orders/:id/confirm` | Confirms a pending order and deducts physical reserved stock. |
| `POST` | `/api/orders/:id/cancel` | Cancels a pending order and releases reserved stock back to available. |
| `POST` | `/api/orders/:id/return` | Processes a customer return and restores salable stock. |
| `GET` | `/api/inventory/ledger` | Retrieves the chronological append-only stock movement register. |
| `GET` | `/api/inventory/kpis` | Returns total product count, on-hand units, reserved units, and available units. |
| `GET` | `/api/audit-logs` | Retrieves system security events and state mutation audit logs. |

---

## 13. Core Invariant Formula

$$\boxed{\text{available} = \text{on\_hand} - \text{reserved}}$$

- **Invariant Check 1:** $\text{on\_hand} \ge 0$ (Physical items cannot be negative).
- **Invariant Check 2:** $\text{reserved} \ge 0$ (Reserved items cannot be negative).
- **Invariant Check 3:** $\text{reserved} \le \text{on\_hand}$ (Cannot reserve more physical stock than exists).
- **Invariant Check 4:** $\text{available} \ge 0$ (Cannot oversell stock).

This invariant is verified in both PostgreSQL CHECK constraints and in real-time on the React frontend dashboard badge.

---

## 14. Testing Performed & Verified Results

| Test Suite | Tests Run | Pass Rate | What Was Verified |
| :--- | :---: | :---: | :--- |
| **Backend Vitest Suite** | 67 tests | **100% Passed** | Product adapter, auth tokens, DB pool, router contracts, role boundaries. |
| **Frontend Node Suite** | 17 tests | **100% Passed** | Session storage, demo invariant calculations, API adapters, error mapping. |
| **Frontend Production Build**| Vite build | **100% Clean** | Zero build warnings/errors; bundled cleanly in under 400ms. |
| **Phase 3 Live Transaction** | 6 operations | **100% Verified** | Executed against live Neon PostgreSQL database on Product 1 (`85123A`). |

---

## 15. Recommended Demonstration Sequence for Tomorrow

Follow this sequence during your presentation:

1. **Start on the Dashboard (`#dashboard`):**
   - Point out the green badge: **"Neon Connected (inventory_db) · Live Mode"**.
   - Show the 4 KPI cards: **4,070 Products**, **4,07,002 Stock on Hand**, **4,07,002 Available**, and **0 Reserved**.
   - Point out the green verification pill: **"available (407002) = on_hand (407002) - reserved (0) STRICTLY SATISFIED"**.
2. **Show the Product Catalogue (`#products`):**
   - Search for SKU `85123A` (`White hanging heart`).
   - Show that On-Hand is **102**, Reserved is **0**, and Available is **102** (reflecting our Phase 3 intake of 2 units).
   - Point out the smooth 50-item pagination at the bottom (page 1 of 82).
3. **Show Customer Orders & Transactions (`#transactions`):**
   - Point out the two live orders created in Neon:
     - `ORD-2026-014` (`Phase 3 Test Customer`): Status **`CONFIRMED`** (₹2.55).
     - `ORD-2026-015` (`Phase 3 Cancellation Customer`): Status **`CANCELLED`** (₹2.55).
4. **Show the Stock Ledger & Audit Trail (`#audit-logs`):**
   - In **Stock Movements**, show the top 4 transactions for SKU `85123A`: `CANCELLATION` (0), `RETURN` (+1), `SALE` (-1), and `PURCHASE` (+2).
   - In **System Audit Trail**, show the 6 corresponding audit records logging who performed each action.
5. **Demonstrate Role-Based Access Control:**
   - In the top-right role preview dropdown, switch to **Staff** $\rightarrow$ show that product creation is hidden.
   - Switch to **Customer** $\rightarrow$ show that internal management views are blocked.
   - Switch back to **Admin** or **Owner** $\rightarrow$ full access restored.
6. **Demonstrate Operational Safety (Mode Switcher):**
   - Click **"Mode: Live DB"** in the top bar to toggle to **"Mode: Demo"**.
   - Explain: *"This switches to an isolated in-memory sandbox where we can test without modifying real database records."*
   - Toggle back to **"Mode: Live DB"** $\rightarrow$ live Neon records immediately reappear.

---

## 16. Known Limitations & Future Work

- **User Accounts Storage:** Authentication currently uses a cryptographically secure environment service (`AUTH_USERS` scrypt hashes + JWTs). Connecting the PostgreSQL `users` table directly for dynamic user registration is scheduled for the next milestone.
- **Product Categories:** The P1 schema currently does not have a `category` column; the frontend cleanly displays `"Uncategorized"` without crashing.
- **P2 / P3 Future Integration:** Full trie-based prefix searching (P2) and load-stress concurrency testing (P3) will be integrated by the respective teammates.

---

## 17. Questions Your Sir Might Ask & Simple, Confident Answers

### Q1: "What is the difference between Physical On-Hand stock and Available stock?"
> **Answer:** *"On-hand stock is the actual physical merchandise physically sitting in our warehouse. Available stock is what is currently available to sell to new customers. When a customer places an order, the stock is reserved: physical on-hand stays the same, but available stock decreases. Only when the order is confirmed and dispatched does physical stock leave the building."*

### Q2: "How do you prevent two customers from reserving the last remaining unit at the exact same time?"
> **Answer:** *"We use database-level row locking with PostgreSQL's `SELECT ... FOR UPDATE`. When an order is placed, our backend locks that product's inventory row inside a database transaction. The second customer's request must wait for the lock. When the first transaction commits, available stock becomes 0, so the second transaction immediately detects insufficient stock and safely rolls back."*

### Q3: "What prevents someone from tampering with or editing the stock ledger?"
> **Answer:** *"Our database teammate P1 configured trigger rules named `no_ledger_update` and `no_ledger_delete` in PostgreSQL. If any user or application attempts an `UPDATE` or `DELETE` on the `stock_ledger` table, the database raises an exception and aborts the command. The ledger is physically append-only."*

### Q4: "What happens if a database operation fails halfway through?"
> **Answer:** *"We wrap every workflow inside an atomic PostgreSQL transaction using `BEGIN` and `COMMIT`. If any error occurs—such as a constraint violation or invalid quantity—the `catch` block issues an immediate `ROLLBACK`. This guarantees that partial updates never remain in the database."*

### Q5: "How does your frontend connect to your backend and database?"
> **Answer:** *"The React frontend communicates with our Express backend using JSON REST APIs over HTTP with Bearer token authentication. Our Express backend connects to our cloud PostgreSQL database on Neon using a secure connection pool with SSL certificate validation (`rejectUnauthorized: true`)."*

### Q6: "Why do you have both a Demo Mode and a Live Database Mode?"
> **Answer:** *"For reliability and fault-tolerance. Live DB Mode runs against our real cloud PostgreSQL database. Demo Mode provides an in-memory replica so that if internet connectivity fails or during student presentations, the entire system can still be safely demonstrated without risk of presentation failure."*
