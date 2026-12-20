-- P2 Phase 2B: Persistent FIFO Reservation Queue Migration
-- Target: Normalized TBIMS schema (applied to isolated test DB only until P1 sign-off)

BEGIN;

ALTER TABLE reservations
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

ALTER TABLE reservations
    DROP CONSTRAINT IF EXISTS check_reservation_status;

ALTER TABLE reservations
    ADD CONSTRAINT check_reservation_status
    CHECK (reservation_status IN (
        'ACTIVE',
        'WAITING',
        'CONFIRMED',
        'RELEASED',
        'EXPIRED'
    ));

CREATE TABLE IF NOT EXISTS reservation_queue (
    reservation_id BIGINT PRIMARY KEY
        REFERENCES reservations(reservation_id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL
        REFERENCES products(product_id),
    queue_position INTEGER NOT NULL,
    enqueued_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT check_reservation_queue_position
        CHECK (queue_position >= 1),
    CONSTRAINT unique_reservation_queue_position
        UNIQUE (product_id, queue_position) DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX IF NOT EXISTS idx_reservation_queue_product_position
    ON reservation_queue(product_id, queue_position);

CREATE INDEX IF NOT EXISTS idx_reservations_expiry
    ON reservations(reservation_status, expires_at);

COMMIT;
