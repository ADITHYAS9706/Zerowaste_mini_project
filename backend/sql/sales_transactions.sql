-- Sales are individual transactions. A store may sell the same product multiple times per day.

ALTER TABLE public.sales
    DROP CONSTRAINT IF EXISTS sales_sale_date_store_id_product_id_key;
