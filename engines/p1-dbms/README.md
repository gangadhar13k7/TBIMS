# P1 — DBMS Engine (Database & Transactions)

## Canonical Source Locations
- **Database Pool**: [`backend/src/engines/dbms/pool.js`](../../backend/src/engines/dbms/pool.js)
- **Transactional Operations**: [`backend/src/engines/dbms/p1-operations.js`](../../backend/src/engines/dbms/p1-operations.js)
- **Schema & Migrations**: [`database/01_create_products.sql`](../../database/01_create_products.sql) .. [`05_create_staging.sql`](../../database/05_create_staging.sql) and [`database/migrations/003_reservation_queue.sql`](../../database/migrations/003_reservation_queue.sql)
- **Documentation**: [`backend/src/engines/dbms/README.md`](../../backend/src/engines/dbms/README.md)

## Tests
```powershell
cd backend
npx vitest run tests/inventory-operations.test.js tests/p1-product-adapter.test.js tests/pool.test.js tests/migration-003-optional.test.js
npm run db:verify
```
