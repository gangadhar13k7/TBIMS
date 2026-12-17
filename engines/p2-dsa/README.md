# P2 — DSA Engine (Search, Min-Heap & FIFO Queue)

## Canonical Source Locations
- **PostgreSQL Product Search**: [`backend/src/engines/dsa/search.js`](../../backend/src/engines/dsa/search.js)
- **In-Memory Product Filter**: [`backend/src/engines/dsa/product-search.js`](../../backend/src/engines/dsa/product-search.js)
- **Low-Stock Min-Heap**: [`backend/src/engines/dsa/low-stock-priority-queue.js`](../../backend/src/engines/dsa/low-stock-priority-queue.js)
- **FIFO Reservation Queue**: [`backend/src/engines/dsa/fifo-reservation-queue.js`](../../backend/src/engines/dsa/fifo-reservation-queue.js)
- **Engine Exports**: [`backend/src/engines/dsa/index.js`](../../backend/src/engines/dsa/index.js)

## Tests
```powershell
cd backend
npx vitest run tests/p2-dsa.test.js tests/p2-fifo-queue.test.js tests/p2-fifo-db.test.js
```
