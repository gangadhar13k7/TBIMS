# TBIMS Team GitHub Workflow (Preparation Guide)

Once the shared repository is initialized, teammates should clone the shared repository instead of exchanging ZIP files.

## Branch Strategy
- `main`: Protected integration branch (requires passing tests and Pull Request review).
- `p1/dbms`: P1 (DBMS) schema, transactions, and database operations.
- `p2/dsa`: P2 (DSA) search, min-heap low-stock queue, and FIFO waitlist.
- `p3/os-concurrency`: P3 (OS & Concurrency) locking, retry coordination, and benchmarks.
- `p4/wt-se`: P4 (WT + SE) React frontend, API integration, and auth/UX.

## Standard Workflow
1. Clone the shared repository and create/checkout your engine branch:
   ```powershell
   git checkout -b p1/dbms   # replace with your assigned branch
   ```
2. Work only within your owned files; coordinate before editing shared integration files (`backend/src/server.js`, `backend/src/routes/*`, `backend/src/services/product-service.js`).
3. Run your engine tests, full backend/frontend tests, and `frontend` build before committing.
4. Never commit `.env`, `.env.local`, `node_modules/`, or `dist/`.
5. Commit and push your branch:
   ```powershell
   git add <your-files>
   git commit -m "feat(pX): concise description of change"
   git push -u origin <your-branch>
   ```
6. Open a Pull Request into `main` on GitHub and request review from the integration lead.
