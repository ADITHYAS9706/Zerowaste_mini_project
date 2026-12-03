-- Run in Supabase SQL Editor before using product barcode scanning.

ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS barcode TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_products_barcode
    ON public.products (barcode)
    WHERE barcode IS NOT NULL AND barcode <> '';
