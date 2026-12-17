# P3 — OS & Concurrency Engine

## Canonical Source Locations
- **Runtime Concurrency Primitives**: [`backend/src/engines/os/runtime/`](../../backend/src/engines/os/runtime/) (`mutual-exclusion.js`, `product-concurrency.js`, `retry-coordinator.js`, `concurrency-metrics.js`, `deadlock-recovery.js`, `lock-release.js`, `lock-timeout.js`)
- **Test Harness & Guardrails**: [`backend/src/engines/os/concurrency-harness.js`](../../backend/src/engines/os/concurrency-harness.js), [`fixture-manager.js`](../../backend/src/engines/os/fixture-manager.js), [`recovery-tester.js`](../../backend/src/engines/os/recovery-tester.js), [`test-db-guard.js`](../../backend/src/engines/os/test-db-guard.js)
- **Benchmark & Docs**: [`backend/scripts/run-concurrency-benchmark.js`](../../backend/scripts/run-concurrency-benchmark.js), [`backend/src/engines/os/README.md`](../../backend/src/engines/os/README.md)

## Tests
```powershell
cd backend
npx vitest run tests/concurrency.test.js tests/test-db-guard.test.js
```
