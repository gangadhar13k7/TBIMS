# P4 — Web Technology & Software Engineering (Frontend + API)

## Canonical Source Locations
- **React + Vite Frontend**: [`frontend/src/`](../../frontend/src/) (Dashboard, Products, Stock Receiving, Transactions, Returns, Customer Shop, Cart, Orders, Auth)
- **Express API & Auth**: [`backend/src/server.js`](../../backend/src/server.js), [`backend/src/auth/`](../../backend/src/auth/), [`backend/src/middleware/`](../../backend/src/middleware/), [`backend/src/routes/`](../../backend/src/routes/), [`backend/src/services/product-service.js`](../../backend/src/services/product-service.js)

## Tests & Build
```powershell
npm --prefix frontend test
npm --prefix frontend run build
cd backend
npx vitest run tests/auth.test.js tests/initial-users.test.js tests/products.test.js tests/server.test.js tests/integration-gaps.test.js
```
