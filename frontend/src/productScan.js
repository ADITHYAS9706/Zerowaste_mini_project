function asText(value) {
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join(", ");
  return "";
}

function firstValue(source, ...keys) {
  for (const key of keys) {
    const value = asText(source[key]);
    if (value) return value;
  }
  return "";
}

function toNonNegativeNumber(value) {
  if (value === undefined || value === null || value === "") return "";
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? String(number) : "";
}

export function parseProductScan(rawValue) {
  const raw = String(rawValue ?? "").trim();
  let source = {};
  let structured = false;

  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      source = parsed;
      let payload = parsed;
      for (let depth = 0; depth < 3; depth += 1) {
        const nested = ["product", "data", "item"]
          .map((key) => payload[key])
          .find((value) => value && typeof value === "object" && !Array.isArray(value));
        if (!nested) break;
        source = { ...source, ...nested };
        payload = nested;
      }
      structured = true;
    }
  } catch {
    // A regular barcode is not JSON.
  }

  if (!structured) {
    try {
      const url = new URL(raw);
      const query = Object.fromEntries(url.searchParams.entries());
      if (Object.keys(query).length) {
        source = query;
        structured = true;
      } else {
        const pathSegments = url.pathname.split("/").filter(Boolean);
        const barcode = pathSegments.find((segment) => /^\d{8,14}$/.test(segment)) || "";
        source = barcode
          ? { barcode }
          : { product_id: pathSegments.pop() || "" };
        structured = true;
      }
    } catch {
      // Use a non-URL scan as the barcode itself.
    }
  }

  const productId = firstValue(source, "product_id", "productId", "id");
  const dailyDemand = toNonNegativeNumber(source.base_daily_demand ?? source.baseDailyDemand);
  const shelfLife = toNonNegativeNumber(source.shelf_life_days ?? source.shelfLifeDays);
  return {
    product_id: productId,
    product_name: firstValue(source, "product_name", "productName", "name", "title"),
    category: firstValue(source, "category", "categories"),
    barcode: firstValue(source, "barcode", "gtin", "ean", "upc") || (!structured ? raw : ""),
    unit: firstValue(source, "unit", "stock_unit", "stockUnit"),
    shelf_life_days: shelfLife !== "" && Number.isInteger(Number(shelfLife)) && Number(shelfLife) > 0 ? shelfLife : "",
    unit_price: toNonNegativeNumber(source.unit_price ?? source.unit_price_inr ?? source.price),
    base_daily_demand: dailyDemand,
    batch_code: firstValue(source, "batch_code", "batchCode", "lot_code", "lotCode"),
    quantity_received: toNonNegativeNumber(source.quantity_received ?? source.quantityReceived),
    quantity_remaining: toNonNegativeNumber(source.quantity_remaining ?? source.quantityRemaining),
    manufacturing_date: firstValue(source, "manufacturing_date", "manufacturingDate", "mfg_date"),
    expiry_date: firstValue(source, "expiry_date", "expiryDate"),
  };
}
