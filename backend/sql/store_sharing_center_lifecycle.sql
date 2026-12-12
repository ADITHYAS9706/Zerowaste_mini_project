-- Apply after manager_modules.sql, store_community_phase.sql, and
-- redistribution_agreement_terms.sql.

BEGIN;

ALTER TABLE public.community_offers
    ADD COLUMN IF NOT EXISTS quantity_published INTEGER;

UPDATE public.community_offers o
SET quantity_published = o.quantity_available + COALESCE((
    SELECT SUM(t.transfer_quantity)
    FROM public.redistribution_transfers t
    WHERE t.offer_id = o.offer_id
      AND t.dispatched_at IS NOT NULL
), 0)
WHERE o.quantity_published IS NULL;

ALTER TABLE public.community_offers
    ALTER COLUMN quantity_published SET NOT NULL;

ALTER TABLE public.community_offers
    DROP CONSTRAINT IF EXISTS community_offers_quantity_published_check;

ALTER TABLE public.community_offers
    ADD CONSTRAINT community_offers_quantity_published_check
    CHECK (quantity_published >= 0);

ALTER TABLE public.community_offers
    DROP CONSTRAINT IF EXISTS community_offers_listing_status_check;

ALTER TABLE public.community_offers
    ADD CONSTRAINT community_offers_listing_status_check
    CHECK (listing_status IN (
        'available', 'unavailable', 'partially_reserved', 'fully_reserved',
        'closed', 'expired', 'cancelled', 'completed'
    ));

CREATE INDEX IF NOT EXISTS idx_community_offers_active_newest
    ON public.community_offers (created_at DESC, offer_id DESC)
    WHERE status = 'open'
      AND listing_status NOT IN ('closed', 'cancelled', 'expired', 'unavailable', 'completed');

CREATE INDEX IF NOT EXISTS idx_community_offers_active_expiry
    ON public.community_offers (expiry_date, created_at DESC, offer_id DESC)
    WHERE status = 'open'
      AND listing_status NOT IN ('closed', 'cancelled', 'expired', 'unavailable', 'completed');

CREATE INDEX IF NOT EXISTS idx_community_offers_active_price
    ON public.community_offers (unit_price, created_at DESC, offer_id DESC)
    WHERE status = 'open'
      AND listing_status NOT IN ('closed', 'cancelled', 'expired', 'unavailable', 'completed');

CREATE INDEX IF NOT EXISTS idx_community_offers_active_quantity
    ON public.community_offers (
        (GREATEST(quantity_available - COALESCE(reserved_quantity, 0), 0))
    )
    WHERE status = 'open'
      AND listing_status NOT IN ('closed', 'cancelled', 'expired', 'unavailable', 'completed');

CREATE INDEX IF NOT EXISTS idx_products_category_normalized
    ON public.products (lower(COALESCE(category, '')));

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_roles WHERE rolname = 'zerowastenet_community_reader'
    ) THEN
        CREATE ROLE zerowastenet_community_reader NOLOGIN NOBYPASSRLS;
    ELSE
        ALTER ROLE zerowastenet_community_reader NOLOGIN NOBYPASSRLS;
    END IF;
    IF current_user <> 'zerowastenet_community_reader' THEN
        EXECUTE format(
            'GRANT zerowastenet_community_reader TO %I',
            current_user
        );
    END IF;
    IF current_user <> 'postgres'
       AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
        EXECUTE 'GRANT zerowastenet_community_reader TO postgres';
    END IF;
END $$;

GRANT USAGE ON SCHEMA public, auth TO zerowastenet_community_reader;
GRANT EXECUTE ON FUNCTION auth.uid() TO zerowastenet_community_reader;
GRANT SELECT (
    offer_id, store_id, product_id, batch_id, quantity_available, quantity_published,
    reserved_quantity, unit, unit_price, expiry_date, pickup_deadline,
    description, notes, transfer_type, listing_status, status, created_at,
    fulfillment_option, near_expiry, sharing_radius_km
) ON public.community_offers TO zerowastenet_community_reader;
GRANT SELECT (user_id, store_id) ON public.profiles TO zerowastenet_community_reader;
GRANT SELECT (store_id, store_name, address, latitude, longitude)
    ON public.stores TO zerowastenet_community_reader;
GRANT SELECT (product_id, product_name, category, unit)
    ON public.products TO zerowastenet_community_reader;
GRANT SELECT (batch_id, batch_code)
    ON public.inventory_batches TO zerowastenet_community_reader;

ALTER TABLE public.community_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_batches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS community_reader_own_profile ON public.profiles;
CREATE POLICY community_reader_own_profile ON public.profiles
    FOR SELECT TO zerowastenet_community_reader
    USING (user_id::TEXT = auth.uid()::TEXT);

DROP POLICY IF EXISTS community_reader_published_offers ON public.community_offers;
CREATE POLICY community_reader_published_offers ON public.community_offers
    FOR SELECT TO zerowastenet_community_reader
    USING (
        store_id = (
            SELECT p.store_id
            FROM public.profiles p
            WHERE p.user_id::TEXT = auth.uid()::TEXT
        )
        OR (
            status = 'open'
            AND listing_status NOT IN ('closed', 'cancelled', 'expired', 'unavailable', 'completed')
            AND expiry_date >= CURRENT_DATE
            AND GREATEST(quantity_available - COALESCE(reserved_quantity, 0), 0) > 0
        )
    );

DROP POLICY IF EXISTS community_reader_listed_stores ON public.stores;
CREATE POLICY community_reader_listed_stores ON public.stores
    FOR SELECT TO zerowastenet_community_reader
    USING (
        store_id = (
            SELECT p.store_id
            FROM public.profiles p
            WHERE p.user_id::TEXT = auth.uid()::TEXT
        )
        OR EXISTS (
            SELECT 1
            FROM public.community_offers o
            WHERE o.store_id = stores.store_id
              AND o.status = 'open'
              AND o.listing_status NOT IN ('closed', 'cancelled', 'expired', 'unavailable', 'completed')
              AND o.expiry_date >= CURRENT_DATE
              AND GREATEST(o.quantity_available - COALESCE(o.reserved_quantity, 0), 0) > 0
        )
    );

DROP POLICY IF EXISTS community_reader_listed_products ON public.products;
CREATE POLICY community_reader_listed_products ON public.products
    FOR SELECT TO zerowastenet_community_reader
    USING (
        EXISTS (
            SELECT 1
            FROM public.community_offers o
            WHERE o.product_id = products.product_id
        )
    );

DROP POLICY IF EXISTS community_reader_listed_batches ON public.inventory_batches;
CREATE POLICY community_reader_listed_batches ON public.inventory_batches
    FOR SELECT TO zerowastenet_community_reader
    USING (
        EXISTS (
            SELECT 1
            FROM public.community_offers o
            WHERE o.batch_id = inventory_batches.batch_id
        )
    );

COMMIT;
