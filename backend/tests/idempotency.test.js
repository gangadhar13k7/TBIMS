import { describe, expect, it, vi } from "vitest";
import {
  IdempotencyConflictError,
  IdempotencyValidationError,
  beginIdempotency,
  computeRequestHash,
  normalizeIdempotencyKey,
  withIdempotency,
} from "../src/engines/dbms/idempotency.js";

describe("P1 persistent idempotency", () => {
  it("normalizes empty keys to null and rejects invalid keys", () => {
    expect(normalizeIdempotencyKey(undefined)).toBeNull();
    expect(normalizeIdempotencyKey(null)).toBeNull();
    expect(normalizeIdempotencyKey("")).toBeNull();
    expect(normalizeIdempotencyKey("req-123")).toBe("req-123");
    expect(() => normalizeIdempotencyKey("   ")).toThrow(IdempotencyValidationError);
    expect(() => normalizeIdempotencyKey("x".repeat(256))).toThrow(IdempotencyValidationError);
  });

  it("computes identical SHA-256 hashes regardless of object key order", () => {
    const a = computeRequestHash({ sku: "SKU1", quantity: 5, nested: { b: 2, a: 1 } });
    const b = computeRequestHash({ nested: { a: 1, b: 2 }, quantity: 5, sku: "SKU1" });
    expect(a.equals(b)).toBe(true);
  });

  it("executes work and completes idempotency on first request, then replays stored response", async () => {
    const store = new Map();
    const client = {
      async query(sql, params = []) {
        if (sql.includes("to_regclass('public.idempotency_keys')")) {
          return { rows: [{ exists: true }] };
        }
        if (sql.includes("INSERT INTO public.idempotency_keys")) {
          const [actorScope, operationType, key, , hash] = params;
          const mapKey = `${actorScope}:${operationType}:${key}`;
          if (store.has(mapKey)) return { rows: [] };
          store.set(mapKey, { request_hash: hash, status: "IN_PROGRESS", response_body: null });
          return { rows: [{ idempotency_key_id: 1 }] };
        }
        if (sql.includes("UPDATE public.idempotency_keys")) {
          const [, responseBody, actorScope, operationType, key] = params;
          const mapKey = `${actorScope}:${operationType}:${key}`;
          const rec = store.get(mapKey);
          rec.status = "COMPLETED";
          rec.response_body = JSON.parse(responseBody);
          return { rowCount: 1, rows: [] };
        }
        if (sql.includes("SELECT request_hash, status, response_body")) {
          const [actorScope, operationType, key] = params;
          const rec = store.get(`${actorScope}:${operationType}:${key}`);
          return { rows: rec ? [rec] : [] };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      },
    };

    const work = vi.fn(async () => ({ ok: true, id: 42 }));
    const first = await withIdempotency(
      client,
      {
        operationType: "RECEIVE",
        idempotencyKey: "key-1",
        actorScope: "manager",
        payload: { sku: "SKU1", quantity: 10 },
      },
      work
    );
    expect(first).toEqual({ ok: true, id: 42 });
    expect(work).toHaveBeenCalledTimes(1);

    const second = await withIdempotency(
      client,
      {
        operationType: "RECEIVE",
        idempotencyKey: "key-1",
        actorScope: "manager",
        payload: { quantity: 10, sku: "SKU1" },
      },
      work
    );
    expect(second).toEqual({ ok: true, id: 42 });
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("throws IdempotencyConflictError when same key is reused with different payload", async () => {
    const hash = computeRequestHash({ sku: "SKU1", quantity: 10 });
    const client = {
      async query(sql) {
        if (sql.includes("to_regclass")) return { rows: [{ exists: true }] };
        if (sql.includes("INSERT INTO public.idempotency_keys")) return { rows: [] };
        if (sql.includes("SELECT request_hash")) {
          return { rows: [{ request_hash: hash, status: "COMPLETED", response_body: { ok: true } }] };
        }
        return { rows: [] };
      },
    };

    await expect(
      beginIdempotency(client, {
        operationType: "RECEIVE",
        idempotencyKey: "key-1",
        actorScope: "manager",
        payload: { sku: "SKU1", quantity: 99 },
      })
    ).rejects.toThrow(IdempotencyConflictError);
  });
});
