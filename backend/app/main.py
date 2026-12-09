from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi import Depends, HTTPException
from pydantic import BaseModel, Field
from typing import Literal
from app.auth import get_authenticated_profile
from app.auth import get_admin_client
from sqlalchemy import text
from app.database import engine

from app.routes import (
    batches,
    community,
    expiry,
    forecast,
    inventory,
    products,
    redistribution,
    sales,
    staff,
    stores,
)

app = FastAPI(
    title="ZeroWasteNet API",
    description="Smart Grocery Inventory Redistribution Platform",
    version="1.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(stores.router)
app.include_router(products.router)
app.include_router(batches.router)
app.include_router(inventory.router)
app.include_router(sales.router)
app.include_router(expiry.router)
app.include_router(forecast.router)
app.include_router(redistribution.router)
app.include_router(community.router)
app.include_router(staff.router)


@app.get("/")
def read_root():
    return {"message": "Welcome to ZeroWasteNet API", "version": "1.1.0"}


@app.get("/auth/me")
def get_current_user(profile=Depends(get_authenticated_profile)):
    return dict(profile)


class LoginRequest(BaseModel):
    email: str | None = Field(default=None, min_length=5, max_length=255)
    staff_id: str | None = None
    password: str = Field(min_length=8, max_length=128)
    expected_role: Literal["manager", "staff"]


@app.post("/auth/login")
def login_with_supabase(request: LoginRequest):
    try:
        auth = get_admin_client().auth
    except HTTPException:
        raise

    if request.expected_role == "manager":
        if not request.email:
            raise HTTPException(status_code=422, detail="Email is required for manager login")
        login_email = request.email.strip().lower()
    else:
        if not request.staff_id:
            raise HTTPException(status_code=422, detail="Staff ID is required for staff login")
        try:
            with engine.connect() as connection:
                staff_profile = connection.execute(
                    text("""
                        SELECT user_id
                        FROM public.profiles
                        WHERE user_id = :staff_id AND role = 'staff'
                    """),
                    {"staff_id": request.staff_id.strip()},
                ).mappings().first()
        except Exception as error:
            print("Staff ID lookup error:", repr(error))
            raise HTTPException(status_code=500, detail="Unable to verify the staff account")
        if not staff_profile:
            raise HTTPException(status_code=401, detail="Invalid Staff ID or password")
        try:
            auth_user = auth.admin.get_user_by_id(request.staff_id.strip()).user
            login_email = getattr(auth_user, "email", None)
        except Exception as error:
            print("Staff Auth lookup error:", repr(error))
            raise HTTPException(status_code=401, detail="Invalid Staff ID or password")
        if not login_email:
            raise HTTPException(status_code=401, detail="Invalid Staff ID or password")

    try:
        result = auth.sign_in_with_password({
            "email": login_email,
            "password": request.password,
        })
    except Exception as error:
        print("Login authentication error:", repr(error))
        raise HTTPException(status_code=401, detail="Invalid email or password")

    user = getattr(result, "user", None)
    session = getattr(result, "session", None)
    if not user or not session:
        raise HTTPException(status_code=401, detail="Invalid email or password")

    user_id = str(user.id)
    access_token = getattr(session, "access_token", None)
    refresh_token = getattr(session, "refresh_token", None)
    if not access_token:
        raise HTTPException(status_code=401, detail="Authentication session was not created")

    try:
        with engine.connect() as connection:
            profile = connection.execute(
                text("""
                    SELECT p.user_id, p.full_name, p.role, p.store_id, p.is_active,
                           s.store_name, s.address
                    FROM public.profiles p
                    LEFT JOIN public.stores s ON s.store_id = p.store_id
                    WHERE p.user_id = :user_id
                """),
                {"user_id": user_id},
            ).mappings().first()
    except Exception as error:
        print("Login profile lookup error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to verify the user profile")

    if not profile:
        raise HTTPException(status_code=403, detail="User profile was not found")
    if not profile["is_active"]:
        raise HTTPException(status_code=403, detail="Your account is inactive")
    if not profile["store_id"]:
        raise HTTPException(status_code=403, detail="Your account is not assigned to a store")
    if profile["role"] not in ("manager", "staff"):
        raise HTTPException(status_code=403, detail="Invalid account role")
    if profile["role"] != request.expected_role:
        raise HTTPException(
            status_code=403,
            detail=f"This account is not registered for {request.expected_role} login",
        )

    user_metadata = getattr(user, "user_metadata", None) or {}
    profile_data = {
        **dict(profile),
        "email": getattr(user, "email", login_email),
        "phone": user_metadata.get("phone"),
    }

    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "profile": profile_data,
    }
