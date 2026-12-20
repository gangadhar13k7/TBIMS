# TBIMS — P3 (OS & Concurrency) Developer Package

## QUICK START – RUN WITHOUT NEON

``powershell
# Terminal 1 (Backend - starts cleanly without a database)
cd backend
npm ci
npm start

# Terminal 2 (Frontend - Demo Mode)
cd frontend
npm ci
Copy-Item .env.example .env.local
npm run dev
``

Open **http://localhost:5173** and sign in with the demo username and password below.

---

## LOCAL DEMO LOGIN CREDENTIALS

When `VITE_DEMO_MODE=true` (default in `frontend\.env.example`), authentication runs locally in your browser without Neon, PostgreSQL, `AUTH_USERS`, or JWT secrets:

| Role | Username | Password |
|---|---|---|
| Owner | `owner` | `Owner@123` |
| Admin | `admin` | `Admin@123` |
| Manager | `manager` | `Manager@123` |
| Staff | `staff` | `Staff@123` |
| Customer | `customer` | `Customer@123` |

- **Demo data persistence & reset**: Demo changes persist locally in your browser's `localStorage` (`tbims.demo-state.v1`) and never touch PostgreSQL or Neon. Click **Reset Demo Data** in the top bar (or clear `tbims.demo-state.v1`) to restore the initial sample dataset.
- **Switching to Real Database Mode**: Set `VITE_DEMO_MODE=false` in `frontend\.env.local`, configure your own `DATABASE_URL` and separate `TEST_DATABASE_URL` in `backend\.env`, run `npm --prefix backend run auth:seed`, and apply the SQL migrations in `database/`.

---

This is a self-contained local developer copy of the **Transaction-Based Inventory Management System (TBIMS)**.
All your code changes, local website, and database records remain completely isolated on your machine.

---

## QUICK START – RUN WITHOUT NEON

You can run the full TBIMS website and sample data **immediately** without Neon or PostgreSQL:

```powershell
# Terminal 1 (Backend - starts cleanly without a database)
cd backend
npm ci
npm start

# Terminal 2 (Frontend - Demo Mode)
cd frontend
npm ci
Copy-Item .env.example .env.local
npm run dev
```

Open **http://localhost:5173** in your browser and sign in with the username and password for your role below.

## LOCAL DEMO LOGIN CREDENTIALS

*(These are public local-demo credentials only. Demo mode must be enabled via `VITE_DEMO_MODE=true` in `frontend/.env.local`.)*

| Role | Username | Password |
| :--- | :--- | :--- |
| **Owner** | `owner` | `Owner@123` |
| **Admin** | `admin` | `Admin@123` |
| **Manager** | `manager` | `Manager@123` |
| **Staff** | `staff` | `Staff@123` |
| **Customer** | `customer` | `Customer@123` |

- Demo data (sample products, inventory, orders, reservations, and ledger movements) is stored locally in your browser's `localStorage` (`tbims.demo-state.v1`).
- Click **Reset Demo Data** in the app (or clear `tbims.demo-state.v1`) anytime to restore the initial baseline dataset.
- Demo mode is isolated to your browser and **never** writes to PostgreSQL or Neon.
- To switch to **Real Database Mode** later, set `VITE_DEMO_MODE=false` in `frontend/.env.local`, configure your own `DATABASE_URL` + `TEST_DATABASE_URL` in `backend/.env`, run `npm --prefix backend run auth:seed`, and apply the SQL migrations in `database/`.
## 4. Full Test Suite & Production Build

``powershell
npm --prefix backend test
npm --prefix frontend test
npm --prefix frontend run build
``







