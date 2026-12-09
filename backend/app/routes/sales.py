from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.database import engine
from app.auth import get_authenticated_profile

router = APIRouter(prefix="/sales", tags=["Sales"])


class SaleItem(BaseModel):
    product_id: str = Field(min_length=1)
    quantity_sold: int = Field(gt=0)
    selling_price: float | None = Field(default=None, ge=0)


class SaleCreate(BaseModel):
    store_id: str | None = Field(default=None)
    product_id: str | None = Field(default=None)
    quantity_sold: int | None = Field(default=None, gt=0)
    selling_price: float | None = Field(default=None, ge=0)
    items: list[SaleItem] = Field(default_factory=list)


@router.get("/")
def get_sales(limit: int = 250, profile=Depends(get_authenticated_profile)):
    limit = min(max(limit, 1), 1000)
    try:
        with engine.connect() as connection:
            rows = connection.execute(
                text("""
                    SELECT
                        s.sale_id,
                        s.sale_date,
                        s.store_id,
                        st.store_name,
                        s.product_id,
                        p.product_name,
                        p.unit,
                        s.quantity_sold,
                        s.selling_price,
                        (s.quantity_sold * s.selling_price) AS total_amount,
                        s.created_at
                    FROM public.sales s
                    LEFT JOIN public.products p ON p.product_id = s.product_id
                    LEFT JOIN public.stores st ON st.store_id = s.store_id
                    WHERE s.store_id = :store_id
                    ORDER BY s.sale_date DESC, s.created_at DESC
                    LIMIT :limit
                """), {"limit": limit, "store_id": profile["store_id"]}
            ).mappings().all()
        return [dict(row) for row in rows]
    except Exception as error:
        print("Get sales error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to retrieve sales")


@router.post("/", status_code=201)
def create_sale(sale: SaleCreate, profile=Depends(get_authenticated_profile)):
    store_id = sale.store_id or profile["store_id"]
    if store_id != profile["store_id"]:
        raise HTTPException(status_code=403, detail="Cannot record a sale for another store")
    items = list(sale.items)
    if not items:
        if not sale.product_id or sale.quantity_sold is None:
            raise HTTPException(status_code=422, detail="Add at least one sale item")
        items = [SaleItem(
            product_id=sale.product_id,
            quantity_sold=sale.quantity_sold,
            selling_price=sale.selling_price,
        )]
    if len({item.product_id for item in items}) != len(items):
        raise HTTPException(status_code=422, detail="Duplicate products must be combined into one line")
    try:
        with engine.begin() as connection:
            store_exists = connection.execute(
                text("SELECT 1 FROM public.stores WHERE store_id = :store_id"),
                {"store_id": store_id},
            ).first()
            if not store_exists:
                raise HTTPException(status_code=404, detail="Store was not found")

            validated_items = []
            for item in items:
                product = connection.execute(
                    text("""
                        SELECT product_id, product_name, barcode, unit, unit_price
                        FROM public.products
                        WHERE product_id = :product_id
                    """),
                    {"product_id": item.product_id},
                ).mappings().first()
                if not product:
                    raise HTTPException(status_code=404, detail="Product was not found")

                batches = connection.execute(
                    text("""
                        SELECT batch_id, quantity_remaining
                        FROM public.inventory_batches
                        WHERE store_id = :store_id
                          AND product_id = :product_id
                          AND quantity_remaining > 0
                          AND expiry_date >= CURRENT_DATE
                        ORDER BY expiry_date ASC, batch_id ASC
                        FOR UPDATE
                    """),
                    {"store_id": store_id, "product_id": item.product_id},
                ).mappings().all()
                available = sum(int(row["quantity_remaining"] or 0) for row in batches)
                if available < item.quantity_sold:
                    raise HTTPException(
                        status_code=409,
                        detail=f"Not enough unexpired stock for {product['product_name']}. Available: {available} units.",
                    )
                price = float(item.selling_price if item.selling_price is not None else product["unit_price"] or 0)
                validated_items.append((item, product, price, batches))

            first_inserted = None
            receipt_items = []
            for item, product, price, batches in validated_items:
                remaining_to_deduct = item.quantity_sold
                for batch in batches:
                    if remaining_to_deduct <= 0:
                        break
                    batch_quantity = int(batch["quantity_remaining"] or 0)
                    deduction = min(batch_quantity, remaining_to_deduct)
                    connection.execute(
                        text("""
                            UPDATE public.inventory_batches
                            SET quantity_remaining = quantity_remaining - :deduction
                            WHERE batch_id = :batch_id
                        """),
                        {"deduction": deduction, "batch_id": batch["batch_id"]},
                    )
                    remaining_to_deduct -= deduction

                inserted = connection.execute(
                    text("""
                        INSERT INTO public.sales
                            (sale_date, store_id, product_id, quantity_sold, selling_price, created_at)
                        VALUES
                            (:sale_date, :store_id, :product_id, :quantity_sold, :selling_price, NOW())
                        RETURNING sale_id, sale_date, created_at
                    """),
                    {
                        "sale_date": date.today(),
                        "store_id": store_id,
                        "product_id": item.product_id,
                        "quantity_sold": item.quantity_sold,
                        "selling_price": price,
                    },
                ).mappings().first()
                if not inserted:
                    raise HTTPException(status_code=500, detail="Unable to confirm recorded sale")
                if first_inserted is None:
                    first_inserted = inserted
                receipt_items.append({
                    "sale_id": inserted["sale_id"],
                    "product_id": product["product_id"],
                    "product_name": product["product_name"],
                    "barcode": product["barcode"],
                    "unit": product["unit"],
                    "quantity_sold": item.quantity_sold,
                    "selling_price": price,
                    "total_amount": round(item.quantity_sold * price, 2),
                })

        return {
            "message": "Sale recorded and stock deducted using FEFO",
            "sale_id": first_inserted["sale_id"],
            "receipt_number": f"SALE-{date.today().strftime('%Y%m%d')}-{first_inserted['sale_id']}",
            "sale_date": first_inserted["sale_date"],
            "created_at": first_inserted["created_at"],
            "items": receipt_items,
            "quantity_sold": sum(row["quantity_sold"] for row in receipt_items),
            "total_amount": round(sum(row["total_amount"] for row in receipt_items), 2),
        }
    except HTTPException:
        raise
    except IntegrityError as error:
        print("Create sale integrity error:", repr(error))
        raise HTTPException(
            status_code=409,
            detail="Sale could not be recorded because it conflicts with existing sale or inventory data",
        )
    except Exception as error:
        print("Create sale error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to record sale")
