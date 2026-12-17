# P1 — DBMS Engine

Implements PostgreSQL connectivity and transactional inventory operations:
- `pool.js`: Manages PostgreSQL connection pooling from `DATABASE_URL` or `DB_*` variables.
- `p1-operations.js`: Executes transactional product, stock receiving, order reservation, confirmation, cancellation, return, ledger, and audit queries.
- `products.js`: Legacy single-table module kept separate from active Express routes.
