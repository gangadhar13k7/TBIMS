-- P1 Persistent Idempotency Store
-- Survives server restarts and enforces atomic conflict detection via PostgreSQL

CREATE TABLE IF NOT EXISTS public.idempotency_keys (
    idempotency_key_id BIGSERIAL PRIMARY KEY,
    actor_scope VARCHAR(128) COLLATE "C" NOT NULL,
    operation_type VARCHAR(40) COLLATE "C" NOT NULL,
    idempotency_key VARCHAR(255) COLLATE "C" NOT NULL,
    actor_user_id BIGINT
        REFERENCES public.users(user_id) ON DELETE NO ACTION,
    hash_version SMALLINT NOT NULL DEFAULT 1,
    request_hash BYTEA NOT NULL,
    status VARCHAR(16) COLLATE "C" NOT NULL,
    response_status SMALLINT,
    response_body JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    completed_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,

    CONSTRAINT unique_idempotency_actor_operation_key
        UNIQUE (actor_scope, operation_type, idempotency_key),
    CONSTRAINT check_idempotency_actor_scope
        CHECK (BTRIM(actor_scope) <> ''),
    CONSTRAINT check_idempotency_operation_type
        CHECK (BTRIM(operation_type) <> ''),
    CONSTRAINT check_idempotency_key
        CHECK (
            BTRIM(idempotency_key) <> ''
            AND octet_length(idempotency_key) BETWEEN 1 AND 255
        ),
    CONSTRAINT check_idempotency_hash_version
        CHECK (hash_version > 0),
    CONSTRAINT check_idempotency_request_hash
        CHECK (octet_length(request_hash) = 32),
    CONSTRAINT check_idempotency_status
        CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
    CONSTRAINT check_idempotency_completion
        CHECK (
            (
                status = 'IN_PROGRESS'
                AND response_status IS NULL
                AND response_body IS NULL
                AND completed_at IS NULL
            )
            OR
            (
                status = 'COMPLETED'
                AND response_status BETWEEN 100 AND 599
                AND response_body IS NOT NULL
                AND completed_at IS NOT NULL
                AND completed_at >= created_at
            )
        ),
    CONSTRAINT check_idempotency_expiry
        CHECK (expires_at IS NULL OR expires_at >= created_at)
);

CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expiry
    ON public.idempotency_keys(expires_at)
    WHERE expires_at IS NOT NULL;
