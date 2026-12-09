
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import text
from datetime import timedelta
from app.database import engine
from app.schemas.batch import BatchCreate
from app.auth import get_authenticated_profile

router = APIRouter(prefix="/batches", tags=["Batches"])


@router.post("/")
def create_batch(batch: BatchCreate, profile=Depends(get_authenticated_profile)):
    if batch.store_id != profile["store_id"]:
        raise HTTPException(status_code=403, detail="Cannot create a batch for another store")
    try:
        with engine.connect() as connection:
            product_exists = connection.execute(
                text("SELECT 1 FROM public.products WHERE product_id = :product_id"),
                {"product_id": batch.product_id},
            ).first()
            store_exists = connection.execute(
                text("SELECT 1 FROM public.stores WHERE store_id = :store_id"),
                {"store_id": batch.store_id},
            ).first()
            duplicate = connection.execute(
                text("SELECT 1 FROM public.inventory_batches WHERE batch_code = :batch_code"),
                {"batch_code": batch.batch_code},
            ).first()
    except Exception as error:
        print("Batch reference validation error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to validate batch references")
    if not product_exists:
        raise HTTPException(status_code=404, detail="Product was not found")
    if not store_exists:
        raise HTTPException(status_code=404, detail="Authenticated store was not found")
    if duplicate:
        raise HTTPException(status_code=409, detail="A batch with this code already exists")
    if batch.manufacturing_date and batch.expiry_date:
        try:
            with engine.connect() as connection:
                shelf_life_days = connection.execute(
                    text("SELECT shelf_life_days FROM public.products WHERE product_id = :product_id"),
                    {"product_id": batch.product_id},
                ).scalar_one_or_none()
            if shelf_life_days is not None:
                latest_expiry = batch.manufacturing_date + timedelta(days=shelf_life_days)
                if batch.expiry_date > latest_expiry:
                    raise HTTPException(
                        status_code=422,
                        detail=f"Expiry date exceeds this product's {shelf_life_days}-day shelf life from its manufacturing date",
                    )
        except HTTPException:
            raise
        except Exception as error:
            print("Batch shelf-life validation error:", repr(error))
            raise HTTPException(status_code=500, detail="Unable to validate product shelf life")
    try:
        with engine.begin() as connection:

            # Generate the next batch ID
            next_id = connection.execute(
                text("SELECT nextval('public.batch_id_seq')")
            ).scalar_one()

            batch_id = f"B{next_id:05d}"

            # Insert batch into Supabase
            connection.execute(
                text("""
                    INSERT INTO public.inventory_batches
                    (
                        batch_id, store_id, product_id, batch_code,
                        quantity_received, quantity_remaining,
                        manufacturing_date, expiry_date
                    )
                    VALUES
                    (
                        :batch_id, :store_id, :product_id, :batch_code,
                        :quantity_received, :quantity_remaining,
                        :manufacturing_date, :expiry_date
                    )
                """),
                {
                    "batch_id": batch_id,
                    "store_id": batch.store_id,
                    "product_id": batch.product_id,
                    "batch_code": batch.batch_code,
                    "quantity_received": batch.quantity_received,
                    "quantity_remaining": batch.quantity_remaining,
                    "manufacturing_date": batch.manufacturing_date,
                    "expiry_date": batch.expiry_date
                }
            )

        return {
            "message": "Batch registered successfully",
            "batch_id": batch_id,
            "batch_code": batch.batch_code
        }

    except Exception as error:
        print("Batch registration error:", repr(error))
        raise HTTPException(
            status_code=500,
            detail="Unable to register batch"
        )


@router.get("/")
def get_batches(profile=Depends(get_authenticated_profile)):
    try:
        with engine.connect() as connection:
            result = connection.execute(
                text("""
                    SELECT *
                    FROM public.inventory_batches
                    WHERE store_id = :store_id
                    ORDER BY batch_id
                """),
                {"store_id": profile["store_id"]}
            )

            return [dict(row) for row in result.mappings().all()]

    except Exception as error:
        print("Get batches error:", repr(error))
        raise HTTPException(
            status_code=500,
            detail="Unable to retrieve batches"
        )
