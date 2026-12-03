-- ZeroWasteNet role/store authorization migration
-- Run in Supabase SQL Editor after backing up the database.

CREATE INDEX IF NOT EXISTS idx_profiles_role_store
    ON public.profiles (role, store_id);

CREATE INDEX IF NOT EXISTS idx_profiles_store
    ON public.profiles (store_id);

CREATE INDEX IF NOT EXISTS idx_inventory_batches_store
    ON public.inventory_batches (store_id);

CREATE INDEX IF NOT EXISTS idx_sales_store
    ON public.sales (store_id);

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'profiles_role_check'
    ) THEN
        ALTER TABLE public.profiles
            ADD CONSTRAINT profiles_role_check
            CHECK (role IN ('manager', 'staff'));
    END IF;
END $$;
