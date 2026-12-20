import crypto from "node:crypto";

export class IdempotencyConflictError extends Error {
  constructor(message = "The idempotency key was reused with different request data.") {
    super(message);
    this.name = "IdempotencyConflictError";
    this.code = "IDEMPOTENCY_CONFLICT";
    this.statusCode = 409;
  }
}

export class IdempotencyValidationError extends Error {
  constructor(message = "Idempotency key is invalid.") {
    super(message);
    this.name = "IdempotencyValidationError";
    this.code = "INVALID_IDEMPOTENCY_KEY";
    this.statusCode = 400;
  }
}

function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object" && !Buffer.isBuffer(value)) {
    return Object.keys(value)
      .sort()
      .reduce((acc, key) => {
        if (value[key] !== undefined) {
          acc[key] = canonicalize(value[key]);
        }
        return acc;
      }, {});
  }
  return value;
}

export function computeRequestHash(payload) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonicalize(payload)), "utf8")
    .digest();
}

function sameHash(left, right) {
  const a = Buffer.isBuffer(left) ? left : Buffer.from(left || []);
  const b = Buffer.isBuffer(right) ? right : Buffer.from(right || []);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function normalizeIdempotencyKey(rawKey) {
  if (rawKey === undefined || rawKey === null || rawKey === "") {
    return null;
  }
  if (typeof rawKey !== "string" || !rawKey.trim() || Buffer.byteLength(rawKey, "utf8") > 255) {
    throw new IdempotencyValidationError(
      "X-Idempotency-Key must be a non-empty string up to 255 bytes."
    );
  }
  return rawKey;
}

export async function isIdempotencyTableAvailable(client) {
  const res = await client.query(
    "SELECT to_regclass('public.idempotency_keys') IS NOT NULL AS exists;"
  );
  return Boolean(res?.rows?.[0]?.exists);
}

/**
 * Begins persistent idempotency tracking inside an active PostgreSQL transaction.
 * Returns { active: false } if no idempotencyKey was supplied or table is unavailable.
 * Returns { active: true, replay } if a completed response was already recorded.
 * Returns { active: true, actorScope, operationType, idempotencyKey } when caller should execute work.
 */
export async function beginIdempotency(
  client,
  { operationType, idempotencyKey, actorScope, actorUserId = null, payload }
) {
  const key = normalizeIdempotencyKey(idempotencyKey);
  if (!key) {
    return { active: false };
  }

  const available = await isIdempotencyTableAvailable(client);
  if (!available) {
    return { active: false };
  }

  const normalizedActor =
    typeof actorScope === "string" && actorScope.trim()
      ? actorScope.trim().toLowerCase().slice(0, 128)
      : "system";
  const hash = computeRequestHash(payload);

  const inserted = await client.query(
    `INSERT INTO public.idempotency_keys
       (actor_scope, operation_type, idempotency_key, actor_user_id, request_hash, status)
     VALUES ($1, $2, $3, $4, $5, 'IN_PROGRESS')
     ON CONFLICT (actor_scope, operation_type, idempotency_key) DO NOTHING
     RETURNING idempotency_key_id;`,
    [normalizedActor, operationType, key, actorUserId, hash]
  );

  if (inserted.rows.length > 0) {
    return {
      active: true,
      actorScope: normalizedActor,
      operationType,
      idempotencyKey: key,
    };
  }

  const existingRes = await client.query(
    `SELECT request_hash, status, response_body
     FROM public.idempotency_keys
     WHERE actor_scope = $1 AND operation_type = $2 AND idempotency_key = $3
     FOR UPDATE;`,
    [normalizedActor, operationType, key]
  );

  const existing = existingRes.rows[0];
  if (
    !existing ||
    !sameHash(existing.request_hash, hash) ||
    existing.status !== "COMPLETED" ||
    existing.response_body == null
  ) {
    throw new IdempotencyConflictError();
  }

  const replay =
    typeof existing.response_body === "string"
      ? JSON.parse(existing.response_body)
      : existing.response_body;

  return {
    active: true,
    actorScope: normalizedActor,
    operationType,
    idempotencyKey: key,
    replay,
  };
}

export async function completeIdempotency(client, token, responseBody, responseStatus = 200) {
  if (!token?.active || token.replay !== undefined) {
    return responseBody;
  }

  await client.query(
    `UPDATE public.idempotency_keys
     SET status = 'COMPLETED',
         response_status = $1,
         response_body = $2::jsonb,
         completed_at = clock_timestamp()
     WHERE actor_scope = $3 AND operation_type = $4 AND idempotency_key = $5;`,
    [
      responseStatus,
      JSON.stringify(responseBody),
      token.actorScope,
      token.operationType,
      token.idempotencyKey,
    ]
  );

  return responseBody;
}

export async function withIdempotency(client, options, work) {
  const token = await beginIdempotency(client, options);
  if (token.active && token.replay !== undefined) {
    return token.replay;
  }
  const result = await work();
  return completeIdempotency(client, token, result);
}
