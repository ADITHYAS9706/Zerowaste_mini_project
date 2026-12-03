-- Adds the reusable product shelf-life duration. Actual expiry dates remain batch-specific.

ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS shelf_life_days INTEGER;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'ck_products_shelf_life_days_positive'
          AND conrelid = 'public.products'::regclass
    ) THEN
        ALTER TABLE public.products
            ADD CONSTRAINT ck_products_shelf_life_days_positive
            CHECK (shelf_life_days IS NULL OR shelf_life_days > 0);
    END IF;
END
$$;
