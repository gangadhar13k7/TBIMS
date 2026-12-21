-- Additive return disposition support. Existing inventory and ledger rows remain valid.
ALTER TABLE public.inventory
    ADD COLUMN IF NOT EXISTS damaged_qty INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS quarantine_qty INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.inventory'::regclass AND conname = 'check_damaged_qty') THEN
        ALTER TABLE public.inventory ADD CONSTRAINT check_damaged_qty CHECK (damaged_qty >= 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.inventory'::regclass AND conname = 'check_quarantine_qty') THEN
        ALTER TABLE public.inventory ADD CONSTRAINT check_quarantine_qty CHECK (quarantine_qty >= 0);
    END IF;
END $$;

ALTER TABLE public.stock_transactions
    ADD COLUMN IF NOT EXISTS order_item_id BIGINT NULL
        REFERENCES public.order_items(order_item_id) ON DELETE NO ACTION;

ALTER TABLE public.stock_ledger
    ADD COLUMN IF NOT EXISTS damaged_after INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS quarantine_after INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.stock_ledger'::regclass AND conname = 'check_ledger_damaged') THEN
        ALTER TABLE public.stock_ledger ADD CONSTRAINT check_ledger_damaged CHECK (damaged_after >= 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.stock_ledger'::regclass AND conname = 'check_ledger_quarantine') THEN
        ALTER TABLE public.stock_ledger ADD CONSTRAINT check_ledger_quarantine CHECK (quarantine_after >= 0);
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.stock_returns (
    stock_return_id BIGSERIAL PRIMARY KEY,
    transaction_id BIGINT NOT NULL UNIQUE REFERENCES public.stock_transactions(transaction_id) ON DELETE NO ACTION,
    order_item_id BIGINT NOT NULL REFERENCES public.order_items(order_item_id) ON DELETE NO ACTION,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    disposition VARCHAR(16) NOT NULL CHECK (disposition IN ('RESTOCK', 'DAMAGED', 'QUARANTINE')),
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_stock_transactions_order_item
    ON public.stock_transactions(order_item_id) WHERE order_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stock_returns_order_item
    ON public.stock_returns(order_item_id, created_at);
