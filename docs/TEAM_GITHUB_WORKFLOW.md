# TBIMS Team GitHub Workflow

Repository: `https://github.com/gangadhar13k7/TBIMS.git`

## Branches
- `main`: Official integrated TBIMS application (Render deployment & examiner target). **`main` is owner-managed by team agreement** (GitHub permissions and protection settings remain unchanged).
- `p1/dbms-engine`: P1 (DBMS) independent development branch.
- `p2/dsa-engine`: P2 (DSA) independent development branch.
- `p3/os-engine`: P3 (OS & Concurrency) independent development branch.
- `p4/wt-se-engine`: P4 (WT + SE) independent development branch.
- `integration/p2-p3-p4`: Preserved reference branch (do not push teammate work here or deploy from this branch).

## Teammate Rules
1. Develop and test locally using your already-distributed Developer ZIP.
2. Push **only** your own engine's relevant source files, tests, and documentation to **your assigned branch**.
3. **Do NOT push to `main`.**
4. **Do NOT open Pull Requests targeting `main`.**
5. **Do NOT merge branches** or push changes to another teammate's branch.
6. **Do NOT overwrite the whole monorepo** with your standalone ZIP folder — copy only your changed/new engine files into your Git clone.
7. Never commit `.env`, `.env.local`, credentials, `node_modules/`, or `frontend/dist/`.
8. When your work is ready, **inform the repository owner (`gangadhar13k7`) directly**. Only the owner decides what gets integrated into `main`.
