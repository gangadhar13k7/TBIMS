# TBIMS Team GitHub Workflow

Repository: `https://github.com/gangadhar13k7/TBIMS.git`

## Branches
- `main`: Complete runnable integrated TBIMS application.
- `integration/p2-p3-p4`: Integrated P2/P3/P4 branch (P1 changes reviewed separately before integration).
- `p1/dbms-engine`: P1 (DBMS) development branch.
- `p2/dsa-engine`: P2 (DSA) development branch.
- `p3/os-engine`: P3 (OS & Concurrency) development branch.
- `p4/wt-se-engine`: P4 (WT + SE) development branch.

## Workflow
1. Clone `https://github.com/gangadhar13k7/TBIMS.git` and checkout your assigned branch.
2. Edit only your owned engine files; coordinate before modifying shared files (`backend/src/server.js`, `backend/src/routes/*`, `backend/src/services/product-service.js`).
3. Run `npm --prefix backend test`, `npm --prefix frontend test`, and `npm --prefix frontend run build` before committing.
4. Never commit `.env`, `.env.local`, `node_modules/`, or `frontend/dist/`.
5. Push your branch and open a Pull Request into `integration/p2-p3-p4` (or `main` after review).
