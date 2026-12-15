import json
import logging
import math
import os
from typing import Literal
from datetime import date, time

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import OperationalError, SQLAlchemyError

from app.database import engine
from app.auth import get_authenticated_profile
from app.geospatial import route_coordinates

router = APIRouter(prefix="/community", tags=["Store Community"])
logger = logging.getLogger(__name__)
COMMUNITY_MIGRATION_DETAIL = (
    "Apply backend/sql/manager_modules.sql, backend/sql/store_community_phase.sql, "
    "backend/sql/redistribution_agreement_terms.sql, backend/sql/store_sharing_center_lifecycle.sql, "
    "and backend/sql/redistribution_recipient_selection.sql in the Supabase project configured for this backend."
)

DEFAULT_MATCH_WEIGHTS = {
    "distance": 0.30,
    "quantity": 0.30,
    "price": 0.15,
    "urgency": 0.15,
    "fulfillment": 0.10,
}


def _match_weights():
    raw_weights = os.getenv("COMMUNITY_MATCH_WEIGHTS")
    if not raw_weights:
        return DEFAULT_MATCH_WEIGHTS.copy()
    weights = json.loads(raw_weights)
    if (not isinstance(weights, dict)
            or set(weights) != set(DEFAULT_MATCH_WEIGHTS)
            or any(not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0
                   for value in weights.values())
            or sum(weights.values()) <= 0):
        raise RuntimeError("COMMUNITY_MATCH_WEIGHTS must define non-negative distance, quantity, price, urgency, and fulfillment weights")
    total = sum(weights.values())
    return {key: value / total for key, value in weights.items()}


def _distance_km(latitude_a, longitude_a, latitude_b, longitude_b):
    radians = math.radians
    delta_lat = radians(latitude_b - latitude_a)
    delta_lon = radians(longitude_b - longitude_a)
    value = (
        math.sin(delta_lat / 2) ** 2
        + math.cos(radians(latitude_a)) * math.cos(radians(latitude_b))
        * math.sin(delta_lon / 2) ** 2
    )
    return 6371 * 2 * math.atan2(math.sqrt(value), math.sqrt(max(0, 1 - value)))


def _database_failure(operation, error):
    original = getattr(error, "orig", None)
    sqlstate = (
        getattr(original, "sqlstate", None)
        or getattr(getattr(original, "diag", None), "sqlstate", None)
    )
    logger.exception(
        "Community %s failed (exception=%s, sqlstate=%s)",
        operation,
        type(error).__name__,
        sqlstate or "unavailable",
    )
    if sqlstate in {"42P01", "42703", "42704"}:
        return HTTPException(
            status_code=503,
            detail="Store Community database setup is incomplete. Please contact the administrator.",
        )
    if sqlstate == "42501":
        return HTTPException(
            status_code=503,
            detail="Store Community database permissions are incomplete. Please contact the administrator.",
        )
    if sqlstate == "57014":
        return HTTPException(
            status_code=504,
            detail="Loading Store Community data timed out. Please try again.",
        )
    if isinstance(error, OperationalError) or (sqlstate and sqlstate.startswith("08")):
        return HTTPException(
            status_code=503,
            detail="Unable to connect to the Store Community database. Please try again.",
        )
    return HTTPException(
        status_code=500,
        detail=f"Unable to retrieve {operation}. Please try again.",
    )


class OfferCreate(BaseModel):
    product_id: str = Field(min_length=1)
    batch_id: str = Field(min_length=1)
    quantity_available: int = Field(gt=0)
    unit_price: float = Field(ge=0)
    pickup_deadline: date | None = None
    notes: str | None = None
    transfer_type: Literal["free", "for_sale"] = "for_sale"
    fulfillment_option: Literal["pickup", "delivery", "either"] = "pickup"
    description: str | None = Field(default=None, max_length=1000)
    unit: str | None = Field(default=None, max_length=30)
    near_expiry: bool = True
    sharing_radius_km: float = Field(default=25, ge=1, le=500)


class RequestCreate(BaseModel):
    quantity_requested: int = Field(gt=0)
    max_unit_price: float | None = Field(default=None, ge=0)
    message: str | None = Field(default=None, max_length=1000)
    preferred_fulfillment: Literal["pickup", "delivery", "either"] | None = None


class RecipientSelectionResponse(BaseModel):
    accepted: bool


class SelectRecipientRequest(BaseModel):
    request_id: int = Field(gt=0)


class MessageCreate(BaseModel):
    message_text: str = Field(min_length=1, max_length=2000)


class RequestDecision(BaseModel):
    status: Literal["accepted", "rejected"]


class AgreementConfirm(BaseModel):
    agreed_quantity: int = Field(gt=0)
    agreed_unit_price: float = Field(ge=0)
    agreed_fulfillment: Literal["pickup", "delivery", "either"] | None = None
    agreed_dispatch_date: date
    agreed_dispatch_time: time
    agreement_instructions: str | None = Field(default=None, max_length=1000)


class OfferUpdate(BaseModel):
    quantity_available: int | None = Field(default=None, gt=0)
    unit_price: float | None = Field(default=None, ge=0)
    pickup_deadline: date | None = None
    notes: str | None = None
    transfer_type: Literal["free", "for_sale"] | None = None
    fulfillment_option: Literal["pickup", "delivery", "either"] | None = None
    description: str | None = Field(default=None, max_length=1000)
    listing_status: Literal["available", "unavailable", "closed", "cancelled"] | None = None
    sharing_radius_km: float | None = Field(default=None, ge=1, le=500)


@router.get("/offers")
def get_offers(
    profile=Depends(get_authenticated_profile),
    offer_id: int | None = None,
    search: str | None = None,
    category: str | None = None,
    unit: str | None = None,
    transfer_type: str | None = None,
    listing_status: str | None = None,
    near_expiry: bool | None = None,
    expiring_soon: bool | None = None,
    city: str | None = None,
    max_distance_km: float | None = Query(default=None, ge=0, le=500),
    min_price: float | None = Query(default=None, ge=0),
    max_price: float | None = Query(default=None, ge=0),
    min_quantity: int | None = Query(default=None, ge=0),
    max_quantity: int | None = Query(default=None, ge=0),
    published_from: date | None = None,
    published_to: date | None = None,
    expiry_from: date | None = None,
    expiry_to: date | None = None,
    owner_only: bool = False,
    include_inactive: bool = False,
    sort: str = "newest",
    page: int = 1,
    limit: int = Query(default=50, ge=1, le=100),
    include_all: bool = True,
):
    page = max(1, page)
    limit = min(100, max(1, limit))
    offset = (page - 1) * limit
    if min_price is not None and max_price is not None and min_price > max_price:
        raise HTTPException(status_code=422, detail="Minimum price cannot exceed maximum price")
    if min_quantity is not None and max_quantity is not None and min_quantity > max_quantity:
        raise HTTPException(status_code=422, detail="Minimum quantity cannot exceed maximum quantity")
    if published_from and published_to and published_from > published_to:
        raise HTTPException(status_code=422, detail="Published-from date cannot be after published-to date")
    if expiry_from and expiry_to and expiry_from > expiry_to:
        raise HTTPException(status_code=422, detail="Expiry-from date cannot be after expiry-to date")
    if include_inactive and not owner_only:
        raise HTTPException(status_code=403, detail="Inactive offers are only available to the publishing store")
    visibility_condition = "TRUE" if include_inactive else """
        o.status = 'open'
        AND o.listing_status NOT IN ('cancelled', 'expired', 'closed', 'unavailable', 'completed')
        AND o.expiry_date >= CURRENT_DATE
        AND GREATEST(o.quantity_available - COALESCE(o.reserved_quantity, 0), 0) > 0
    """
    order_by = {
        "newest": "created_at DESC, offer_id DESC",
        "earliest_expiry": "expiry_date ASC, created_at DESC, offer_id DESC",
        "lowest_price": "unit_price ASC, created_at DESC, offer_id DESC",
        "highest_quantity": "quantity_unreserved DESC, created_at DESC, offer_id DESC",
        "nearest": "distance_km ASC NULLS LAST, created_at DESC, offer_id DESC",
    }.get(sort, "created_at DESC, offer_id DESC")
    try:
        with engine.begin() as connection:
            connection.execute(text("SET LOCAL statement_timeout = '8s'"))
            connection.execute(text("SET LOCAL ROLE zerowastenet_community_reader"))
            user_id = str(profile["user_id"])
            connection.execute(
                text("SELECT set_config('request.jwt.claim.sub', :user_id, true)"),
                {"user_id": user_id},
            )
            connection.execute(
                text("SELECT set_config('request.jwt.claims', :claims, true)"),
                {"claims": json.dumps({"sub": user_id, "role": "authenticated"})},
            )
            rows = connection.execute(text(f"""
                WITH offer_rows AS (
                SELECT o.offer_id, o.store_id, st.store_name,
                       COALESCE(to_jsonb(st)->>'city', '') AS city,
                       st.address AS location_search,
                       o.product_id, p.product_name, p.category,
                       COALESCE(o.unit, p.unit) AS unit,
                       o.batch_id, b.batch_code, o.quantity_available,
                       COALESCE(o.quantity_published, o.quantity_available) AS quantity_published,
                       GREATEST(o.quantity_available - COALESCE(o.reserved_quantity, 0), 0) AS quantity_unreserved,
                       o.unit_price,
                       o.expiry_date, o.pickup_deadline,
                       (o.expiry_date - CURRENT_DATE) AS days_to_expiry,
                       COALESCE(o.description, o.notes) AS description,
                       o.transfer_type, o.listing_status, o.status, o.created_at,
                       o.fulfillment_option,
                       COALESCE(o.reserved_quantity, 0) AS reserved_quantity,
                       COALESCE(o.near_expiry, FALSE) AS near_expiry,
                       o.sharing_radius_km,
                       CASE
                           WHEN o.expiry_date < CURRENT_DATE
                                AND o.listing_status NOT IN ('closed', 'cancelled')
                           THEN 'expired'
                           WHEN o.listing_status IN ('closed', 'cancelled', 'expired', 'completed', 'unavailable')
                           THEN o.listing_status
                           WHEN COALESCE(o.reserved_quantity, 0) > 0
                           THEN 'accepted_processing'
                           WHEN o.quantity_available < COALESCE(o.quantity_published, o.quantity_available)
                           THEN 'partially_fulfilled'
                           WHEN GREATEST(o.quantity_available - COALESCE(o.reserved_quantity, 0), 0) = 0
                           THEN 'fully_reserved'
                           ELSE 'available'
                       END AS lifecycle_status,
                       CASE
                           WHEN st.latitude IS NULL OR st.longitude IS NULL
                                OR viewer.latitude IS NULL OR viewer.longitude IS NULL
                           THEN NULL
                           ELSE 6371 * 2 * ASIN(SQRT(LEAST(1.0,
                               POWER(SIN(RADIANS(st.latitude - viewer.latitude) / 2), 2)
                               + COS(RADIANS(viewer.latitude)) * COS(RADIANS(st.latitude))
                               * POWER(SIN(RADIANS(st.longitude - viewer.longitude) / 2), 2)
                           )))
                       END AS distance_km
                FROM public.community_offers o
                LEFT JOIN public.stores st ON st.store_id = o.store_id
                LEFT JOIN public.stores viewer ON viewer.store_id = :store_id
                LEFT JOIN public.products p ON p.product_id = o.product_id
                LEFT JOIN public.inventory_batches b ON b.batch_id = o.batch_id
                WHERE {visibility_condition}
                )
                SELECT offer_id, store_id, store_name, city, product_id, product_name,
                       category, unit, batch_id, batch_code, quantity_available,
                       quantity_published, quantity_unreserved, unit_price, expiry_date,
                       pickup_deadline, days_to_expiry, description, transfer_type,
                       listing_status, status, created_at, fulfillment_option,
                       reserved_quantity, near_expiry, sharing_radius_km,
                       lifecycle_status, distance_km, COUNT(*) OVER() AS total_count
                FROM offer_rows
                WHERE (CAST(:offer_id AS BIGINT) IS NULL OR offer_id = :offer_id)
                  AND (CAST(:owner_only AS BOOLEAN) = FALSE OR store_id = :store_id)
                  AND (
                      CAST(:include_all AS BOOLEAN)
                      OR store_id = :store_id
                      OR (distance_km IS NOT NULL AND distance_km <= sharing_radius_km)
                  )
                  AND (CAST(:search AS TEXT) IS NULL OR
                       lower(COALESCE(product_name, '') || ' ' ||
                             COALESCE(category, '') || ' ' ||
                             COALESCE(store_name, '') || ' ' ||
                             COALESCE(city, '') || ' ' ||
                             COALESCE(location_search, '') || ' ' ||
                             COALESCE(batch_code, ''))
                       LIKE '%' || lower(CAST(:search AS TEXT)) || '%')
                  AND (CAST(:category AS TEXT) IS NULL
                       OR lower(COALESCE(category, '')) = lower(CAST(:category AS TEXT)))
                  AND (CAST(:unit AS TEXT) IS NULL
                       OR lower(COALESCE(unit, '')) = lower(CAST(:unit AS TEXT)))
                  AND (CAST(:transfer_type AS TEXT) IS NULL
                       OR lower(transfer_type) = lower(CAST(:transfer_type AS TEXT)))
                  AND (CAST(:listing_status AS TEXT) IS NULL
                       OR (CAST(:listing_status AS TEXT) = 'available'
                           AND lifecycle_status IN ('available', 'requests_received', 'accepted_processing',
                                                    'partially_fulfilled', 'partially_reserved', 'fully_reserved'))
                       OR (CAST(:listing_status AS TEXT) <> 'available'
                           AND lifecycle_status = CAST(:listing_status AS TEXT)))
                  AND (CAST(:near_expiry AS BOOLEAN) IS NULL
                       OR near_expiry = CAST(:near_expiry AS BOOLEAN))
                  AND (CAST(:expiring_soon AS BOOLEAN) IS NULL
                       OR (CAST(:expiring_soon AS BOOLEAN) = FALSE
                           OR (days_to_expiry BETWEEN 0 AND 7)))
                  AND (CAST(:city AS TEXT) IS NULL
                       OR lower(COALESCE(city, '')) = lower(CAST(:city AS TEXT))
                       OR lower(COALESCE(location_search, '')) LIKE '%' || lower(CAST(:city AS TEXT)) || '%')
                  AND (CAST(:min_price AS DOUBLE PRECISION) IS NULL OR unit_price >= :min_price)
                  AND (CAST(:max_price AS DOUBLE PRECISION) IS NULL OR unit_price <= :max_price)
                  AND (CAST(:min_quantity AS INTEGER) IS NULL OR quantity_unreserved >= :min_quantity)
                  AND (CAST(:max_quantity AS INTEGER) IS NULL OR quantity_unreserved <= :max_quantity)
                  AND (
                      CAST(:max_distance_km AS DOUBLE PRECISION) IS NULL
                      OR store_id = :store_id
                      OR (distance_km IS NOT NULL AND distance_km <= CAST(:max_distance_km AS DOUBLE PRECISION))
                  )
                  AND (CAST(:published_from AS DATE) IS NULL
                       OR created_at >= CAST(:published_from AS DATE))
                  AND (CAST(:published_to AS DATE) IS NULL
                       OR created_at < CAST(:published_to AS DATE) + INTERVAL '1 day')
                  AND (CAST(:expiry_from AS DATE) IS NULL OR expiry_date >= :expiry_from)
                  AND (CAST(:expiry_to AS DATE) IS NULL OR expiry_date <= :expiry_to)
                ORDER BY {order_by}
                LIMIT :limit OFFSET :offset
            """), {
                "store_id": str(profile["store_id"]),
                "offer_id": offer_id,
                "search": search.strip() if search and search.strip() else None,
                "category": category if category and category.lower() != "all" else None,
                "unit": unit if unit and unit.lower() != "all" else None,
                "transfer_type": transfer_type if transfer_type and transfer_type.lower() != "all" else None,
                "listing_status": listing_status if listing_status and listing_status.lower() != "all" else None,
                "near_expiry": near_expiry,
                "expiring_soon": expiring_soon,
                "city": city if city and city.lower() != "all" else None,
                "max_distance_km": max_distance_km,
                "min_price": min_price,
                "max_price": max_price,
                "min_quantity": min_quantity,
                "max_quantity": max_quantity,
                "published_from": published_from,
                "published_to": published_to,
                "expiry_from": expiry_from,
                "expiry_to": expiry_to,
                "include_all": include_all,
                "owner_only": owner_only,
                "limit": limit,
                "offset": offset,
            }).mappings().all()
        return [dict(row) for row in rows]
    except SQLAlchemyError as error:
        raise _database_failure("offers", error) from error
    except Exception as error:
        logger.exception(
            "Unexpected community offer retrieval failure (exception=%s)",
            type(error).__name__,
        )
        raise HTTPException(
            status_code=500,
            detail="Unable to retrieve offers. Please try again.",
        ) from error


@router.get("/requests")
def get_requests(profile=Depends(get_authenticated_profile)):
    try:
        with engine.connect() as connection:
            rows = connection.execute(text("""
                SELECT r.request_id, r.offer_id, r.requesting_store_id,
                       requester.store_name AS requesting_store_name,
                           CASE WHEN r.status IN ('accepted', 'completed')
                                THEN requester.address END AS requesting_store_address,
                           COALESCE(to_jsonb(requester)->>'city', '') AS requesting_store_city,
                       CASE WHEN r.status IN ('accepted', 'completed')
                            THEN requester.phone END AS requesting_store_phone,
                           CASE WHEN r.status IN ('accepted', 'completed')
                                THEN requester.latitude END AS requesting_store_latitude,
                           CASE WHEN r.status IN ('accepted', 'completed')
                                THEN requester.longitude END AS requesting_store_longitude,
                       r.quantity_requested, r.max_unit_price, r.message, r.status, r.created_at,
                           r.preferred_fulfillment,
                           r.agreed_quantity, r.agreed_unit_price,
                           r.agreed_fulfillment, r.agreed_dispatch_date,
                           r.agreed_dispatch_time,
                           r.agreement_instructions,
                           r.source_confirmed, r.destination_confirmed,
                           r.source_confirmed_at, r.destination_confirmed_at,
                           r.agreement_status,
                       o.store_id AS offering_store_id,
                       offering.store_name AS offering_store_name,
                           CASE WHEN r.status IN ('accepted', 'completed')
                                THEN offering.address END AS offering_store_address,
                           COALESCE(to_jsonb(offering)->>'city', '') AS offering_store_city,
                       CASE WHEN r.status IN ('accepted', 'completed')
                            THEN offering.phone END AS offering_store_phone,
                           CASE WHEN r.status IN ('accepted', 'completed')
                                THEN offering.latitude END AS offering_store_latitude,
                           CASE WHEN r.status IN ('accepted', 'completed')
                                THEN offering.longitude END AS offering_store_longitude,
                           o.unit_price, o.transfer_type, o.batch_id, b.batch_code, o.expiry_date,
                               o.sharing_radius_km, o.fulfillment_option,
                           o.quantity_available, COALESCE(o.reserved_quantity, 0) AS reserved_quantity,
                           COALESCE(o.unit, p.unit) AS unit,
                       p.product_name, p.category,
                           t.transfer_id, t.status AS transfer_status,
                               t.transfer_quantity, t.dispatched_at, t.received_at,
                               COALESCE(t.agreed_unit_price, r.agreed_unit_price) AS transfer_agreed_unit_price,
                               COALESCE(t.agreed_fulfillment, r.agreed_fulfillment) AS transfer_agreed_fulfillment,
                               COALESCE(t.agreed_dispatch_date, r.agreed_dispatch_date) AS transfer_agreed_dispatch_date,
                               COALESCE(t.agreed_dispatch_time, r.agreed_dispatch_time) AS transfer_agreed_dispatch_time,
                               COALESCE(t.agreement_instructions, r.agreement_instructions) AS transfer_agreement_instructions,
                               t.source_confirmed_at AS transfer_source_confirmed_at,
                               t.destination_confirmed_at AS transfer_destination_confirmed_at,
                           COALESCE((
                               SELECT COUNT(*) FROM public.community_messages m
                               WHERE m.request_id = r.request_id
                                 AND m.recipient_store_id = :store_id
                                 AND m.read_at IS NULL
                           ), 0) AS unread_message_count
                FROM public.community_requests r
                JOIN public.community_offers o ON o.offer_id = r.offer_id
                LEFT JOIN public.stores requester ON requester.store_id = r.requesting_store_id
                LEFT JOIN public.stores offering ON offering.store_id = o.store_id
                LEFT JOIN public.products p ON p.product_id = o.product_id
                LEFT JOIN public.inventory_batches b ON b.batch_id = o.batch_id
                LEFT JOIN public.redistribution_transfers t ON t.request_id = r.request_id
                WHERE r.requesting_store_id = :store_id
                   OR o.store_id = :store_id
                ORDER BY r.created_at DESC
            """), {"store_id": str(profile["store_id"])}).mappings().all()
        return [dict(row) for row in rows]
    except SQLAlchemyError as error:
        raise _database_failure("requests", error) from error
    except Exception as error:
        logger.exception(
            "Unexpected community request retrieval failure (exception=%s)",
            type(error).__name__,
        )
        raise HTTPException(
            status_code=500,
            detail="Unable to retrieve requests. Please try again.",
        ) from error


@router.get("/offers/{offer_id}/recommendations")
def get_offer_recommendations(
    offer_id: int,
    profile=Depends(get_authenticated_profile),
):
    try:
        with engine.connect() as connection:
            offer = connection.execute(text("""
                SELECT o.offer_id, o.store_id, o.quantity_available,
                       COALESCE(o.reserved_quantity, 0) AS reserved_quantity,
                       o.unit_price, o.transfer_type, o.fulfillment_option,
                       o.sharing_radius_km, o.expiry_date,
                       source.latitude AS source_latitude,
                       source.longitude AS source_longitude
                FROM public.community_offers o
                LEFT JOIN public.stores source ON source.store_id = o.store_id
                WHERE o.offer_id = :offer_id
            """), {"offer_id": offer_id}).mappings().first()
            if not offer:
                raise HTTPException(status_code=404, detail="Offer was not found")
            if str(offer["store_id"]) != str(profile["store_id"]):
                raise HTTPException(status_code=403, detail="Only the publishing store can view match recommendations")
            if offer["expiry_date"] < date.today():
                raise HTTPException(status_code=409, detail="Expired offers cannot receive matching recommendations")
            requests = connection.execute(text("""
                SELECT r.request_id, r.requesting_store_id,
                       r.quantity_requested, r.max_unit_price, r.message, r.preferred_fulfillment,
                       r.created_at, store.store_name,
                       COALESCE(to_jsonb(store)->>'city', '') AS city,
                       store.latitude, store.longitude
                FROM public.community_requests r
                LEFT JOIN public.stores store ON store.store_id = r.requesting_store_id
                WHERE r.offer_id = :offer_id AND r.status = 'pending'
                ORDER BY r.created_at DESC
                LIMIT 50
            """), {"offer_id": offer_id}).mappings().all()
            accepted_quantity = connection.execute(text("""
                SELECT COALESCE(SUM(COALESCE(agreed_quantity, quantity_requested)), 0)
                FROM public.community_requests
                WHERE offer_id = :offer_id
                  AND status = 'accepted'
                  AND agreement_status <> 'confirmed'
            """), {"offer_id": offer_id}).scalar_one()

        weights = {
            "distance": 0.35,
            "quantity": 0.25,
            "price": 0.20,
            "urgency": 0.10,
            "fulfillment": 0.10,
        }
        available_quantity = max(
            0,
            int(offer["quantity_available"])
            - int(offer["reserved_quantity"] or 0)
            - int(accepted_quantity or 0),
        )
        days_to_expiry = (offer["expiry_date"] - date.today()).days
        radius_km = float(offer["sharing_radius_km"] or 25)
        scored_requests = []
        for request in requests:
            factors = {}
            reasons = []
            route_distance = None
            route_minutes = None
            route_available = False
            if (offer["source_latitude"] is not None
                    and offer["source_longitude"] is not None
                    and request["latitude"] is not None
                    and request["longitude"] is not None):
                try:
                    route = route_coordinates(
                        float(offer["source_latitude"]),
                        float(offer["source_longitude"]),
                        float(request["latitude"]),
                        float(request["longitude"]),
                    )
                    route_distance = float(route["distance_km"])
                    route_minutes = float(route["duration_minutes"])
                    route_available = True
                    factors["distance"] = max(0.0, 100 * (1 - route_distance / max(radius_km * 1.5, 1)))
                    reasons.append(f"Road route: {route_distance:.1f} km, about {route_minutes:.0f} minutes")
                    if route_distance > radius_km:
                        reasons.append("Road route is beyond the preferred sharing radius; review before selection")
                except HTTPException:
                    reasons.append("Road route could not be verified; distance was not scored")
            else:
                reasons.append("Road route unavailable because one or both stores have no saved coordinates")

            requested_quantity = int(request["quantity_requested"])
            quantity_score = (
                100 * min(requested_quantity, available_quantity)
                / max(requested_quantity, available_quantity)
                if available_quantity > 0 else 0
            )
            factors["quantity"] = quantity_score
            eligible = requested_quantity <= available_quantity and available_quantity > 0
            if not eligible:
                reasons.append(f"Requested quantity exceeds the {available_quantity} units currently available")
            else:
                reasons.append("Requested quantity fits the available stock")

            maximum_price = request["max_unit_price"]
            if offer["transfer_type"] == "free":
                factors["price"] = 100
                reasons.append("Free offer: no product cost")
            elif maximum_price is not None:
                listed_price = float(offer["unit_price"] or 0)
                budget = float(maximum_price)
                factors["price"] = 100 if listed_price <= budget else 0
                if listed_price <= budget:
                    reasons.append(f"Listed price ₹{listed_price:.2f} is within the store's ₹{budget:.2f} unit budget")
                else:
                    eligible = False
                    reasons.append(f"Listed price ₹{listed_price:.2f} exceeds the store's ₹{budget:.2f} unit budget")
            else:
                reasons.append("No price ceiling was provided; cost was not scored")

            urgency_score = max(0.0, min(100.0, 100 * (7 - days_to_expiry) / 7)) if days_to_expiry >= 0 else 0
            factors["urgency"] = urgency_score
            reasons.append(f"Offer expires in {days_to_expiry} days")

            preferred = request["preferred_fulfillment"]
            if preferred:
                offer_option = offer["fulfillment_option"]
                fulfillment_score = 100 if preferred == "either" or offer_option == "either" or preferred == offer_option else 0
                factors["fulfillment"] = fulfillment_score
                reasons.append("Pickup/delivery preference matches" if fulfillment_score else "Pickup/delivery preference does not match")
                if not fulfillment_score:
                    eligible = False

            active_weight = sum(weights[key] for key in factors)
            match_score = sum(factors[key] * weights[key] for key in factors) / active_weight if active_weight else 0
            scored_requests.append({
                **dict(request),
                "route_distance_km": round(route_distance, 2) if route_distance is not None else None,
                "route_duration_minutes": round(route_minutes, 1) if route_minutes is not None else None,
                "route_available": route_available,
                "distance_km": round(route_distance, 2) if route_distance is not None else None,
                "match_score": round(match_score, 1),
                "factor_scores": {key: round(value, 1) for key, value in factors.items()},
                "eligible": eligible,
                "reasons": reasons,
            })

        scored_requests.sort(key=lambda row: (
            not row["eligible"],
            -row["match_score"],
            row["route_distance_km"] if row["route_distance_km"] is not None else float("inf"),
            row["created_at"],
        ))
        for rank, row in enumerate(scored_requests, start=1):
            row["rank"] = rank
        eligible_recommendations = [row for row in scored_requests if row["eligible"]]
        return {
            "offer_id": offer_id,
            "remaining_quantity": available_quantity,
            "recommendation_method": "weighted rules-based match using available road-route, quantity, listed-price budget, expiry and pickup preference data",
            "weights": weights,
            "scoring_note": "Road distance and travel time come from OSRM when both stores have saved coordinates. Missing route or price-budget data is not invented; unavailable factors are excluded from the score.",
            "recommendations": eligible_recommendations[:5],
            "all_requests": scored_requests,
        }
    except HTTPException:
        raise
    except Exception as error:
        print("Community matching error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to calculate store match recommendations")


@router.get("/requests/{request_id}")
def get_request(request_id: int, profile=Depends(get_authenticated_profile)):
    try:
        with engine.connect() as connection:
            row = connection.execute(text("""
                SELECT r.request_id, r.offer_id, r.requesting_store_id,
                       requester.store_name AS requesting_store_name,
                       CASE WHEN r.status IN ('accepted', 'completed')
                            THEN requester.address END AS requesting_store_address,
                       COALESCE(to_jsonb(requester)->>'city', '') AS requesting_store_city,
                       CASE WHEN r.status IN ('accepted', 'completed') THEN requester.phone END AS requesting_store_phone,
                       CASE WHEN r.status IN ('accepted', 'completed')
                            THEN requester.latitude END AS requesting_store_latitude,
                       CASE WHEN r.status IN ('accepted', 'completed')
                            THEN requester.longitude END AS requesting_store_longitude,
                       r.quantity_requested, r.max_unit_price, r.message, r.status, r.created_at,
                       r.preferred_fulfillment, r.agreed_quantity, r.agreed_unit_price,
                       r.agreed_fulfillment, r.agreed_dispatch_date, r.agreed_dispatch_time,
                       r.agreement_instructions,
                       r.source_confirmed, r.destination_confirmed,
                       r.source_confirmed_at, r.destination_confirmed_at, r.agreement_status,
                       o.store_id AS offering_store_id,
                       offering.store_name AS offering_store_name,
                       CASE WHEN r.status IN ('accepted', 'completed')
                            THEN offering.address END AS offering_store_address,
                       COALESCE(to_jsonb(offering)->>'city', '') AS offering_store_city,
                       CASE WHEN r.status IN ('accepted', 'completed') THEN offering.phone END AS offering_store_phone,
                       CASE WHEN r.status IN ('accepted', 'completed')
                            THEN offering.latitude END AS offering_store_latitude,
                       CASE WHEN r.status IN ('accepted', 'completed')
                            THEN offering.longitude END AS offering_store_longitude,
                       o.unit_price, o.transfer_type, o.batch_id, b.batch_code, o.expiry_date,
                       o.sharing_radius_km, o.fulfillment_option, o.quantity_available,
                       COALESCE(o.reserved_quantity, 0) AS reserved_quantity,
                       COALESCE(o.unit, p.unit) AS unit, p.product_name, p.category,
                       t.transfer_id, t.status AS transfer_status, t.transfer_quantity,
                       t.dispatched_at, t.received_at,
                       COALESCE(t.agreed_unit_price, r.agreed_unit_price) AS transfer_agreed_unit_price,
                       COALESCE(t.agreed_fulfillment, r.agreed_fulfillment) AS transfer_agreed_fulfillment,
                       COALESCE(t.agreed_dispatch_date, r.agreed_dispatch_date) AS transfer_agreed_dispatch_date,
                       COALESCE(t.agreed_dispatch_time, r.agreed_dispatch_time) AS transfer_agreed_dispatch_time,
                       COALESCE(t.agreement_instructions, r.agreement_instructions) AS transfer_agreement_instructions
                FROM public.community_requests r
                JOIN public.community_offers o ON o.offer_id = r.offer_id
                LEFT JOIN public.stores requester ON requester.store_id = r.requesting_store_id
                LEFT JOIN public.stores offering ON offering.store_id = o.store_id
                LEFT JOIN public.products p ON p.product_id = o.product_id
                LEFT JOIN public.inventory_batches b ON b.batch_id = o.batch_id
                LEFT JOIN public.redistribution_transfers t ON t.request_id = r.request_id
                WHERE r.request_id = :request_id
                  AND (r.requesting_store_id = :store_id OR o.store_id = :store_id)
            """), {
                "request_id": request_id,
                "store_id": str(profile["store_id"]),
            }).mappings().first()
        if not row:
            raise HTTPException(status_code=404, detail="Request was not found")
        return dict(row)
    except HTTPException:
        raise
    except SQLAlchemyError as error:
        raise _database_failure("request", error) from error
    except Exception as error:
        logger.exception(
            "Unexpected community request detail retrieval failure (exception=%s)",
            type(error).__name__,
        )
        raise HTTPException(
            status_code=500,
            detail="Unable to retrieve request. Please try again.",
        ) from error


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
                SELECT store_id, batch_id, quantity_available,
                       COALESCE(reserved_quantity, 0) AS reserved_quantity
                FROM public.community_offers
                WHERE offer_id = :offer_id
                FOR UPDATE
            """), {"offer_id": offer_id}).mappings().first()
            if not owner:
                raise HTTPException(status_code=404, detail="Listing was not found")
            if str(owner["store_id"]) != str(profile["store_id"]):
                raise HTTPException(status_code=403, detail="Only the publishing store can update this listing")
            if values.get("listing_status") in ("closed", "cancelled", "unavailable"):
                active_request = connection.execute(text("""
                    SELECT 1
                    FROM public.community_requests
                    WHERE offer_id = :offer_id AND status IN ('pending', 'accepted')
                    LIMIT 1
                """), {"offer_id": offer_id}).first()
                active_transfer = connection.execute(text("""
                    SELECT 1
                    FROM public.redistribution_transfers
                    WHERE offer_id = :offer_id AND status IN ('accepted', 'preparing', 'in_transit')
                    LIMIT 1
                """), {"offer_id": offer_id}).first()
                if int(owner["reserved_quantity"] or 0) > 0 or active_request or active_transfer:
                    raise HTTPException(
                        status_code=409,
                        detail="Resolve active requests and transfers before closing this listing",
                    )
            if set(values).intersection({
                "quantity_available", "unit_price", "transfer_type",
                "fulfillment_option", "description", "sharing_radius_km",
            }):
                has_request = connection.execute(text("""
                    SELECT 1 FROM public.community_requests
                    WHERE offer_id = :offer_id
                    LIMIT 1
                """), {"offer_id": offer_id}).first()
                if has_request:
                    raise HTTPException(
                        status_code=409,
                        detail="Offer terms cannot be edited after a store has requested this listing",
                    )
            if "quantity_available" in values:
                has_transfer = connection.execute(text("""
                    SELECT 1 FROM public.redistribution_transfers
                    WHERE offer_id = :offer_id
                    LIMIT 1
                """), {"offer_id": offer_id}).first()
                if int(owner["reserved_quantity"] or 0) > 0 or has_request or has_transfer:
                    raise HTTPException(
                        status_code=409,
                        detail="Quantity can only be changed before stores request this listing",
                    )
                batch_quantity = connection.execute(text("""
                    SELECT quantity_remaining
                    FROM public.inventory_batches
                    WHERE batch_id = :batch_id AND store_id = :store_id
                    FOR UPDATE
                """), {
                    "batch_id": owner["batch_id"],
                    "store_id": str(profile["store_id"]),
                }).scalar_one_or_none()
                other_offered = connection.execute(text("""
                    SELECT COALESCE(SUM(quantity_available), 0)
                    FROM public.community_offers
                    WHERE batch_id = :batch_id
                      AND offer_id <> :offer_id
                      AND status = 'open'
                      AND listing_status NOT IN ('closed', 'cancelled', 'expired', 'unavailable', 'completed')
                """), {"batch_id": owner["batch_id"], "offer_id": offer_id}).scalar_one()
                if batch_quantity is None or int(values["quantity_available"]) + int(other_offered or 0) > int(batch_quantity):
                    raise HTTPException(
                        status_code=409,
                        detail="The new quantity exceeds the stock still available in this batch",
                    )
                values["quantity_published"] = values["quantity_available"]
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
        raise HTTPException(status_code=500, detail="Unable to retrieve notifications")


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


@router.get("/requests/{request_id}/messages")
def get_request_messages(
    request_id: int,
    profile=Depends(get_authenticated_profile),
):
    store_id = str(profile["store_id"])
    try:
        with engine.begin() as connection:
            request = connection.execute(text("""
                SELECT r.requesting_store_id, r.status, o.store_id AS offering_store_id
                FROM public.community_requests r
                JOIN public.community_offers o ON o.offer_id = r.offer_id
                WHERE r.request_id = :request_id
            """), {"request_id": request_id}).mappings().first()
            if not request:
                raise HTTPException(status_code=404, detail="Request was not found")
            if store_id not in (str(request["requesting_store_id"]), str(request["offering_store_id"])):
                raise HTTPException(status_code=403, detail="Only participating stores can view this conversation")
            if request["status"] not in ("accepted", "completed"):
                raise HTTPException(status_code=409, detail="Private messages are available after a request is accepted")
            connection.execute(text("""
                UPDATE public.community_messages
                SET read_at = NOW()
                WHERE request_id = :request_id
                  AND recipient_store_id = :store_id
                  AND read_at IS NULL
            """), {"request_id": request_id, "store_id": store_id})
            messages = connection.execute(text("""
                SELECT message_id, request_id, sender_store_id, recipient_store_id,
                       message_text, created_at, read_at
                FROM public.community_messages
                WHERE request_id = :request_id
                  AND :store_id IN (sender_store_id, recipient_store_id)
                ORDER BY created_at, message_id
            """), {"request_id": request_id, "store_id": store_id}).mappings().all()
        return [dict(message) for message in messages]
    except HTTPException:
        raise
    except Exception as error:
        print("Community messages error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to retrieve private messages")


@router.post("/requests/{request_id}/messages", status_code=201)
def send_request_message(
    request_id: int,
    message: MessageCreate,
    profile=Depends(get_authenticated_profile),
):
    sender_store_id = str(profile["store_id"])
    message_text = message.message_text.strip()
    if not message_text:
        raise HTTPException(status_code=422, detail="Message cannot be blank")
    try:
        with engine.begin() as connection:
            request = connection.execute(text("""
                SELECT r.request_id, r.requesting_store_id, r.status,
                       o.store_id AS offering_store_id, p.product_name
                FROM public.community_requests r
                JOIN public.community_offers o ON o.offer_id = r.offer_id
                LEFT JOIN public.products p ON p.product_id = o.product_id
                WHERE r.request_id = :request_id
                FOR UPDATE OF r
            """), {"request_id": request_id}).mappings().first()
            if not request:
                raise HTTPException(status_code=404, detail="Request was not found")
            participants = (str(request["requesting_store_id"]), str(request["offering_store_id"]))
            if sender_store_id not in participants:
                raise HTTPException(status_code=403, detail="Only participating stores can message in this conversation")
            if request["status"] not in ("accepted", "completed"):
                raise HTTPException(status_code=409, detail="Private messages are available after a request is accepted")
            recipient_store_id = next(store_id for store_id in participants if store_id != sender_store_id)
            saved_message = connection.execute(text("""
                INSERT INTO public.community_messages
                    (request_id, sender_store_id, recipient_store_id, message_text)
                VALUES (:request_id, :sender_store_id, :recipient_store_id, :message_text)
                RETURNING message_id, request_id, sender_store_id, recipient_store_id,
                          message_text, created_at, read_at
            """), {
                "request_id": request_id,
                "sender_store_id": sender_store_id,
                "recipient_store_id": recipient_store_id,
                "message_text": message_text,
            }).mappings().first()
            connection.execute(text("""
                INSERT INTO public.community_notifications
                    (recipient_store_id, interest_id, title, body, is_read, created_at)
                VALUES (:recipient_store_id, :request_id, :title, :body, FALSE, NOW())
            """), {
                "recipient_store_id": recipient_store_id,
                "request_id": request_id,
                "title": "New transfer message",
                "body": f"New message about {request['product_name'] or 'your accepted request'}.",
            })
        return dict(saved_message)
    except HTTPException:
        raise
    except Exception as error:
        print("Send community message error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to send private message")


@router.get("/messages/unread-count")
def get_unread_message_count(profile=Depends(get_authenticated_profile)):
    try:
        with engine.connect() as connection:
            count = connection.execute(text("""
                SELECT COUNT(*)
                FROM public.community_messages
                WHERE recipient_store_id = :store_id AND read_at IS NULL
            """), {"store_id": str(profile["store_id"])}).scalar_one()
        return {"unread_count": int(count or 0)}
    except Exception as error:
        print("Unread community message count error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to retrieve unread message count")


@router.post("/offers", status_code=201)
def create_offer(
    offer: OfferCreate,
    profile=Depends(get_authenticated_profile),
):
    store_id = str(profile["store_id"])
    try:
        with engine.begin() as connection:
            batch = connection.execute(text("""
                SELECT b.product_id, b.store_id, b.quantity_remaining, b.expiry_date,
                       s.latitude, s.longitude
                FROM public.inventory_batches b
                JOIN public.stores s ON s.store_id = b.store_id
                WHERE b.batch_id = :batch_id
                  AND b.expiry_date >= CURRENT_DATE
                FOR UPDATE OF b
            """), {"batch_id": offer.batch_id}).mappings().first()
            if not batch:
                raise HTTPException(status_code=404, detail="Batch was not found")
            if str(batch["store_id"]) != store_id or str(batch["product_id"]) != offer.product_id:
                raise HTTPException(status_code=400, detail="The selected batch does not belong to this store and product")
            if offer.transfer_type == "free" and offer.unit_price != 0:
                raise HTTPException(status_code=400, detail="Free offers must have a unit price of zero")
            duplicate = connection.execute(text("""
                SELECT offer_id
                FROM public.community_offers
                WHERE batch_id = :batch_id
                  AND status = 'open'
                  AND listing_status NOT IN ('closed', 'cancelled', 'expired', 'unavailable')
                  AND transfer_type = :transfer_type
                  AND unit_price = :unit_price
                  AND sharing_radius_km = :sharing_radius_km
                  AND fulfillment_option = :fulfillment_option
                LIMIT 1
            """), {
                "batch_id": offer.batch_id,
                "transfer_type": offer.transfer_type,
                "unit_price": offer.unit_price,
                "sharing_radius_km": offer.sharing_radius_km,
                "fulfillment_option": offer.fulfillment_option,
            }).mappings().first()
            if duplicate:
                raise HTTPException(status_code=409, detail="An active offer with the same terms already exists for this batch")
            already_offered = connection.execute(text("""
                SELECT COALESCE(SUM(quantity_available), 0)
                FROM public.community_offers
                WHERE batch_id = :batch_id
                  AND status = 'open'
                  AND listing_status NOT IN ('closed', 'cancelled', 'expired', 'unavailable')
            """), {"batch_id": offer.batch_id}).scalar_one()
            unoffered_quantity = int(batch["quantity_remaining"] or 0) - int(already_offered or 0)
            if unoffered_quantity < offer.quantity_available:
                raise HTTPException(status_code=409, detail=f"Only {max(0, unoffered_quantity)} units are not already offered from this batch")
            result = connection.execute(text("""
                INSERT INTO public.community_offers
                    (store_id, product_id, batch_id, quantity_available, quantity_published, unit_price,
                     expiry_date, pickup_deadline, notes, status, transfer_type,
                     fulfillment_option, description, listing_status, unit, near_expiry,
                     sharing_radius_km,
                     reserved_quantity, created_at)
                VALUES
                    (:store_id, :product_id, :batch_id, :quantity_available, :quantity_available, :unit_price,
                     :expiry_date, :pickup_deadline, :notes, 'open', :transfer_type,
                     :fulfillment_option, :description, 'available', :unit, :near_expiry,
                     :sharing_radius_km,
                     0, NOW())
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
        raise HTTPException(
            status_code=500,
            detail=f"Unable to publish offer. {COMMUNITY_MIGRATION_DETAIL}",
        )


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
                       COALESCE(o.reserved_quantity, 0) AS reserved_quantity,
                       o.listing_status, o.expiry_date,
                       o.sharing_radius_km,
                       o.fulfillment_option,
                       o.product_id, p.product_name, st.store_name,
                       st.latitude AS source_latitude, st.longitude AS source_longitude,
                       requester.latitude AS requester_latitude,
                       requester.longitude AS requester_longitude
                FROM public.community_offers o
                LEFT JOIN public.products p ON p.product_id = o.product_id
                LEFT JOIN public.stores st ON st.store_id = o.store_id
                LEFT JOIN public.stores requester ON requester.store_id = :requesting_store_id
                WHERE o.offer_id = :offer_id
                FOR UPDATE OF o
            """), {
                "offer_id": offer_id,
                "requesting_store_id": requesting_store_id,
            }).mappings().first()
            if not offer:
                raise HTTPException(status_code=404, detail="Offer was not found")
            if (offer["status"] != "open"
                    or str(offer["listing_status"] or "available") not in ("available", "partially_reserved")
                    or offer["expiry_date"] < date.today()):
                raise HTTPException(status_code=409, detail="This offer is no longer available")
            uncommitted = int(offer["quantity_available"]) - int(offer["reserved_quantity"] or 0)
            if uncommitted <= 0:
                raise HTTPException(status_code=409, detail="This offer is fully reserved")
            if str(offer["store_id"]) == requesting_store_id:
                raise HTTPException(status_code=400, detail="A store cannot request its own offer")
            if (
                request.preferred_fulfillment not in (None, "either", offer["fulfillment_option"])
                and offer["fulfillment_option"] != "either"
            ):
                raise HTTPException(status_code=409, detail="This offer does not support the requested collection option")
            if request.quantity_requested > uncommitted:
                raise HTTPException(status_code=409, detail="Requested quantity exceeds the available offer quantity")
            duplicate = connection.execute(text("""
                SELECT request_id FROM public.community_requests
                WHERE offer_id = :offer_id
                  AND requesting_store_id = :requesting_store_id
                  AND status IN ('pending', 'under_review', 'accepted')
                LIMIT 1
            """), {
                "offer_id": offer_id,
                "requesting_store_id": requesting_store_id,
            }).mappings().first()
            if duplicate:
                raise HTTPException(status_code=409, detail="You already have an active interest request for this listing")
            result = connection.execute(text("""
                INSERT INTO public.community_requests
                    (offer_id, requesting_store_id, quantity_requested, max_unit_price, message,
                     preferred_fulfillment, status, created_at)
                VALUES (:offer_id, :requesting_store_id, :quantity_requested, :max_unit_price, :message,
                        :preferred_fulfillment, 'pending', NOW())
                RETURNING request_id
            """), {
                "offer_id": offer_id,
                "requesting_store_id": requesting_store_id,
                "quantity_requested": request.quantity_requested,
                "max_unit_price": request.max_unit_price,
                "message": request.message,
                "preferred_fulfillment": request.preferred_fulfillment,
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
        raise HTTPException(status_code=500, detail=f"Unable to submit request. {COMMUNITY_MIGRATION_DETAIL}")


@router.post("/offers/{offer_id}/select-recipient")
def select_offer_recipient(
    offer_id: int,
    payload: SelectRecipientRequest,
    profile=Depends(get_authenticated_profile),
):
    """The publishing store nominates one interested store for confirmation."""
    request_id = payload.request_id

    store_id = str(profile["store_id"])
    try:
        with engine.begin() as connection:
            offer = connection.execute(text("""
                SELECT offer_id, store_id, status, listing_status, expiry_date
                FROM public.community_offers
                WHERE offer_id = :offer_id
                FOR UPDATE
            """), {"offer_id": offer_id}).mappings().first()
            if not offer:
                raise HTTPException(status_code=404, detail="Offer was not found")
            if str(offer["store_id"]) != store_id:
                raise HTTPException(status_code=403, detail="Only the publishing store can choose a recipient")
            if offer["status"] != "open" or offer["listing_status"] in ("closed", "cancelled", "expired", "completed") or offer["expiry_date"] < date.today():
                raise HTTPException(status_code=409, detail="This offer is no longer accepting requests")
            request_row = connection.execute(text("""
                SELECT request_id, requesting_store_id, quantity_requested, status
                FROM public.community_requests
                WHERE request_id = :request_id AND offer_id = :offer_id
                FOR UPDATE
            """), {"request_id": request_id, "offer_id": offer_id}).mappings().first()
            if not request_row:
                raise HTTPException(status_code=404, detail="The selected request does not belong to this offer")
            if request_row["status"] != "pending":
                raise HTTPException(status_code=409, detail="This request is no longer waiting for selection")
            already_selected = connection.execute(text("""
                SELECT request_id FROM public.community_requests
                WHERE offer_id = :offer_id AND status = 'under_review'
                LIMIT 1 FOR UPDATE
            """), {"offer_id": offer_id}).first()
            if already_selected:
                raise HTTPException(status_code=409, detail="Another store is already waiting to confirm this offer")
            remaining = connection.execute(text("""
                SELECT GREATEST(quantity_available - COALESCE(reserved_quantity, 0), 0)
                FROM public.community_offers WHERE offer_id = :offer_id
            """), {"offer_id": offer_id}).scalar_one()
            if int(request_row["quantity_requested"]) > int(remaining or 0):
                raise HTTPException(status_code=409, detail="The requested quantity is no longer available")
            connection.execute(text("""
                UPDATE public.community_requests SET status = 'under_review'
                WHERE request_id = :request_id
            """), {"request_id": request_id})
            connection.execute(text("""
                INSERT INTO public.community_notifications
                    (recipient_store_id, interest_id, title, body, is_read, created_at)
                VALUES (:recipient, :request_id, :title, :body, FALSE, NOW())
            """), {
                "recipient": str(request_row["requesting_store_id"]),
                "request_id": request_id,
                "title": "Your store was selected",
                "body": "The offering store selected your request. Review and confirm the stock pickup in Store Community.",
            })
        return {"message": "Recipient selected. Waiting for their confirmation.", "request_id": request_id, "status": "under_review"}
    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Offer recipient selection failed")
        raise HTTPException(status_code=500, detail="Unable to select this recipient") from error


@router.post("/requests/{request_id}/selection-response")
def respond_to_recipient_selection(
    request_id: int,
    response: RecipientSelectionResponse,
    profile=Depends(get_authenticated_profile),
):
    """The selected receiving store confirms or declines the pickup invitation."""
    store_id = str(profile["store_id"])
    try:
        with engine.begin() as connection:
            request_row = connection.execute(text("""
                SELECT r.request_id, r.offer_id, r.requesting_store_id,
                       r.quantity_requested, r.status, o.store_id AS offering_store_id,
                       o.product_id, o.batch_id, o.quantity_available,
                       o.unit_price, o.transfer_type, o.fulfillment_option,
                       o.expiry_date, o.status AS offer_status, o.listing_status,
                       COALESCE(o.reserved_quantity, 0) AS reserved_quantity,
                       p.product_name
                FROM public.community_requests r
                JOIN public.community_offers o ON o.offer_id = r.offer_id
                LEFT JOIN public.products p ON p.product_id = o.product_id
                WHERE r.request_id = :request_id
                FOR UPDATE OF r, o
            """), {"request_id": request_id}).mappings().first()
            if not request_row:
                raise HTTPException(status_code=404, detail="Selected request was not found")
            if str(request_row["requesting_store_id"]) != store_id:
                raise HTTPException(status_code=403, detail="Only the selected receiving store can respond")
            if request_row["status"] != "under_review":
                raise HTTPException(status_code=409, detail="This selection is no longer waiting for your response")

            if not response.accepted:
                connection.execute(text("""
                    UPDATE public.community_requests SET status = 'rejected'
                    WHERE request_id = :request_id
                """), {"request_id": request_id})
                connection.execute(text("""
                    INSERT INTO public.community_notifications
                        (recipient_store_id, interest_id, title, body, is_read, created_at)
                    VALUES (:recipient, :request_id, 'Selected store declined',
                            'The selected store declined the pickup invitation. You can select another interested store.', FALSE, NOW())
                """), {"recipient": str(request_row["offering_store_id"]), "request_id": request_id})
                return {"message": "Selection declined. The offering store can choose another request.", "status": "rejected"}

            quantity = int(request_row["quantity_requested"])
            remaining = int(request_row["quantity_available"]) - int(request_row["reserved_quantity"] or 0)
            if (request_row["offer_status"] != "open"
                    or request_row["listing_status"] not in ("available", "partially_reserved")
                    or request_row["expiry_date"] < date.today()
                    or quantity <= 0 or quantity > remaining):
                raise HTTPException(status_code=409, detail="The offered stock is no longer available in the requested quantity")
            existing_transfer = connection.execute(text("""
                SELECT transfer_id FROM public.redistribution_transfers
                WHERE request_id = :request_id
                LIMIT 1
            """), {"request_id": request_id}).first()
            if existing_transfer:
                raise HTTPException(status_code=409, detail="A transfer already exists for this request")

            connection.execute(text("""
                UPDATE public.community_requests
                SET status = 'accepted',
                    agreed_quantity = :quantity,
                    agreed_unit_price = :unit_price,
                    agreed_fulfillment = 'pickup',
                    agreement_status = 'confirmed',
                    source_confirmed = TRUE,
                    destination_confirmed = TRUE,
                    source_confirmed_at = NOW(),
                    destination_confirmed_at = NOW()
                WHERE request_id = :request_id
            """), {
                "request_id": request_id,
                "quantity": quantity,
                "unit_price": 0 if request_row["transfer_type"] == "free" else float(request_row["unit_price"] or 0),
            })
            connection.execute(text("""
                INSERT INTO public.redistribution_transfers
                    (product_id, from_store, to_store, transfer_quantity, status, notes,
                     offer_id, request_id, batch_id, agreed_unit_price, agreed_fulfillment, created_at)
                VALUES (:product_id, :from_store, :to_store, :quantity, 'accepted',
                        'Store pickup confirmed by both stores.', :offer_id, :request_id,
                        :batch_id, :unit_price, 'pickup', NOW())
            """), {
                "product_id": str(request_row["product_id"]),
                "from_store": str(request_row["offering_store_id"]),
                "to_store": str(request_row["requesting_store_id"]),
                "quantity": quantity,
                "offer_id": request_row["offer_id"],
                "request_id": request_id,
                "batch_id": str(request_row["batch_id"]),
                "unit_price": 0 if request_row["transfer_type"] == "free" else float(request_row["unit_price"] or 0),
            })
            connection.execute(text("""
                UPDATE public.community_offers
                SET reserved_quantity = COALESCE(reserved_quantity, 0) + :quantity,
                    listing_status = CASE
                        WHEN COALESCE(reserved_quantity, 0) + :quantity >= quantity_available THEN 'fully_reserved'
                        ELSE 'partially_reserved'
                    END
                WHERE offer_id = :offer_id
            """), {"quantity": quantity, "offer_id": request_row["offer_id"]})
            connection.execute(text("""
                INSERT INTO public.community_notifications
                    (recipient_store_id, interest_id, title, body, is_read, created_at)
                VALUES (:recipient, :request_id, 'Pickup confirmed',
                        'The selected store confirmed the pickup. Registered contact details are now available to both stores.', FALSE, NOW())
            """), {"recipient": str(request_row["offering_store_id"]), "request_id": request_id})
        return {"message": "Pickup confirmed. Contact details are now available.", "request_id": request_id, "status": "accepted"}
    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Recipient selection response failed")
        raise HTTPException(status_code=500, detail="Unable to update the selection response") from error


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
                       COALESCE(o.reserved_quantity, 0) AS reserved_quantity,
                       o.listing_status, o.expiry_date,
                       o.batch_id, o.product_id, o.store_id AS offering_store_id,
                       p.product_name, o.sharing_radius_km,
                       offering.latitude AS offering_latitude,
                       offering.longitude AS offering_longitude,
                       requester.latitude AS requester_latitude,
                       requester.longitude AS requester_longitude
                FROM public.community_requests r
                JOIN public.community_offers o ON o.offer_id = r.offer_id
                LEFT JOIN public.products p ON p.product_id = o.product_id
                LEFT JOIN public.stores offering ON offering.store_id = o.store_id
                LEFT JOIN public.stores requester ON requester.store_id = r.requesting_store_id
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
                if (
                    request["offer_status"] != "open"
                    or request["expiry_date"] < date.today()
                    or request["listing_status"] not in ("available", "partially_reserved")
                    or int(request["quantity_available"]) < requested_quantity
                ):
                    raise HTTPException(status_code=409, detail="Not enough offer quantity remains to accept this request")
                if (
                    request["offering_latitude"] is None
                    or request["offering_longitude"] is None
                    or request["requester_latitude"] is None
                    or request["requester_longitude"] is None
                    or _distance_km(
                        float(request["offering_latitude"]),
                        float(request["offering_longitude"]),
                        float(request["requester_latitude"]),
                        float(request["requester_longitude"]),
                    ) > float(request["sharing_radius_km"])
                ):
                    raise HTTPException(status_code=409, detail="This request is outside the publishing store's sharing radius")
                accepted_quantity = connection.execute(text("""
                    SELECT COALESCE(SUM(COALESCE(agreed_quantity, quantity_requested)), 0)
                    FROM public.community_requests
                    WHERE offer_id = :offer_id AND status = 'accepted'
                """), {"offer_id": request["offer_id"]}).scalar_one()
                remaining_after_reservations = (
                    int(request["quantity_available"])
                    - int(request["reserved_quantity"] or 0)
                )
                if int(accepted_quantity or 0) + requested_quantity > remaining_after_reservations:
                    raise HTTPException(
                        status_code=409,
                        detail="Accepting this request would exceed the quantity still available",
                    )
            connection.execute(text("""
                UPDATE public.community_requests SET status = :status WHERE request_id = :request_id
            """), {"status": decision.status, "request_id": request_id})
            connection.execute(text("""
                INSERT INTO public.community_notifications
                    (recipient_store_id, interest_id, title, body, is_read, created_at)
                VALUES (:recipient_store_id, :request_id, :title, :body, FALSE, NOW())
            """), {
                "recipient_store_id": str(request["requesting_store_id"]),
                "request_id": request_id,
                "title": "Request accepted" if decision.status == "accepted" else "Request declined",
                "body": f"Your request for {request['product_name'] or 'the offered stock'} was "
                        f"{'accepted' if decision.status == 'accepted' else 'declined'} by the owner store.",
            })
            if decision.status == "accepted":
                connection.execute(text("""
                    INSERT INTO public.community_notifications
                        (recipient_store_id, interest_id, title, body, is_read, created_at)
                    VALUES (:recipient_store_id, :request_id, :title, :body, FALSE, NOW())
                """), {
                    "recipient_store_id": str(request["offering_store_id"]),
                    "request_id": request_id,
                    "title": "Request accepted",
                    "body": f"Your offer request for {request['product_name'] or 'shared stock'} "
                            "is accepted. View the request in Redistribution.",
                })
        return {"message": f"Request {decision.status}", "request_id": request_id, "status": decision.status}
    except HTTPException:
        raise
    except Exception as error:
        print("Community decision error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to update request")


@router.post("/requests/{request_id}/cancel")
def cancel_request(
    request_id: int,
    profile=Depends(get_authenticated_profile),
):
    try:
        with engine.begin() as connection:
            request = connection.execute(text("""
                SELECT r.request_id, r.requesting_store_id, r.status,
                       r.agreement_status, t.transfer_id,
                       o.store_id AS offering_store_id, p.product_name
                FROM public.community_requests r
                JOIN public.community_offers o ON o.offer_id = r.offer_id
                LEFT JOIN public.products p ON p.product_id = o.product_id
                LEFT JOIN public.redistribution_transfers t ON t.request_id = r.request_id
                WHERE r.request_id = :request_id
                FOR UPDATE OF r
            """), {"request_id": request_id}).mappings().first()
            if not request:
                raise HTTPException(status_code=404, detail="Request was not found")
            if str(request["requesting_store_id"]) != str(profile["store_id"]):
                raise HTTPException(status_code=403, detail="Only the requesting store can cancel this request")
            if request["status"] not in ("pending", "accepted") or request["transfer_id"]:
                raise HTTPException(status_code=409, detail="This request can no longer be cancelled here")
            connection.execute(text("""
                UPDATE public.community_requests
                SET status = 'cancelled',
                    agreement_status = 'cancelled',
                    source_confirmed = FALSE,
                    destination_confirmed = FALSE,
                    source_confirmed_at = NULL,
                    destination_confirmed_at = NULL
                WHERE request_id = :request_id
            """), {"request_id": request_id})
            connection.execute(text("""
                INSERT INTO public.community_notifications
                    (recipient_store_id, interest_id, title, body, is_read, created_at)
                VALUES (:recipient_store_id, :request_id, :title, :body, FALSE, NOW())
            """), {
                "recipient_store_id": str(request["offering_store_id"]),
                "request_id": request_id,
                "title": "Request cancelled",
                "body": f"The requesting store cancelled its request for {request['product_name'] or 'your offer'}.",
            })
        return {"message": "Request cancelled", "request_id": request_id, "status": "cancelled"}
    except HTTPException:
        raise
    except Exception as error:
        print("Cancel community request error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to cancel request")


@router.post("/requests/{request_id}/agreement/confirm")
def confirm_agreement(
    request_id: int,
    agreement: AgreementConfirm,
    profile=Depends(get_authenticated_profile),
):
    store_id = str(profile["store_id"])
    try:
        with engine.begin() as connection:
            request = connection.execute(text("""
                SELECT r.request_id, r.offer_id, r.requesting_store_id,
                       r.quantity_requested, r.status, r.agreed_quantity,
                       r.agreed_unit_price, r.agreed_fulfillment,
                       r.agreed_dispatch_date, r.agreed_dispatch_time, r.agreement_instructions,
                       r.preferred_fulfillment, r.source_confirmed,
                       r.destination_confirmed, r.source_confirmed_at,
                       r.destination_confirmed_at, r.agreement_status,
                       o.store_id AS offering_store_id, o.product_id,
                       o.batch_id, o.quantity_available,
                       o.transfer_type, o.fulfillment_option,
                       COALESCE(o.reserved_quantity, 0) AS reserved_quantity,
                       o.unit_price, o.expiry_date
                FROM public.community_requests r
                JOIN public.community_offers o ON o.offer_id = r.offer_id
                WHERE r.request_id = :request_id
                FOR UPDATE OF r, o
            """), {"request_id": request_id}).mappings().first()
            if not request:
                raise HTTPException(status_code=404, detail="Request was not found")
            if store_id not in (str(request["offering_store_id"]), str(request["requesting_store_id"])):
                raise HTTPException(status_code=403, detail="Only participating stores can confirm this agreement")
            if request["status"] == "completed" and request["agreement_status"] == "confirmed":
                transfer = connection.execute(text("""
                    SELECT transfer_id FROM public.redistribution_transfers
                    WHERE request_id = :request_id
                """), {"request_id": request_id}).mappings().first()
                return {
                    "message": "Agreement already confirmed",
                    "request_id": request_id,
                    "transfer_id": transfer["transfer_id"] if transfer else None,
                    "status": "confirmed",
                }
            if request["status"] != "accepted":
                raise HTTPException(status_code=409, detail="The owner must accept this request before agreement")

            existing_quantity = int(request["agreed_quantity"] or 0)
            existing_price = float(request["agreed_unit_price"] or 0)
            agreed_fulfillment = (
                agreement.agreed_fulfillment
                or (request["preferred_fulfillment"] if request["preferred_fulfillment"] != "either" else None)
                or (request["fulfillment_option"] if request["fulfillment_option"] != "either" else "pickup")
            )
            agreed_instructions = agreement.agreement_instructions.strip() if agreement.agreement_instructions else None
            terms_changed = (
                existing_quantity not in (0, agreement.agreed_quantity)
                or (existing_quantity > 0 and abs(existing_price - agreement.agreed_unit_price) > 0.001)
                or (request["agreed_fulfillment"] is not None
                    and request["agreed_fulfillment"] != agreed_fulfillment)
                or (request["agreed_dispatch_date"] != agreement.agreed_dispatch_date)
                or (request["agreed_dispatch_time"] != agreement.agreed_dispatch_time)
                or ((request["agreement_instructions"] or None) != agreed_instructions)
            )
            if agreement.agreed_quantity > int(request["quantity_requested"]):
                raise HTTPException(status_code=409, detail="Agreed quantity cannot exceed the accepted requested quantity")
            if request["transfer_type"] == "free" and agreement.agreed_unit_price != 0:
                raise HTTPException(status_code=409, detail="A free offer cannot have a transfer price")
            if (
                request["fulfillment_option"] != "either"
                and agreed_fulfillment != request["fulfillment_option"]
            ):
                raise HTTPException(status_code=409, detail="The agreed collection option must match the published offer")
            if (
                request["preferred_fulfillment"] not in (None, "either", agreed_fulfillment)
            ):
                raise HTTPException(status_code=409, detail="The agreed collection option does not match the requester's preference")
            if agreement.agreed_dispatch_date and agreement.agreed_dispatch_date < date.today():
                raise HTTPException(status_code=409, detail="The dispatch date cannot be in the past")
            if request["expiry_date"] < date.today():
                raise HTTPException(status_code=409, detail="This product has expired")

            if store_id == str(request["offering_store_id"]):
                if request["source_confirmed"] and request["destination_confirmed"] and not terms_changed:
                    return {"message": "Agreement already confirmed", "request_id": request_id, "status": "confirmed"}
                source_confirmed = True
                destination_confirmed = False if terms_changed else bool(request["destination_confirmed"])
            else:
                if request["destination_confirmed"] and request["source_confirmed"] and not terms_changed:
                    return {"message": "Agreement already confirmed", "request_id": request_id, "status": "confirmed"}
                source_confirmed = False if terms_changed else bool(request["source_confirmed"])
                destination_confirmed = True

            connection.execute(text("""
                UPDATE public.community_requests
                SET agreed_quantity = :agreed_quantity,
                    agreed_unit_price = :agreed_unit_price,
                    agreed_fulfillment = :agreed_fulfillment,
                    agreed_dispatch_date = :agreed_dispatch_date,
                    agreed_dispatch_time = :agreed_dispatch_time,
                    agreement_instructions = :agreement_instructions,
                    source_confirmed = :source_confirmed,
                    destination_confirmed = :destination_confirmed,
                    source_confirmed_at = CASE
                        WHEN :source_confirmed THEN
                            CASE WHEN :terms_changed OR NOT source_confirmed THEN NOW()
                                 ELSE source_confirmed_at END
                        ELSE NULL
                    END,
                    destination_confirmed_at = CASE
                        WHEN :destination_confirmed THEN
                            CASE WHEN :terms_changed OR NOT destination_confirmed THEN NOW()
                                 ELSE destination_confirmed_at END
                        ELSE NULL
                    END,
                    agreement_status = CASE
                        WHEN :source_confirmed AND :destination_confirmed THEN 'confirmed'
                        ELSE 'proposed'
                    END
                WHERE request_id = :request_id
            """), {
                "request_id": request_id,
                "agreed_quantity": agreement.agreed_quantity,
                "agreed_unit_price": agreement.agreed_unit_price,
                "agreed_fulfillment": agreed_fulfillment,
                "agreed_dispatch_date": agreement.agreed_dispatch_date,
                "agreed_dispatch_time": agreement.agreed_dispatch_time,
                "agreement_instructions": agreed_instructions,
                "source_confirmed": source_confirmed,
                "destination_confirmed": destination_confirmed,
                "terms_changed": terms_changed,
            })

            if not (source_confirmed and destination_confirmed):
                recipient_store_id = (
                    request["requesting_store_id"]
                    if store_id == str(request["offering_store_id"])
                    else request["offering_store_id"]
                )
                connection.execute(text("""
                    INSERT INTO public.community_notifications
                        (recipient_store_id, interest_id, title, body, is_read, created_at)
                    VALUES (:recipient_store_id, :request_id, :title, :body, FALSE, NOW())
                """), {
                    "recipient_store_id": str(recipient_store_id),
                    "request_id": request_id,
                    "title": "Agreement terms changed" if terms_changed else "Agreement needs your confirmation",
                    "body": "Review the proposed quantity, price, collection option, dispatch date, and instructions.",
                })
                return {
                    "message": "Confirmation recorded",
                    "request_id": request_id,
                    "status": "proposed",
                    "waiting_for_other_store": True,
                }

            confirmed_total = connection.execute(text("""
                SELECT COALESCE(SUM(agreed_quantity), 0)
                FROM public.community_requests
                WHERE offer_id = :offer_id
                  AND status = 'accepted'
                  AND agreement_status <> 'confirmed'
                  AND request_id <> :request_id
            """), {"offer_id": request["offer_id"], "request_id": request_id}).scalar_one()
            reserved_after = int(request["reserved_quantity"] or 0) + agreement.agreed_quantity
            if (
                int(confirmed_total or 0) + agreement.agreed_quantity
                > int(request["quantity_available"]) - int(request["reserved_quantity"] or 0)
            ):
                raise HTTPException(status_code=409, detail="The mutual agreement would exceed the offered quantity")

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
                "store_id": str(request["offering_store_id"]),
                "product_id": str(request["product_id"]),
            }).mappings().all()
            source_available = sum(int(batch["quantity_remaining"] or 0) for batch in source_batches)
            existing_transfer_reservations = connection.execute(text("""
                SELECT COALESCE(SUM(transfer_quantity), 0)
                FROM public.redistribution_transfers
                WHERE product_id = :product_id
                  AND from_store = :from_store
                  AND status IN ('requested', 'pending', 'approved', 'accepted', 'preparing')
                  AND request_id IS DISTINCT FROM :request_id
            """), {
                "product_id": str(request["product_id"]),
                "from_store": str(request["offering_store_id"]),
                "request_id": request_id,
            }).scalar_one()
            if int(existing_transfer_reservations or 0) + agreement.agreed_quantity > source_available:
                raise HTTPException(status_code=409, detail="The agreement would exceed unreserved stock at the source store")

            duplicate_transfer = connection.execute(text("""
                SELECT transfer_id FROM public.redistribution_transfers
                WHERE request_id = :request_id
                LIMIT 1
            """), {"request_id": request_id}).mappings().first()
            if not duplicate_transfer:
                confirmation_times = connection.execute(text("""
                    SELECT source_confirmed_at, destination_confirmed_at
                    FROM public.community_requests
                    WHERE request_id = :request_id
                """), {"request_id": request_id}).mappings().one()
                connection.execute(text("""
                    UPDATE public.community_offers
                    SET reserved_quantity = :reserved_quantity,
                        listing_status = CASE
                            WHEN :reserved_quantity >= quantity_available THEN 'fully_reserved'
                            WHEN :reserved_quantity > 0 THEN 'partially_reserved'
                            ELSE listing_status
                        END
                    WHERE offer_id = :offer_id
                """), {
                    "reserved_quantity": reserved_after,
                    "offer_id": request["offer_id"],
                })
                result = connection.execute(text("""
                    INSERT INTO public.redistribution_transfers
                        (product_id, from_store, to_store, transfer_quantity, status,
                         notes, offer_id, request_id, batch_id, agreed_unit_price,
                         agreed_fulfillment, agreed_dispatch_date, agreed_dispatch_time,
                         agreement_instructions,
                         source_confirmed_at, destination_confirmed_at, created_at)
                    VALUES
                        (:product_id, :from_store, :to_store, :transfer_quantity, 'accepted',
                         :notes, :offer_id, :request_id, :batch_id, :agreed_unit_price,
                         :agreed_fulfillment, :agreed_dispatch_date, :agreed_dispatch_time,
                         :agreement_instructions,
                         :source_confirmed_at, :destination_confirmed_at, NOW())
                    RETURNING transfer_id
                """), {
                    "product_id": request["product_id"],
                    "from_store": request["offering_store_id"],
                    "to_store": request["requesting_store_id"],
                    "transfer_quantity": agreement.agreed_quantity,
                    "notes": "Created from mutual confirmation of a Store Community near-expiry offer",
                    "offer_id": request["offer_id"],
                    "request_id": request_id,
                    "batch_id": request["batch_id"],
                    "agreed_unit_price": agreement.agreed_unit_price,
                    "agreed_fulfillment": agreed_fulfillment,
                    "agreed_dispatch_date": agreement.agreed_dispatch_date,
                    "agreed_dispatch_time": agreement.agreed_dispatch_time,
                    "agreement_instructions": agreed_instructions,
                    "source_confirmed_at": confirmation_times["source_confirmed_at"],
                    "destination_confirmed_at": confirmation_times["destination_confirmed_at"],
                }).mappings().first()
            else:
                result = {"transfer_id": duplicate_transfer["transfer_id"]}

            connection.execute(text("""
                UPDATE public.community_requests SET status = 'accepted'
                WHERE request_id = :request_id
            """), {"request_id": request_id})
            connection.execute(text("""
                INSERT INTO public.community_notifications
                    (recipient_store_id, interest_id, title, body, is_read, created_at)
                VALUES
                    (:source_store_id, :request_id, 'Transfer terms confirmed', :body, FALSE, NOW()),
                    (:destination_store_id, :request_id, 'Transfer terms confirmed', :body, FALSE, NOW())
            """), {
                "source_store_id": str(request["offering_store_id"]),
                "destination_store_id": str(request["requesting_store_id"]),
                "request_id": request_id,
                "body": f"Both stores confirmed {agreement.agreed_quantity} units. The transfer is ready for dispatch.",
            })

            return {
                "message": "Mutual agreement confirmed",
                "request_id": request_id,
                "transfer_id": result["transfer_id"],
                "status": "confirmed",
            }
    except HTTPException:
        raise
    except Exception as error:
        print("Confirm community agreement error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to confirm agreement")
