from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import text

from app.database import engine
from app.auth import get_authenticated_profile

router = APIRouter(prefix="/expiry", tags=["Expiry Management"])


@router.get("/")
def get_expiry_records(
    status: str = Query(default="all", pattern="^(all|expired|near|safe)$"),
    profile=Depends(get_authenticated_profile),
):
    try:
        with engine.connect() as connection:
            rows = connection.execute(
                text("""
                    SELECT
                        b.batch_id, b.batch_code, b.store_id, st.store_name,
                        b.product_id, p.product_name, p.unit,
                        b.quantity_received, b.quantity_remaining,
                        GREATEST(
                            b.quantity_remaining - COALESCE((
                                SELECT SUM(o.quantity_available)
                                FROM public.community_offers o
                                WHERE o.batch_id = b.batch_id
                                  AND o.status = 'open'
                                  AND COALESCE(to_jsonb(o)->>'listing_status', 'available')
                                      NOT IN ('closed', 'cancelled', 'expired', 'unavailable')
                            ), 0),
                            0
                        ) AS quantity_shareable,
                        b.manufacturing_date, b.expiry_date,
                        (b.expiry_date - CURRENT_DATE) AS days_to_expiry
                    FROM public.inventory_batches b
                    LEFT JOIN public.products p ON p.product_id = b.product_id
                    LEFT JOIN public.stores st ON st.store_id = b.store_id
                    WHERE b.quantity_remaining > 0
                      AND b.store_id = :store_id
                    ORDER BY b.expiry_date ASC, b.batch_id ASC
                """),
                {"store_id": profile["store_id"]}
            ).mappings().all()

        result = []
        for row in rows:
            item = dict(row)
            days = int(item["days_to_expiry"])
            item["expiry_status"] = "expired" if days < 0 else ("near" if days <= 7 else "safe")
            if status == "all" or item["expiry_status"] == status:
                result.append(item)
        return result
    except Exception as error:
        print("Expiry records error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to retrieve expiry records")
