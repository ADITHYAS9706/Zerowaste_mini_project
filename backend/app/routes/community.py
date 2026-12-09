from typing import Literal
from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.database import engine
from app.auth import get_authenticated_profile

router = APIRouter(prefix="/community", tags=["Store Community"])


class OfferCreate(BaseModel):
    product_id: str = Field(min_length=1)
    batch_id: str = Field(min_length=1)
    quantity_available: int = Field(gt=0)
    unit_price: float = Field(ge=0)
    pickup_deadline: date | None = None
    notes: str | None = None
    transfer_type: Literal["free", "for_sale"] = "for_sale"
    description: str | None = Field(default=None, max_length=1000)
    unit: str | None = Field(default=None, max_length=30)


class RequestCreate(BaseModel):
    quantity_requested: int = Field(gt=0)
    message: str | None = None


class RequestDecision(BaseModel):
    status: Literal["accepted", "rejected"]


class OfferUpdate(BaseModel):
    quantity_available: int | None = Field(default=None, gt=0)
    unit_price: float | None = Field(default=None, ge=0)
    pickup_deadline: date | None = None
    notes: str | None = None
    transfer_type: Literal["free", "for_sale"] | None = None
    description: str | None = Field(default=None, max_length=1000)
    listing_status: Literal["available", "unavailable", "closed", "cancelled"] | None = None


@router.get("/offers")
def get_offers(
    profile=Depends(get_authenticated_profile),
    search: str | None = None,
    category: str | None = None,
    transfer_type: str | None = None,
    listing_status: str | None = None,
    sort: str = "latest",
    page: int = 1,
    limit: int = 30,
):
    page = max(1, page)
    limit = min(100, max(1, limit))
    offset = (page - 1) * limit
    try:
        with engine.connect() as connection:
            rows = connection.execute(text("""
                SELECT o.offer_id, o.store_id, st.store_name,
                       COALESCE(to_jsonb(st)->>'city', '') AS city,
                       st.address,
                       o.product_id, p.product_name, p.category,
                       COALESCE(o.unit, p.unit) AS unit,
                       o.batch_id, o.quantity_available, o.unit_price,
                       o.expiry_date, o.pickup_deadline,
                       COALESCE(o.description, o.notes) AS description,
                       o.transfer_type, o.listing_status, o.status, o.created_at,
                       COALESCE((SELECT COUNT(*) FROM public.community_requests r WHERE r.offer_id = o.offer_id), 0) AS request_count
                FROM public.community_offers o
                LEFT JOIN public.stores st ON st.store_id = o.store_id
                LEFT JOIN public.products p ON p.product_id = o.product_id
                WHERE o.store_id <> :store_id
                  AND COALESCE(o.listing_status, 'available') <> 'cancelled'
                  AND (:search IS NULL OR
                       lower(COALESCE(p.product_name, '') || ' ' ||
                             COALESCE(p.category, '') || ' ' ||
                             COALESCE(st.store_name, '') || ' ' ||
                             COALESCE(to_jsonb(st)->>'city', ''))
                       LIKE '%' || lower(:search) || '%')
                  AND (:category IS NULL OR lower(COALESCE(p.category, '')) = lower(:category))
                  AND (:transfer_type IS NULL OR lower(o.transfer_type) = lower(:transfer_type))
                  AND (:listing_status IS NULL OR o.listing_status = :listing_status)
                ORDER BY
                    CASE WHEN :sort = 'lowest_price' THEN o.unit_price END ASC,
                    CASE WHEN :sort = 'highest_quantity' THEN o.quantity_available END DESC,
                    CASE WHEN :sort = 'earliest_expiry' THEN o.expiry_date END ASC,
                    o.created_at DESC
                LIMIT :limit OFFSET :offset
            """), {
                "store_id": str(profile["store_id"]),
                "search": search.strip() if search and search.strip() else None,
                "category": category if category and category.lower() != "all" else None,
                "transfer_type": transfer_type if transfer_type and transfer_type.lower() != "all" else None,
                "listing_status": listing_status if listing_status and listing_status.lower() != "all" else None,
                "sort": sort,
                "limit": limit,
                "offset": offset,
            }).mappings().all()
        return [dict(row) for row in rows]
    except Exception as error:
        print("Community offers error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to retrieve offers. Apply manager_modules.sql first.")


@router.get("/requests")
def get_requests(profile=Depends(get_authenticated_profile)):
    try:
        with engine.connect() as connection:
            rows = connection.execute(text("""
                SELECT r.request_id, r.offer_id, r.requesting_store_id,
                       requester.store_name AS requesting_store_name,
                       requester.address AS requesting_store_address,
                       requester.phone AS requesting_store_phone,
                       r.quantity_requested, r.message, r.status, r.created_at,
                       o.store_id AS offering_store_id,
                       offering.store_name AS offering_store_name,
                       offering.address AS offering_store_address,
                       offering.phone AS offering_store_phone,
                       p.product_name, p.unit
                FROM public.community_requests r
                JOIN public.community_offers o ON o.offer_id = r.offer_id
                LEFT JOIN public.stores requester ON requester.store_id = r.requesting_store_id
                LEFT JOIN public.stores offering ON offering.store_id = o.store_id
                LEFT JOIN public.products p ON p.product_id = o.product_id
                WHERE r.requesting_store_id = :store_id
                   OR o.store_id = :store_id
                ORDER BY r.created_at DESC
            """), {"store_id": str(profile["store_id"])}).mappings().all()
        return [dict(row) for row in rows]
    except Exception as error:
        print("Community requests error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to retrieve requests. Apply manager_modules.sql first.")


@router.patch("/offers/{offer_id}")
def update_offer(
    offer_id: int,
    update: OfferUpdate,
    profile=Depends(get_authenticated_profile),
):
    values = update.model_dump(exclude_unset=True)
    if not values:
        raise HTTPException(status_code=400, detail="Provide at least one field to update")
    try:
        with engine.begin() as connection:
            owner = connection.execute(text("""
                SELECT store_id FROM public.community_offers
                WHERE offer_id = :offer_id
                FOR UPDATE
            """), {"offer_id": offer_id}).mappings().first()
            if not owner:
                raise HTTPException(status_code=404, detail="Listing was not found")
            if str(owner["store_id"]) != str(profile["store_id"]):
                raise HTTPException(status_code=403, detail="Only the publishing store can update this listing")
            assignments = ", ".join(f"{key} = :{key}" for key in values)
            connection.execute(
                text(f"UPDATE public.community_offers SET {assignments} WHERE offer_id = :offer_id"),
                {**values, "offer_id": offer_id},
            )
        return {"message": "Listing updated", "offer_id": offer_id}
    except HTTPException:
        raise
    except Exception as error:
        print("Update community offer error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to update listing")


@router.get("/notifications")
def get_notifications(profile=Depends(get_authenticated_profile)):
    try:
        with engine.connect() as connection:
            rows = connection.execute(text("""
                SELECT n.notification_id, n.recipient_store_id, n.interest_id,
                       n.title, n.body, n.is_read, n.created_at,
                       r.offer_id, r.requesting_store_id,
                       requester.store_name AS interested_store_name,
                       r.quantity_requested,
                       o.product_id, p.product_name
                FROM public.community_notifications n
                LEFT JOIN public.community_requests r ON r.request_id = n.interest_id
                LEFT JOIN public.community_offers o ON o.offer_id = r.offer_id
                LEFT JOIN public.stores requester ON requester.store_id = r.requesting_store_id
                LEFT JOIN public.products p ON p.product_id = o.product_id
                WHERE n.recipient_store_id = :store_id
                ORDER BY n.created_at DESC
                LIMIT 100
            """), {"store_id": str(profile["store_id"])}).mappings().all()
        return [dict(row) for row in rows]
    except Exception as error:
        print("Community notifications error:", repr(error))
        raise HTTPException(
            status_code=500,
            detail="Unable to retrieve notifications. Apply backend/sql/manager_modules.sql to create the community notification table.",
        )


@router.patch("/notifications/{notification_id}/read")
def mark_notification_read(
    notification_id: int,
    profile=Depends(get_authenticated_profile),
):
    try:
        with engine.begin() as connection:
            row = connection.execute(text("""
                UPDATE public.community_notifications
                SET is_read = TRUE
                WHERE notification_id = :notification_id
                  AND recipient_store_id = :store_id
                RETURNING notification_id
            """), {"notification_id": notification_id, "store_id": str(profile["store_id"])}).mappings().first()
        if not row:
            raise HTTPException(status_code=404, detail="Notification was not found")
        return {"message": "Notification marked as read", "notification_id": notification_id}
    except HTTPException:
        raise
    except Exception as error:
        print("Mark notification read error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to update notification")


@router.post("/offers", status_code=201)
def create_offer(
    offer: OfferCreate,
    profile=Depends(get_authenticated_profile),
):
    store_id = str(profile["store_id"])
    try:
        with engine.begin() as connection:
            batch = connection.execute(text("""
                SELECT product_id, store_id, quantity_remaining, expiry_date
                FROM public.inventory_batches
                WHERE batch_id = :batch_id
                  AND expiry_date >= CURRENT_DATE
                FOR UPDATE
            """), {"batch_id": offer.batch_id}).mappings().first()
            if not batch:
                raise HTTPException(status_code=404, detail="Batch was not found")
            if str(batch["store_id"]) != store_id or str(batch["product_id"]) != offer.product_id:
                raise HTTPException(status_code=400, detail="The selected batch does not belong to this store and product")
            already_offered = connection.execute(text("""
                SELECT COALESCE(SUM(quantity_available), 0)
                FROM public.community_offers
                WHERE batch_id = :batch_id AND status = 'open'
            """), {"batch_id": offer.batch_id}).scalar_one()
            unoffered_quantity = int(batch["quantity_remaining"] or 0) - int(already_offered or 0)
            if unoffered_quantity < offer.quantity_available:
                raise HTTPException(status_code=409, detail=f"Only {max(0, unoffered_quantity)} units are not already offered from this batch")
            result = connection.execute(text("""
                INSERT INTO public.community_offers
                    (store_id, product_id, batch_id, quantity_available, unit_price,
                     expiry_date, pickup_deadline, notes, status, transfer_type,
                     description, listing_status, unit, created_at)
                VALUES
                    (:store_id, :product_id, :batch_id, :quantity_available, :unit_price,
                     :expiry_date, :pickup_deadline, :notes, 'open', :transfer_type,
                     :description, 'available', :unit, NOW())
                RETURNING offer_id
            """), {
                **offer.model_dump(),
                "store_id": store_id,
                "expiry_date": batch["expiry_date"],
            }).mappings().first()
        return {"message": "Community offer published", "offer_id": result["offer_id"]}
    except HTTPException:
        raise
    except Exception as error:
        print("Create community offer error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to publish offer. Apply manager_modules.sql first.")


@router.post("/offers/{offer_id}/requests", status_code=201)
def create_request(
    offer_id: int,
    request: RequestCreate,
    profile=Depends(get_authenticated_profile),
):
    requesting_store_id = str(profile["store_id"])
    try:
        with engine.begin() as connection:
            offer = connection.execute(text("""
                SELECT o.store_id, o.quantity_available, o.status,
                       o.product_id, p.product_name, st.store_name
                FROM public.community_offers o
                LEFT JOIN public.products p ON p.product_id = o.product_id
                LEFT JOIN public.stores st ON st.store_id = o.store_id
                WHERE o.offer_id = :offer_id
                FOR UPDATE OF o
            """), {"offer_id": offer_id}).mappings().first()
            if not offer:
                raise HTTPException(status_code=404, detail="Offer was not found")
            if offer["status"] != "open" or int(offer["quantity_available"]) <= 0:
                raise HTTPException(status_code=409, detail="This offer is no longer available")
            if str(offer["store_id"]) == requesting_store_id:
                raise HTTPException(status_code=400, detail="A store cannot request its own offer")
            if request.quantity_requested > int(offer["quantity_available"]):
                raise HTTPException(status_code=409, detail="Requested quantity exceeds the available offer quantity")
            duplicate = connection.execute(text("""
                SELECT request_id FROM public.community_requests
                WHERE offer_id = :offer_id
                  AND requesting_store_id = :requesting_store_id
                  AND status IN ('pending', 'accepted')
                LIMIT 1
            """), {
                "offer_id": offer_id,
                "requesting_store_id": requesting_store_id,
            }).mappings().first()
            if duplicate:
                raise HTTPException(status_code=409, detail="You already have an active interest request for this listing")
            result = connection.execute(text("""
                INSERT INTO public.community_requests
                    (offer_id, requesting_store_id, quantity_requested, message, status, created_at)
                VALUES (:offer_id, :requesting_store_id, :quantity_requested, :message, 'pending', NOW())
                RETURNING request_id
            """), {
                "offer_id": offer_id,
                "requesting_store_id": requesting_store_id,
                "quantity_requested": request.quantity_requested,
                "message": request.message,
            }).mappings().first()
            connection.execute(text("""
                INSERT INTO public.community_notifications
                    (recipient_store_id, interest_id, title, body, is_read, created_at)
                VALUES
                    (:recipient_store_id, :interest_id, :title, :body, FALSE, NOW())
            """), {
                "recipient_store_id": str(offer["store_id"]),
                "interest_id": int(result["request_id"]),
                "title": "New product interest",
                "body": f"{profile['full_name']} from store {requesting_store_id} is interested in "
                        f"{offer['product_name']} (requested quantity: {request.quantity_requested}).",
            })
        return {"message": "Purchase request submitted", "request_id": result["request_id"]}
    except HTTPException:
        raise
    except Exception as error:
        print("Create community request error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to submit request. Apply manager_modules.sql first.")


@router.patch("/requests/{request_id}")
def decide_request(
    request_id: int,
    decision: RequestDecision,
    profile=Depends(get_authenticated_profile),
):
    try:
        with engine.begin() as connection:
            request = connection.execute(text("""
                SELECT r.offer_id, r.requesting_store_id, r.quantity_requested, r.status,
                       o.quantity_available, o.status AS offer_status,
                       o.batch_id, o.product_id, o.store_id AS offering_store_id
                FROM public.community_requests r
                JOIN public.community_offers o ON o.offer_id = r.offer_id
                WHERE r.request_id = :request_id
                FOR UPDATE OF r, o
            """), {"request_id": request_id}).mappings().first()
            if not request:
                raise HTTPException(status_code=404, detail="Request was not found")
            if str(request["offering_store_id"]) != str(profile["store_id"]):
                raise HTTPException(status_code=403, detail="Only the offering store may review this request")
            if request["status"] != "pending":
                raise HTTPException(status_code=409, detail="This request has already been reviewed")
            if decision.status == "accepted":
                requested_quantity = int(request["quantity_requested"])
                if request["offer_status"] != "open" or int(request["quantity_available"]) < requested_quantity:
                    raise HTTPException(status_code=409, detail="Not enough offer quantity remains to accept this request")
            connection.execute(text("""
                UPDATE public.community_requests SET status = :status WHERE request_id = :request_id
            """), {"status": decision.status, "request_id": request_id})
        return {"message": f"Request {decision.status}", "request_id": request_id, "status": decision.status}
    except HTTPException:
        raise
    except Exception as error:
        print("Community decision error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to update request")
