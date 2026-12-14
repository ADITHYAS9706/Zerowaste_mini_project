import csv
import math
from datetime import date, timedelta
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.database import engine
from app.auth import get_authenticated_profile

router = APIRouter(prefix="/redistribution", tags=["Redistribution"])
COMMUNITY_TRANSFER_MIGRATION_DETAIL = (
    "Apply backend/sql/manager_modules.sql, backend/sql/store_community_phase.sql, "
    "backend/sql/redistribution_agreement_terms.sql, and "
    "backend/sql/store_sharing_center_lifecycle.sql in the configured Supabase project."
)
BACKEND_DIR = Path(__file__).resolve().parents[2]
FORECAST_FILE = BACKEND_DIR / "seven_day_forecast.csv"


class TransferRequest(BaseModel):
    product_id: str = Field(min_length=1)
    from_store: str = Field(min_length=1)
    to_store: str = Field(min_length=1)
    transfer_quantity: int = Field(gt=0)
    notes: str | None = None


class TransferDecision(BaseModel):
    status: str = Field(pattern="^(accepted|rejected|preparing|in_transit|received|completed|cancelled)$")


@router.get("/recommendations")
def get_recommendations(profile=Depends(get_authenticated_profile)):
    try:
        today = date.today()
        current_store_id = str(profile["store_id"])
        future_forecast = {}
        if FORECAST_FILE.exists():
            with FORECAST_FILE.open("r", encoding="utf-8-sig", newline="") as file:
                for row in csv.DictReader(file):
                    forecast_date = date.fromisoformat(str(row.get("forecast_date", ""))[:10])
                    if today <= forecast_date <= today + timedelta(days=6):
                        key = (str(row.get("store_id")), str(row.get("product_id")))
                        future_forecast[key] = future_forecast.get(key, 0.0) + float(row.get("predicted_units") or row.get("predicted_demand") or 0)

        with engine.connect() as connection:
            stock_rows = connection.execute(text("""
                SELECT b.store_id, b.product_id,
                       SUM(b.quantity_remaining) AS available_stock,
                       MIN(b.expiry_date) AS earliest_expiry_date,
                       MAX(p.product_name) AS product_name,
                       MAX(p.category) AS category,
                       MAX(p.unit) AS unit,
                       MAX(p.base_daily_demand) AS base_daily_demand,
                       MAX(st.store_name) AS store_name,
                       MAX(st.address) AS store_address,
                       MAX(to_jsonb(st)->>'city') AS store_city,
                       MAX(st.latitude) AS latitude,
                       MAX(st.longitude) AS longitude
                FROM public.inventory_batches b
                JOIN public.products p ON p.product_id = b.product_id
                LEFT JOIN public.stores st ON st.store_id = b.store_id
                WHERE b.quantity_remaining > 0 AND b.expiry_date >= CURRENT_DATE
                  AND b.store_id IS NOT NULL
                GROUP BY b.store_id, b.product_id
            """)).mappings().all()
            sales_rows = connection.execute(text("""
                SELECT store_id, product_id, SUM(quantity_sold) AS sold_units
                FROM public.sales
                WHERE sale_date >= CURRENT_DATE - INTERVAL '14 days'
                GROUP BY store_id, product_id
            """)).mappings().all()
            product_rows = connection.execute(text("""
                SELECT product_id, product_name, category, unit, base_daily_demand
                FROM public.products
            """)).mappings().all()
            store_rows = connection.execute(text("""
                SELECT store_id, store_name, address,
                       COALESCE(to_jsonb(st)->>'city', '') AS city,
                       latitude, longitude
                FROM public.stores st
            """)).mappings().all()

        sales_map = {(str(r["store_id"]), str(r["product_id"])): float(r["sold_units"] or 0) for r in sales_rows}
        stock_map = {(str(r["store_id"]), str(r["product_id"])): dict(r) for r in stock_rows}
        store_map = {str(row["store_id"]): dict(row) for row in store_rows}
        records = []
        for product in product_rows:
            for store in store_rows:
                key = (str(store["store_id"]), str(product["product_id"]))
                stock_record = stock_map.get(key, {})
                if key in future_forecast:
                    demand = future_forecast[key]
                    basis = "7-day model forecast"
                elif key in sales_map:
                    demand = sales_map[key] / 2.0
                    basis = "recent 14-day sales estimate"
                else:
                    demand = float(product["base_daily_demand"] or 0) * 7
                    basis = "product baseline demand"
                available_stock = int(stock_record.get("available_stock") or 0)
                seven_day_demand = max(0, float(demand))
                reserve_stock = math.ceil(seven_day_demand * 1.2)
                records.append({
                    "store_id": key[0],
                    "store_name": store["store_name"],
                    "store_address": store.get("address"),
                    "store_city": store.get("city"),
                    "latitude": store.get("latitude"),
                    "longitude": store.get("longitude"),
                    "product_id": key[1],
                    "product_name": product["product_name"],
                    "category": product.get("category"),
                    "unit": product.get("unit"),
                    "available_stock": available_stock,
                    "earliest_expiry_date": stock_record.get("earliest_expiry_date"),
                    "seven_day_demand": seven_day_demand,
                    "reserve_stock": reserve_stock,
                    "shortage_quantity": max(0, reserve_stock - available_stock),
                    "surplus_quantity": max(0, available_stock - reserve_stock),
                    "demand_basis": basis,
                })

        remaining_surplus = {(r["store_id"], r["product_id"]): r["surplus_quantity"] for r in records}
        recommendations = []
        shortages = sorted((r for r in records if r["shortage_quantity"] > 0), key=lambda x: x["shortage_quantity"], reverse=True)
        for receiver in shortages:
            shortage = receiver["shortage_quantity"]
            donors = sorted(
                (r for r in records if r["product_id"] == receiver["product_id"] and r["store_id"] != receiver["store_id"]),
                key=lambda x: remaining_surplus.get((x["store_id"], x["product_id"]), 0), reverse=True,
            )
            for donor in donors:
                if shortage <= 0:
                    break
                donor_key = (donor["store_id"], donor["product_id"])
                transferable = remaining_surplus.get(donor_key, 0)
                if transferable <= 0:
                    continue
                quantity = min(shortage, transferable)
                source_store = store_map.get(donor["store_id"], {})
                destination_store = store_map.get(receiver["store_id"], {})
                earliest_expiry = donor["earliest_expiry_date"]
                recommendations.append({
                    "product_id": receiver["product_id"],
                    "product_name": receiver["product_name"],
                    "category": receiver["category"],
                    "unit": receiver["unit"],
                    "from_store": donor["store_id"],
                    "from_store_name": donor["store_name"],
                    "from_store_address": donor["store_address"],
                    "from_store_city": donor["store_city"],
                    "from_store_latitude": donor["latitude"],
                    "from_store_longitude": donor["longitude"],
                    "source_available_quantity": int(donor["available_stock"]),
                    "source_surplus_quantity": int(donor["surplus_quantity"]),
                    "expiry_date": earliest_expiry.isoformat() if earliest_expiry else None,
                    "days_to_expiry": (earliest_expiry - today).days if earliest_expiry else None,
                    "to_store": receiver["store_id"],
                    "to_store_name": receiver["store_name"],
                    "to_store_address": receiver["store_address"],
                    "to_store_city": receiver["store_city"],
                    "to_store_latitude": receiver["latitude"],
                    "to_store_longitude": receiver["longitude"],
                    "destination_available_quantity": int(receiver["available_stock"]),
                    "destination_shortage_quantity": int(receiver["shortage_quantity"]),
                    "transfer_quantity": int(quantity),
                    "transfer_type": "INTERNAL",
                    "demand_basis": receiver["demand_basis"],
                    "priority": "high" if receiver["available_stock"] == 0 else "medium",
                    "straight_line_distance_km": self_distance_km(
                        source_store.get("latitude"),
                        source_store.get("longitude"),
                        destination_store.get("latitude"),
                        destination_store.get("longitude"),
                    ),
                })
                remaining_surplus[donor_key] -= quantity
                shortage -= quantity
            if shortage > 0:
                recommendations.append({
                    "product_id": receiver["product_id"],
                    "product_name": receiver["product_name"],
                    "category": receiver["category"],
                    "unit": receiver["unit"],
                    "from_store": "EXTERNAL_SUPPLIER",
                    "from_store_name": "External supplier",
                    "to_store": receiver["store_id"],
                    "to_store_name": receiver["store_name"],
                    "to_store_address": receiver["store_address"],
                    "to_store_city": receiver["store_city"],
                    "destination_available_quantity": int(receiver["available_stock"]),
                    "destination_shortage_quantity": int(shortage),
                    "transfer_quantity": int(shortage),
                    "transfer_type": "PURCHASE",
                    "demand_basis": receiver["demand_basis"],
                    "priority": "high" if receiver["available_stock"] == 0 else "medium",
                })

        scoped_recommendations = [
            row for row in recommendations
            if (
                row["transfer_type"] == "INTERNAL"
                and str(row["from_store"]) == current_store_id
            ) or (
                row["transfer_type"] == "PURCHASE"
                and str(row["to_store"]) == current_store_id
            )
        ]
        return {
            "recommendations": scoped_recommendations,
            "inventory_positions": sum(1 for row in records if row["store_id"] == current_store_id),
            "computed_at": date.today().isoformat(),
            "basis": "Uses current 7-day model forecast when available; otherwise recent 14-day sales, then product baseline demand. Applies a 20% reserve.",
        }
    except Exception as error:
        print("Redistribution recommendations error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to calculate redistribution recommendations")


def self_distance_km(source_latitude, source_longitude, destination_latitude, destination_longitude):
    if None in (source_latitude, source_longitude, destination_latitude, destination_longitude):
        return None
    radians = math.radians
    latitude_delta = radians(float(destination_latitude) - float(source_latitude))
    longitude_delta = radians(float(destination_longitude) - float(source_longitude))
    value = (
        math.sin(latitude_delta / 2) ** 2
        + math.cos(radians(float(source_latitude)))
        * math.cos(radians(float(destination_latitude)))
        * math.sin(longitude_delta / 2) ** 2
    )
    return round(6371 * 2 * math.atan2(math.sqrt(value), math.sqrt(max(0.0, 1 - value))), 1)


@router.post("/transfers", status_code=201)
def create_transfer_request(
    transfer: TransferRequest,
    profile=Depends(get_authenticated_profile),
):
    source_store = str(profile["store_id"])
    if str(transfer.from_store) != source_store:
        raise HTTPException(status_code=403, detail="You can only create a transfer from your own store")
    if source_store == transfer.to_store:
        raise HTTPException(status_code=400, detail="Source and destination stores must be different")
    if source_store == "EXTERNAL_SUPPLIER":
        raise HTTPException(status_code=400, detail="External purchases are not internal transfer requests")
    try:
        with engine.begin() as connection:
            valid_product = connection.execute(
                text("SELECT 1 FROM public.products WHERE product_id = :product_id"),
                {"product_id": transfer.product_id},
            ).first()
            valid_stores = connection.execute(text("""
                SELECT COUNT(*) FROM public.stores
                WHERE store_id IN (:from_store, :to_store)
            """), {"from_store": source_store, "to_store": transfer.to_store}).scalar_one()
            if not valid_product or int(valid_stores) != 2:
                raise HTTPException(status_code=404, detail="The selected product or store was not found")
            source_batches = connection.execute(text("""
                SELECT batch_id, quantity_remaining
                FROM public.inventory_batches
                WHERE store_id = :from_store AND product_id = :product_id
                  AND expiry_date >= CURRENT_DATE AND quantity_remaining > 0
                ORDER BY expiry_date ASC, batch_id ASC
                FOR UPDATE
            """), {"from_store": source_store, "product_id": transfer.product_id}).mappings().all()
            duplicate = connection.execute(text("""
                SELECT transfer_id
                FROM public.redistribution_transfers
                WHERE product_id = :product_id
                  AND from_store = :from_store
                  AND to_store = :to_store
                  AND status IN ('requested', 'pending', 'accepted', 'approved', 'preparing', 'in_transit')
                LIMIT 1
            """), {
                "product_id": transfer.product_id,
                "from_store": source_store,
                "to_store": transfer.to_store,
            }).first()
            if duplicate:
                raise HTTPException(status_code=409, detail="An active transfer request already exists for this product and store")
            available = sum(int(batch["quantity_remaining"] or 0) for batch in source_batches)
            reserved = connection.execute(text("""
                SELECT COALESCE(SUM(transfer_quantity), 0)
                FROM public.redistribution_transfers
                WHERE product_id = :product_id
                  AND from_store = :from_store
                  AND status IN ('requested', 'pending', 'accepted', 'approved', 'preparing')
            """), {"product_id": transfer.product_id, "from_store": source_store}).scalar_one()
            if int(reserved or 0) + transfer.transfer_quantity > available:
                raise HTTPException(
                    status_code=409,
                    detail=f"Only {max(0, available - int(reserved or 0))} unreserved units are available at the source store",
                )
            result = connection.execute(text("""
                INSERT INTO public.redistribution_transfers
                    (product_id, from_store, to_store, transfer_quantity, status, notes, created_at)
                VALUES (:product_id, :from_store, :to_store, :transfer_quantity, 'requested', :notes, NOW())
                RETURNING transfer_id
            """), {
                "product_id": transfer.product_id,
                "from_store": source_store,
                "to_store": transfer.to_store,
                "transfer_quantity": transfer.transfer_quantity,
                "notes": transfer.notes,
            }).mappings().first()
        return {"message": "Transfer request created", "transfer_id": result["transfer_id"], "status": "requested"}
    except HTTPException:
        raise
    except Exception as error:
        print("Create transfer request error:", repr(error))
        raise HTTPException(status_code=500, detail=f"Unable to create transfer request. {COMMUNITY_TRANSFER_MIGRATION_DETAIL}")


@router.get("/transfers")
def get_transfer_requests(profile=Depends(get_authenticated_profile)):
    try:
        with engine.connect() as connection:
            rows = connection.execute(text("""
                SELECT t.transfer_id, t.product_id, p.product_name,
                       t.from_store, sf.store_name AS from_store_name,
                       sf.address AS from_store_address,
                       sf.latitude AS from_store_latitude,
                       sf.longitude AS from_store_longitude,
                       COALESCE(to_jsonb(sf)->>'city', '') AS from_store_city,
                       t.to_store, st.store_name AS to_store_name,
                       st.address AS to_store_address,
                       st.latitude AS to_store_latitude,
                       st.longitude AS to_store_longitude,
                       COALESCE(to_jsonb(st)->>'city', '') AS to_store_city,
                       t.transfer_quantity, t.status, t.notes, t.created_at,
                       t.offer_id, t.request_id, t.batch_id,
                       t.dispatched_at, t.received_at,
                       t.agreed_unit_price, t.agreed_fulfillment,
                       t.agreed_dispatch_date, t.agreed_dispatch_time,
                       t.agreement_instructions,
                       t.source_confirmed_at, t.destination_confirmed_at
                FROM public.redistribution_transfers t
                LEFT JOIN public.products p ON p.product_id = t.product_id
                LEFT JOIN public.stores sf ON sf.store_id = t.from_store
                LEFT JOIN public.stores st ON st.store_id = t.to_store
                WHERE t.from_store = :store_id OR t.to_store = :store_id
                ORDER BY t.created_at DESC
                """), {"store_id": str(profile["store_id"])}).mappings().all()
        return [dict(row) for row in rows]
    except Exception as error:
        print("Transfer requests error:", repr(error))
        raise HTTPException(status_code=500, detail=f"Unable to retrieve transfer requests. {COMMUNITY_TRANSFER_MIGRATION_DETAIL}")


@router.patch("/transfers/{transfer_id}")
def update_transfer_status(
    transfer_id: int,
    decision: TransferDecision,
    profile=Depends(get_authenticated_profile),
):
    try:
        with engine.begin() as connection:
            transfer = connection.execute(text("""
                SELECT transfer_id, from_store, to_store, product_id,
                       transfer_quantity, status, offer_id, request_id,
                       batch_id, dispatched_at, received_at
                FROM public.redistribution_transfers
                WHERE transfer_id = :transfer_id
                FOR UPDATE
            """), {"transfer_id": transfer_id}).mappings().first()
            if not transfer:
                raise HTTPException(status_code=404, detail="Transfer request was not found")

            store_id = str(profile["store_id"])
            if decision.status in ("accepted", "rejected"):
                if store_id != str(transfer["to_store"]):
                    raise HTTPException(status_code=403, detail="Only the destination store can accept or reject this request")
            elif decision.status in ("preparing", "in_transit", "cancelled"):
                if store_id != str(transfer["from_store"]):
                    raise HTTPException(status_code=403, detail="Only the source store can update dispatch status")
            elif decision.status in ("received", "completed"):
                if store_id != str(transfer["to_store"]):
                    raise HTTPException(status_code=403, detail="Only the destination store can confirm receipt")

            if decision.status in ("accepted", "rejected") and transfer["status"] not in ("requested", "pending"):
                raise HTTPException(status_code=409, detail="This transfer has already been reviewed")
            if decision.status == "accepted" and not transfer["request_id"]:
                source_batches = connection.execute(text("""
                    SELECT batch_id, quantity_remaining
                    FROM public.inventory_batches
                    WHERE store_id = :store_id
                      AND product_id = :product_id
                      AND expiry_date >= CURRENT_DATE
                      AND quantity_remaining > 0
                    ORDER BY expiry_date ASC, batch_id ASC
                    FOR UPDATE
                """), {
                    "store_id": str(transfer["from_store"]),
                    "product_id": str(transfer["product_id"]),
                }).mappings().all()
                available = sum(int(batch["quantity_remaining"] or 0) for batch in source_batches)
                already_reserved = connection.execute(text("""
                    SELECT COALESCE(SUM(transfer_quantity), 0)
                    FROM public.redistribution_transfers
                    WHERE product_id = :product_id
                      AND from_store = :from_store
                      AND (
                          status IN ('accepted', 'approved', 'preparing')
                          OR (request_id IS NOT NULL AND status IN ('requested', 'pending'))
                      )
                      AND transfer_id <> :transfer_id
                """), {
                    "product_id": str(transfer["product_id"]),
                    "from_store": str(transfer["from_store"]),
                    "transfer_id": transfer_id,
                }).scalar_one()
                if int(already_reserved or 0) + int(transfer["transfer_quantity"]) > available:
                    raise HTTPException(status_code=409, detail="Accepting this request would exceed unreserved source stock")
            if decision.status == "preparing" and transfer["status"] != "accepted":
                raise HTTPException(status_code=409, detail="Accept the transfer before preparing it")
            if decision.status == "cancelled" and (
                transfer["status"] in ("in_transit", "received", "completed", "cancelled")
                or transfer["dispatched_at"]
            ):
                raise HTTPException(status_code=409, detail="A dispatched or completed transfer cannot be cancelled")
            if decision.status == "in_transit":
                if transfer["status"] not in ("accepted", "preparing"):
                    raise HTTPException(status_code=409, detail="The transfer must be accepted before dispatch")
                if transfer["request_id"]:
                    agreement = connection.execute(text("""
                        SELECT agreement_status
                        FROM public.community_requests
                        WHERE request_id = :request_id
                        FOR SHARE
                    """), {"request_id": transfer["request_id"]}).mappings().first()
                    if not agreement or agreement["agreement_status"] != "confirmed":
                        raise HTTPException(
                            status_code=409,
                            detail="Both stores must confirm the transfer terms before dispatch",
                        )
                transfer_detail = connection.execute(text("""
                    SELECT dispatched_at, batch_id
                    FROM public.redistribution_transfers
                    WHERE transfer_id = :transfer_id
                    FOR UPDATE
                """), {"transfer_id": transfer_id}).mappings().first()
                if transfer_detail and transfer_detail["dispatched_at"]:
                    raise HTTPException(status_code=409, detail="This transfer has already been dispatched")
                batch_id = transfer_detail["batch_id"] if transfer_detail else transfer["batch_id"]
                if batch_id:
                    source_batch = connection.execute(text("""
                        SELECT batch_id, quantity_remaining
                        FROM public.inventory_batches
                        WHERE batch_id = :batch_id
                          AND store_id = :store_id
                          AND product_id = :product_id
                        FOR UPDATE
                    """), {
                        "batch_id": batch_id,
                        "store_id": str(transfer["from_store"]),
                        "product_id": str(transfer["product_id"]),
                    }).mappings().first()
                    if not source_batch or int(source_batch["quantity_remaining"] or 0) < int(transfer["transfer_quantity"]):
                        raise HTTPException(status_code=409, detail="Source batch no longer has enough quantity")
                    batches = [source_batch]
                else:
                    batches = connection.execute(text("""
                        SELECT batch_id, quantity_remaining
                        FROM public.inventory_batches
                        WHERE store_id = :store_id
                          AND product_id = :product_id
                          AND expiry_date >= CURRENT_DATE
                          AND quantity_remaining > 0
                        ORDER BY expiry_date ASC, batch_id ASC
                        FOR UPDATE
                    """), {
                        "store_id": str(transfer["from_store"]),
                        "product_id": str(transfer["product_id"]),
                    }).mappings().all()
                available = sum(int(batch["quantity_remaining"] or 0) for batch in batches)
                if available < int(transfer["transfer_quantity"]):
                    raise HTTPException(status_code=409, detail="Source stock no longer has enough quantity")
                remaining = int(transfer["transfer_quantity"])
                for batch in batches:
                    if remaining <= 0:
                        break
                    quantity = min(remaining, int(batch["quantity_remaining"] or 0))
                    connection.execute(text("""
                        UPDATE public.inventory_batches
                        SET quantity_remaining = quantity_remaining - :quantity
                        WHERE batch_id = :batch_id
                    """), {"quantity": quantity, "batch_id": batch["batch_id"]})
                    connection.execute(text("""
                        INSERT INTO public.redistribution_transfer_batches
                            (transfer_id, source_batch_id, quantity)
                        VALUES (:transfer_id, :source_batch_id, :quantity)
                        ON CONFLICT (transfer_id, source_batch_id) DO NOTHING
                    """), {
                        "transfer_id": transfer_id,
                        "source_batch_id": batch["batch_id"],
                        "quantity": quantity,
                    })
                    remaining -= quantity
                if transfer["offer_id"]:
                    connection.execute(text("""
                        UPDATE public.community_offers
                        SET quantity_available = GREATEST(quantity_available - :quantity, 0),
                            reserved_quantity = GREATEST(COALESCE(reserved_quantity, 0) - :quantity, 0),
                            listing_status = CASE
                                WHEN GREATEST(quantity_available - :quantity, 0) = 0 THEN 'fully_reserved'
                                WHEN GREATEST(COALESCE(reserved_quantity, 0) - :quantity, 0) >= GREATEST(quantity_available - :quantity, 0) THEN 'fully_reserved'
                                WHEN GREATEST(COALESCE(reserved_quantity, 0) - :quantity, 0) > 0 THEN 'partially_reserved'
                                ELSE 'available'
                            END
                        WHERE offer_id = :offer_id
                    """), {
                        "quantity": int(transfer["transfer_quantity"]),
                        "offer_id": transfer["offer_id"],
                    })
                connection.execute(text("""
                    UPDATE public.redistribution_transfers
                    SET dispatched_at = NOW()
                    WHERE transfer_id = :transfer_id
                """), {"transfer_id": transfer_id})

            if decision.status in ("received", "completed"):
                if str(transfer["status"]) not in ("in_transit", "received", "completed"):
                    raise HTTPException(status_code=409, detail="The transfer must be dispatched before receipt")
                if transfer["offer_id"] and not transfer["dispatched_at"]:
                    raise HTTPException(status_code=409, detail="The source store must dispatch this transfer first")
                transfer_detail = connection.execute(text("""
                    SELECT dispatched_at, received_at, batch_id
                    FROM public.redistribution_transfers
                    WHERE transfer_id = :transfer_id
                    FOR UPDATE
                """), {"transfer_id": transfer_id}).mappings().first()
                if transfer_detail and transfer_detail["received_at"]:
                    raise HTTPException(status_code=409, detail="This receipt has already been confirmed")
                if transfer["status"] not in ("received", "completed"):
                    batch_lines = connection.execute(text("""
                        SELECT tb.source_batch_id, tb.quantity, b.batch_code,
                               b.manufacturing_date, b.expiry_date
                        FROM public.redistribution_transfer_batches tb
                        JOIN public.inventory_batches b ON b.batch_id = tb.source_batch_id
                        WHERE tb.transfer_id = :transfer_id
                        ORDER BY b.expiry_date ASC, b.batch_id ASC
                        FOR SHARE OF b
                    """), {"transfer_id": transfer_id}).mappings().all()
                    if not batch_lines:
                        legacy_batches = connection.execute(text("""
                            SELECT batch_id, batch_code, quantity_remaining,
                                   manufacturing_date, expiry_date
                            FROM public.inventory_batches
                            WHERE store_id = :store_id
                              AND product_id = :product_id
                              AND expiry_date >= CURRENT_DATE
                              AND quantity_remaining > 0
                            ORDER BY expiry_date ASC, batch_id ASC
                            FOR UPDATE
                        """), {
                            "store_id": str(transfer["from_store"]),
                            "product_id": str(transfer["product_id"]),
                        }).mappings().all()
                        remaining = int(transfer["transfer_quantity"])
                        for batch in legacy_batches:
                            if remaining <= 0:
                                break
                            quantity = min(remaining, int(batch["quantity_remaining"] or 0))
                            connection.execute(text("""
                                UPDATE public.inventory_batches
                                SET quantity_remaining = quantity_remaining - :quantity
                                WHERE batch_id = :batch_id
                            """), {"quantity": quantity, "batch_id": batch["batch_id"]})
                            connection.execute(text("""
                                INSERT INTO public.redistribution_transfer_batches
                                    (transfer_id, source_batch_id, quantity)
                                VALUES (:transfer_id, :source_batch_id, :quantity)
                                ON CONFLICT (transfer_id, source_batch_id) DO NOTHING
                            """), {
                                "transfer_id": transfer_id,
                                "source_batch_id": batch["batch_id"],
                                "quantity": quantity,
                            })
                            remaining -= quantity
                        if remaining > 0:
                            raise HTTPException(status_code=409, detail="Source stock no longer has enough quantity")
                        batch_lines = connection.execute(text("""
                            SELECT tb.source_batch_id, tb.quantity, b.batch_code,
                                   b.manufacturing_date, b.expiry_date
                            FROM public.redistribution_transfer_batches tb
                            JOIN public.inventory_batches b ON b.batch_id = tb.source_batch_id
                            WHERE tb.transfer_id = :transfer_id
                            ORDER BY b.expiry_date ASC, b.batch_id ASC
                            FOR SHARE OF b
                        """), {"transfer_id": transfer_id}).mappings().all()
                    for batch in batch_lines:
                        next_batch = connection.execute(
                            text("SELECT nextval('public.batch_id_seq')")
                        ).scalar_one()
                        destination_batch_id = f"B{int(next_batch):05d}"
                        connection.execute(text("""
                            INSERT INTO public.inventory_batches
                                (batch_id, store_id, product_id, batch_code, quantity_received,
                                 quantity_remaining, manufacturing_date, expiry_date)
                            VALUES
                                (:batch_id, :store_id, :product_id, :batch_code, :quantity,
                                 :quantity, :manufacturing_date, :expiry_date)
                        """), {
                            "batch_id": destination_batch_id,
                            "store_id": str(transfer["to_store"]),
                            "product_id": str(transfer["product_id"]),
                            "batch_code": f"TR-{transfer_id}-{batch['batch_code']}",
                            "quantity": int(batch["quantity"]),
                            "manufacturing_date": batch["manufacturing_date"],
                            "expiry_date": batch["expiry_date"],
                        })
                        connection.execute(text("""
                            UPDATE public.redistribution_transfer_batches
                            SET destination_batch_id = :destination_batch_id
                            WHERE transfer_id = :transfer_id
                              AND source_batch_id = :source_batch_id
                        """), {
                            "destination_batch_id": destination_batch_id,
                            "transfer_id": transfer_id,
                            "source_batch_id": batch["source_batch_id"],
                        })
                connection.execute(text("""
                    UPDATE public.redistribution_transfers
                    SET received_at = NOW()
                    WHERE transfer_id = :transfer_id
                """), {"transfer_id": transfer_id})

            if decision.status == "cancelled" and not transfer["dispatched_at"] and transfer["offer_id"]:
                reserved = connection.execute(text("""
                    SELECT COALESCE(r.agreed_quantity, r.quantity_requested, 0) AS quantity
                    FROM public.community_requests r
                    WHERE r.request_id = :request_id
                """), {"request_id": transfer["request_id"]}).scalar_one()
                connection.execute(text("""
                    UPDATE public.community_offers
                    SET reserved_quantity = GREATEST(COALESCE(reserved_quantity, 0) - :quantity, 0),
                        listing_status = CASE
                            WHEN GREATEST(COALESCE(reserved_quantity, 0) - :quantity, 0) >= quantity_available THEN 'fully_reserved'
                            WHEN GREATEST(COALESCE(reserved_quantity, 0) - :quantity, 0) > 0 THEN 'partially_reserved'
                            ELSE 'available'
                        END
                    WHERE offer_id = :offer_id
                """), {"quantity": int(reserved or 0), "offer_id": transfer["offer_id"]})
                if transfer["request_id"]:
                    connection.execute(text("""
                        UPDATE public.community_requests
                        SET status = 'cancelled',
                            agreement_status = 'cancelled',
                            source_confirmed = FALSE,
                            destination_confirmed = FALSE,
                            source_confirmed_at = NULL,
                            destination_confirmed_at = NULL
                        WHERE request_id = :request_id
                    """), {"request_id": transfer["request_id"]})

            connection.execute(text("""
                UPDATE public.redistribution_transfers
                SET status = :status
                WHERE transfer_id = :transfer_id
            """), {"status": decision.status, "transfer_id": transfer_id})
            if transfer["request_id"] and decision.status in ("received", "completed"):
                connection.execute(text("""
                    UPDATE public.community_requests
                    SET status = 'completed'
                    WHERE request_id = :request_id
                """), {"request_id": transfer["request_id"]})
                if transfer["offer_id"]:
                    connection.execute(text("""
                        UPDATE public.community_offers o
                        SET listing_status = CASE
                            WHEN o.expiry_date < CURRENT_DATE THEN 'expired'
                            WHEN o.quantity_available <= 0
                                 AND NOT EXISTS (
                                     SELECT 1 FROM public.redistribution_transfers t
                                     WHERE t.offer_id = o.offer_id
                                       AND t.status IN ('accepted', 'preparing', 'in_transit')
                                 )
                            THEN 'completed'
                            WHEN o.quantity_available > 0
                                 AND COALESCE(o.reserved_quantity, 0) >= o.quantity_available
                            THEN 'fully_reserved'
                            WHEN COALESCE(o.reserved_quantity, 0) > 0
                            THEN 'partially_reserved'
                            ELSE 'available'
                        END
                        WHERE o.offer_id = :offer_id
                    """), {"offer_id": transfer["offer_id"]})
            if transfer["request_id"]:
                notification_targets = {
                    "accepted": (transfer["from_store"], "Request accepted", "The destination store accepted the transfer."),
                    "rejected": (transfer["from_store"], "Request declined", "The destination store declined the transfer."),
                    "preparing": (transfer["to_store"], "Transfer ready for dispatch", "The source store is preparing the confirmed transfer."),
                    "in_transit": (transfer["to_store"], "Stock dispatched", "The source store dispatched the stock. Confirm receipt when it arrives."),
                    "received": (transfer["from_store"], "Stock received", "The destination store confirmed receipt of the stock."),
                    "completed": (transfer["from_store"], "Transfer completed", "The destination store confirmed receipt of the stock."),
                    "cancelled": (transfer["to_store"], "Transfer cancelled", "The source store cancelled the transfer and released its reservation."),
                }
                recipient_store_id, title, body = notification_targets[decision.status]
                connection.execute(text("""
                    INSERT INTO public.community_notifications
                        (recipient_store_id, interest_id, title, body, is_read, created_at)
                    VALUES (:recipient_store_id, :request_id, :title, :body, FALSE, NOW())
                """), {
                    "recipient_store_id": str(recipient_store_id),
                    "request_id": transfer["request_id"],
                    "title": title,
                    "body": body,
                })

        return {"transfer_id": transfer_id, "status": decision.status}
    except HTTPException:
        raise
    except Exception as error:
        print("Update transfer status error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to update transfer status")
