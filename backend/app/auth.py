import os
from pathlib import Path
from typing import Literal

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from dotenv import load_dotenv
from sqlalchemy import text
from supabase import create_client

from app.database import engine

BACKEND_DIR = Path(__file__).resolve().parents[1]
load_dotenv(BACKEND_DIR / ".env")

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY")
security = HTTPBearer(auto_error=False)


class AuthenticatedProfile(dict):
    pass


def get_admin_client():
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        raise HTTPException(
            status_code=503,
            detail=(
                "Supabase admin configuration is missing. Set SUPABASE_URL and "
                "SUPABASE_SERVICE_ROLE_KEY in backend/.env."
            ),
        )
    return create_client(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)


def get_authenticated_profile(
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
) -> AuthenticatedProfile:
    if credentials is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required")

    try:
        auth = get_admin_client().auth
        auth_response = auth.get_user(credentials.credentials)
        user = getattr(auth_response, "user", None)
        if user is None:
            raise HTTPException(status_code=401, detail="Invalid or expired access token")
        user_id = str(user.id)
    except HTTPException:
        raise
    except Exception as error:
        print("Access token verification error:", repr(error))
        raise HTTPException(status_code=401, detail="Invalid or expired access token")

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
        print("Profile lookup error:", repr(error))
        raise HTTPException(status_code=500, detail="Unable to verify the user profile")

    if not profile:
        raise HTTPException(status_code=403, detail="User profile was not found")
    if not profile["is_active"]:
        raise HTTPException(status_code=403, detail="Account is inactive")
    if not profile["store_id"]:
        raise HTTPException(status_code=403, detail="Account is not assigned to a store")
    if profile["role"] not in ("manager", "staff"):
        raise HTTPException(status_code=403, detail="Invalid account role")

    user_metadata = getattr(user, "user_metadata", None) or {}
    return AuthenticatedProfile({
        **dict(profile),
        "email": getattr(user, "email", None),
        "phone": user_metadata.get("phone"),
    })


def require_role(required_role: Literal["manager", "staff"]):
    def dependency(profile: AuthenticatedProfile = Depends(get_authenticated_profile)):
        if profile["role"] != required_role:
            raise HTTPException(status_code=403, detail=f"{required_role.capitalize()} access required")
        return profile

    return dependency
