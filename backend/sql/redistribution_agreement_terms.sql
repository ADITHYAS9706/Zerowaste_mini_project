-- Apply after manager_modules.sql and store_community_phase.sql.

BEGIN;

ALTER TABLE public.community_requests
    ADD COLUMN IF NOT EXISTS source_confirmed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS destination_confirmed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS agreed_dispatch_time TIME;

ALTER TABLE public.redistribution_transfers
    ADD COLUMN IF NOT EXISTS agreed_unit_price NUMERIC(12, 2),
    ADD COLUMN IF NOT EXISTS agreed_fulfillment TEXT,
    ADD COLUMN IF NOT EXISTS agreed_dispatch_date DATE,
    ADD COLUMN IF NOT EXISTS agreed_dispatch_time TIME,
    ADD COLUMN IF NOT EXISTS agreement_instructions TEXT,
    ADD COLUMN IF NOT EXISTS source_confirmed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS destination_confirmed_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'redistribution_transfers_agreed_fulfillment_check'
          AND conrelid = 'public.redistribution_transfers'::regclass
    ) THEN
        ALTER TABLE public.redistribution_transfers
            ADD CONSTRAINT redistribution_transfers_agreed_fulfillment_check
            CHECK (agreed_fulfillment IS NULL OR agreed_fulfillment IN ('pickup', 'delivery', 'either'));
    END IF;
END $$;

UPDATE public.redistribution_transfers t
SET agreed_unit_price = r.agreed_unit_price,
    agreed_fulfillment = r.agreed_fulfillment,
    agreed_dispatch_date = r.agreed_dispatch_date,
agreed_dispatch_time = r.agreed_dispatch_time,
    agreement_instructions = r.agreement_instructions
FROM public.community_requests r
WHERE t.request_id = r.request_id
  AND t.agreed_unit_price IS NULL;

COMMIT;
