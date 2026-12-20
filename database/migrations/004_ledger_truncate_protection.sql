-- P1 Ledger Truncate Protection
-- Complements database/04_ledger_protection.sql (which already blocks UPDATE and DELETE)

CREATE OR REPLACE FUNCTION public.prevent_ledger_truncate()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION USING
        ERRCODE = '55000',
        MESSAGE = 'Stock ledger records cannot be truncated';
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_trigger
        WHERE tgrelid = 'public.stock_ledger'::regclass
          AND tgname = 'no_ledger_truncate'
          AND NOT tgisinternal
    ) THEN
        CREATE TRIGGER no_ledger_truncate
        BEFORE TRUNCATE ON public.stock_ledger
        FOR EACH STATEMENT
        EXECUTE FUNCTION public.prevent_ledger_truncate();
    END IF;
END;
$$;
