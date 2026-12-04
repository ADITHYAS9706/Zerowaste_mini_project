-- ZeroWasteNet OpenStreetMap integration
-- Review and run manually in Supabase SQL Editor.
-- This migration is additive and does not remove existing columns or data.

ALTER TABLE public.stores
    ADD COLUMN IF NOT EXISTS city TEXT,
    ADD COLUMN IF NOT EXISTS state TEXT,
    ADD COLUMN IF NOT EXISTS postal_code TEXT,
    ADD COLUMN IF NOT EXISTS place_id TEXT,
    ADD COLUMN IF NOT EXISTS geocoded_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_stores_coordinates
    ON public.stores (latitude, longitude)
    WHERE latitude IS NOT NULL AND longitude IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stores_city
    ON public.stores (city);

DO $$
DECLARE
    constraint_record RECORD;
BEGIN
    FOR constraint_record IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.redistribution_transfers'::regclass
          AND contype = 'c'
    LOOP
        EXECUTE format(
            'ALTER TABLE public.redistribution_transfers DROP CONSTRAINT %I',
            constraint_record.conname
        );
    END LOOP;

    ALTER TABLE public.redistribution_transfers
        ADD CONSTRAINT redistribution_transfers_status_check
        CHECK (status IN (
            'draft', 'requested', 'pending', 'accepted', 'rejected',
            'preparing', 'in_transit', 'received', 'completed', 'cancelled'
        ));
END $$;
