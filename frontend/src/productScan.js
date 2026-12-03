function asText(value) {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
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
    unit_price: toNonNegativeNumber(source.unit_price ?? source.price),
    base_daily_demand: dailyDemand !== "" && Number.isInteger(Number(dailyDemand)) ? dailyDemand : "",
  };
}
