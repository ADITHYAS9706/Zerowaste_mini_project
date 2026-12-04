import os
import urllib.parse
import urllib.request
from functools import lru_cache
from pathlib import Path

from dotenv import load_dotenv
from fastapi import HTTPException


BASE_DIR = Path(__file__).resolve().parents[1]
load_dotenv(BASE_DIR / ".env")

NOMINATIM_BASE_URL = os.getenv(
    "NOMINATIM_BASE_URL",
    "https://nominatim.openstreetmap.org",
).rstrip("/")
OSRM_BASE_URL = os.getenv(
    "OSRM_BASE_URL",
    "https://router.project-osrm.org",
).rstrip("/")


def _get_json(url: str):
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "ZeroWasteNet/1.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=12) as response:
            import json
            return json.loads(response.read().decode("utf-8"))
    except Exception as error:
        raise HTTPException(
            status_code=502,
            detail=f"External geospatial service unavailable: {error}",
        )


@lru_cache(maxsize=256)
def geocode_address(address: str):
    query = urllib.parse.urlencode({
        "q": address,
        "format": "jsonv2",
        "addressdetails": 1,
        "limit": 5,
    })
    data = _get_json(f"{NOMINATIM_BASE_URL}/search?{query}")
    return [
        {
            "place_id": str(item.get("place_id")),
            "display_name": item.get("display_name"),
            "latitude": float(item["lat"]),
            "longitude": float(item["lon"]),
            "address": item.get("address") or {},
        }
        for item in data
        if item.get("lat") and item.get("lon")
    ]


@lru_cache(maxsize=256)
def reverse_geocode(latitude: float, longitude: float):
    query = urllib.parse.urlencode({
        "lat": latitude,
        "lon": longitude,
        "format": "jsonv2",
        "addressdetails": 1,
    })
    data = _get_json(f"{NOMINATIM_BASE_URL}/reverse?{query}")
    return {
        "place_id": str(data.get("place_id")),
        "display_name": data.get("display_name"),
        "address": data.get("address") or {},
    }


@lru_cache(maxsize=512)
def route_coordinates(source_latitude: float, source_longitude: float,
                       destination_latitude: float, destination_longitude: float):
    coordinates = (
        f"{source_longitude},{source_latitude};"
        f"{destination_longitude},{destination_latitude}"
    )
    query = urllib.parse.urlencode({
        "overview": "full",
        "geometries": "geojson",
        "steps": "false",
    })
    data = _get_json(
        f"{OSRM_BASE_URL}/route/v1/driving/{coordinates}?{query}"
    )
    if data.get("code") != "Ok" or not data.get("routes"):
        raise HTTPException(status_code=502, detail="No drivable route was found")
    route = data["routes"][0]
    return {
        "distance_km": round(float(route["distance"]) / 1000.0, 3),
        "duration_minutes": round(float(route["duration"]) / 60.0, 1),
        "geometry": route["geometry"],
    }
