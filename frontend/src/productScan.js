function asText(value) {
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join(", ");
  return "";
}

function normalizeKey(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function flattenPayload(value, target = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return target;
  for (const [key, item] of Object.entries(value)) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      flattenPayload(item, target);
    } else {
      target[normalizeKey(key)] = item;
    }
  }
  return target;
}

function aliasValue(source, ...aliases) {
  for (const alias of aliases) {
    const value = asText(source[normalizeKey(alias)]);
    if (value) return value;
  }
  return "";
}

function toNonNegativeNumber(value) {
  if (value === undefined || value === null || value === "") return "";
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? String(number) : "";
}

function parseQuantity(value, positive = false) {
  const text = asText(value);
  if (!text) return "";
  const match = text.match(/^\s*(\d+(?:\.\d+)?)\s*(?:[a-zA-Z][a-zA-Z\s./_-]*)?\s*$/);
  if (!match) return "";
  const amount = Number(match[1]);
  return Number.isFinite(amount) && (positive ? amount > 0 : amount >= 0) ? match[1] : "";
}

function normalizeDate(value) {
  const text = asText(value);
  let year;
  let month;
  let day;
  let match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (match) {
    [, year, month, day] = match;
  } else if (/^\d{8}$/.test(text)) {
    year = text.slice(0, 4);
    month = text.slice(4, 6);
    day = text.slice(6, 8);
  } else {
    match = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (!match) return "";
    [, day, month, year] = match;
  }
  year = Number(year);
  month = Number(month);
  day = Number(day);
  if (year < 1000 || year > 9999) return "";
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
    : "";
}

function gs1Date(value) {
  if (!/^\d{6}$/.test(value)) return "";
  const yy = Number(value.slice(0, 2));
  const month = Number(value.slice(2, 4));
  const day = Number(value.slice(4, 6));
  const year = yy >= 85 ? 1900 + yy : 2000 + yy;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
    : "";
}

function parseGS1(raw) {
  const text = raw.replace(/[\u00a0]/g, "");
  if (text.includes("(")) {
    const fields = {};
    const matches = text.matchAll(/\((\d{2,4})\)([^()]*)/g);
    for (const match of matches) {
      fields[match[1]] = match[2].split(String.fromCharCode(29)).join("").trim();
    }
    return fields;
  }
  let data = text;
  const fields = {};
  const fixedLengths = { "01": 14, "11": 6, "17": 6 };
  let index = 0;
  while (index < data.length) {
    let ai = "";
    for (let length = 2; length <= 4; length += 1) {
      if (/^\d+$/.test(data.slice(index, index + length))) {
        ai = data.slice(index, index + length);
        if (["01", "10", "11", "17", "30", "37"].includes(ai)) break;
      }
    }
    if (!ai || index + ai.length > data.length) break;
    index += ai.length;
    const isFixed = Object.prototype.hasOwnProperty.call(fixedLengths, ai);
    let value = "";
    if (isFixed) {
      value = data.slice(index, index + fixedLengths[ai]);
      index += fixedLengths[ai];
    } else {
      const separatorIndex = data.indexOf("\u001d", index);
      value = separatorIndex >= 0 ? data.slice(index, separatorIndex) : data.slice(index);
      index = separatorIndex >= 0 ? separatorIndex + 1 : data.length;
    }
    fields[ai] = value;
  }
  return fields;
}

export function parseProductScan(rawValue) {
  const raw = String(rawValue ?? "").trim();
  let source = {};
  let structured = false;

  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      source = flattenPayload(parsed);
      structured = true;
    }
  } catch {
    const keyValues = {};
    for (const part of raw.split(/[\r\n\u2028\u2029;|]+/)) {
      const match = part.match(/^\s*([a-zA-Z][a-zA-Z0-9 _-]*)\s*[:=]\s*(.*?)\s*$/);
      if (match) keyValues[normalizeKey(match[1])] = match[2];
    }
    if (Object.keys(keyValues).length) {
      source = keyValues;
      structured = true;
    }
  }

  if (!structured) {
    try {
      const url = new URL(raw);
      const query = Object.fromEntries(url.searchParams.entries());
      if (Object.keys(query).length) {
        source = Object.fromEntries(Object.entries(query).map(([key, value]) => [normalizeKey(key), value]));
        structured = true;
      } else {
        const pathSegments = url.pathname.split("/").filter(Boolean);
        const barcode = pathSegments.find((segment) => /^\d{8,14}$/.test(segment)) || "";
        source = barcode
          ? { barcode }
          : {};
        structured = true;
      }
    } catch {
      // Use a non-URL scan as the barcode itself.
    }
  }

  const gs1 = parseGS1(raw);
  if (Object.keys(gs1).length) {
    source = {
      ...source,
      barcode: aliasValue(source, "barcode", "gtin", "ean", "upc") || gs1["01"] || source.barcode,
      batch_code: aliasValue(source, "batch_code", "batchCode", "lot_number", "lotNumber") || gs1["10"],
      manufacturing_date: aliasValue(source, "manufacturing_date", "manufacturingDate", "mfg_date") || gs1Date(gs1["11"] || ""),
      expiry_date: aliasValue(source, "expiry_date", "expiryDate", "exp_date") || gs1Date(gs1["17"] || ""),
      quantity_received: aliasValue(source, "quantity_received", "quantityReceived", "quantity") || gs1["30"] || gs1["37"] || "",
    };
  }

  const productId = aliasValue(source, "product_id", "productId", "id");
  const dailyDemand = toNonNegativeNumber(aliasValue(source, "base_daily_demand", "baseDailyDemand"));
  const shelfLife = toNonNegativeNumber(aliasValue(source, "shelf_life_days", "shelfLifeDays"));
  const rawQuantityReceived = aliasValue(source, "quantity_received", "quantityReceived", "received_quantity", "receivedQuantity", "received", "quantity");
  const rawQuantityRemaining = aliasValue(source, "quantity_remaining", "quantityRemaining", "remaining_quantity", "remaining");
  const rawManufacturingDate = aliasValue(source, "manufacturing_date", "manufacturingDate", "manufacture_date", "manufactureDate", "mfg_date", "mfg");
  const rawExpiryDate = aliasValue(source, "expiry_date", "expiryDate", "expiration_date", "expirationDate", "exp_date", "exp");
  const quantityReceived = parseQuantity(rawQuantityReceived, true);
  const quantityRemaining = parseQuantity(rawQuantityRemaining);
  const manufacturingDate = normalizeDate(rawManufacturingDate);
  const expiryDate = normalizeDate(rawExpiryDate);
  const scanWarnings = [];
  if (rawQuantityReceived && !quantityReceived) scanWarnings.push(`Invalid quantity received: "${rawQuantityReceived}".`);
  if (rawQuantityRemaining && !quantityRemaining) scanWarnings.push(`Invalid quantity remaining: "${rawQuantityRemaining}".`);
  if (rawManufacturingDate && !manufacturingDate) scanWarnings.push(`Invalid manufacturing date: "${rawManufacturingDate}". Use DD/MM/YYYY or YYYY-MM-DD.`);
  if (rawExpiryDate && !expiryDate) scanWarnings.push(`Invalid expiry date: "${rawExpiryDate}". Use DD/MM/YYYY or YYYY-MM-DD.`);
  const barcode = aliasValue(source, "barcode", "gtin", "ean", "upc")
    || (!structured && /^\d{8,14}$/.test(raw) ? raw : "");
  return {
    product_id: productId,
    product_name: aliasValue(source, "product_name", "productName", "name", "title"),
    category: aliasValue(source, "category", "categories"),
    barcode,
    unit: aliasValue(source, "unit", "stock_unit", "stockUnit"),
    shelf_life_days: shelfLife !== "" && Number.isInteger(Number(shelfLife)) && Number(shelfLife) > 0 ? shelfLife : "",
    unit_price: toNonNegativeNumber(aliasValue(source, "unit_price", "unitPrice", "unit_price_inr", "price")),
    base_daily_demand: dailyDemand,
    batch_code: aliasValue(source, "batch_code", "batchCode", "batch", "lot_number", "lotNumber", "lot"),
    quantity_received: quantityReceived,
    quantity_remaining: quantityRemaining,
    manufacturing_date: manufacturingDate,
    expiry_date: expiryDate,
    warnings: scanWarnings,
  };
}
