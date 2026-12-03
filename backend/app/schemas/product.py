
from pydantic import BaseModel, Field, field_validator
from typing import Optional


class ProductCreate(BaseModel):
    product_name: str = Field(..., min_length=2)
    category: str = Field(..., min_length=2)
    unit: str = Field(..., min_length=1)
    barcode: Optional[str] = Field(default=None, max_length=80)
    shelf_life_days: Optional[int] = Field(default=None, gt=0)
    base_daily_demand: Optional[int] = Field(default=None, ge=0)
    unit_price: Optional[float] = Field(default=0, ge=0)

    @field_validator("barcode")
    @classmethod
    def normalize_barcode(cls, value):
        return value.strip() if value and value.strip() else None


class ProductResponse(BaseModel):
    product_id: str
    product_name: str
    category: str
    unit: str
    barcode: Optional[str] = None
    shelf_life_days: Optional[int] = None
    base_daily_demand: Optional[int] = None
    unit_price: Optional[float] = 0
