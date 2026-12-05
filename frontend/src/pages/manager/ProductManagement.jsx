import { lazy, Suspense, useMemo, useState } from "react";
import {
  Barcode,
  Boxes,
  Check,
  ChevronDown,
  Pencil,
  Filter,
  Package,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { parseProductScan } from "../../productScan";
import "./ProductManagement.css";

const BarcodeScanner = lazy(() => import("../../components/BarcodeScanner"));

function normalise(value) {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function mergeScannedValue(current, incoming, label, conflicts) {
  if (incoming === undefined || incoming === null || String(incoming).trim() === "") return current;
  const currentText = String(current ?? "").trim();
  const incomingText = String(incoming).trim();
  if (currentText && normalise(currentText) !== normalise(incomingText)) {
    conflicts.push(label);
    return currentText;
  }
  return incomingText;
}

function productBarcode(product) {
  return product?.barcode ?? product?.barcode_number ?? product?.bar_code ?? "";
}

function productId(product) {
  return product?.product_id ?? product?.id;
}

function getErrorMessage(error) {
  const detail = error?.response?.data?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail.map((item) => item?.msg || "Invalid value").join("; ");
  }
  if (detail && typeof detail === "object") return JSON.stringify(detail);
  if (error?.response?.status === 404) return "Product endpoint was not found. Check the FastAPI route.";
  if (error?.response?.status === 405) return "This product action is not enabled by the backend yet.";
  return error?.message || "The request could not be completed. Please try again.";
}

function formatPrice(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? `₹${amount.toFixed(2)}` : "—";
}

function ProductForm({ initialProduct, onCancel, onSave, saving, error }) {
  const [values, setValues] = useState(() => ({
    product_name: initialProduct?.product_name ?? "",
    category: initialProduct?.category ?? "",
    barcode: productBarcode(initialProduct),
    unit: initialProduct?.unit ?? "",
    shelf_life_days: initialProduct?.shelf_life_days ?? "",
    unit_price: initialProduct?.unit_price ?? "",
    base_daily_demand: initialProduct?.base_daily_demand ?? "",
  }));
  const [scanFeedback, setScanFeedback] = useState("");
  const [lookingUpBarcode, setLookingUpBarcode] = useState(false);
  const [validationError, setValidationError] = useState("");

  function update(name, value) {
    setValues((current) => ({ ...current, [name]: value }));
  }

  async function handleScan(rawValue) {
    const scanned = parseProductScan(rawValue);
    let resolvedName = scanned.product_name || values.product_name;
    let resolvedCategory = scanned.category || values.category;
    const conflicts = [];
    const detectedFields = [
      scanned.product_name && "product name",
      scanned.category && "category",
      scanned.barcode && "barcode",
      scanned.unit && "stock unit",
      scanned.shelf_life_days && "shelf life",
      scanned.unit_price !== "" && "unit price",
      scanned.base_daily_demand !== "" && "base daily demand",
    ].filter(Boolean);
    setValidationError("");
    setScanFeedback("Scan detected. Reading product data…");
    const nextValues = {
      product_name: mergeScannedValue(values.product_name, scanned.product_name, "product name", conflicts),
      category: mergeScannedValue(values.category, scanned.category, "category", conflicts),
      barcode: mergeScannedValue(values.barcode, scanned.barcode, "barcode", conflicts),
      unit: mergeScannedValue(values.unit, scanned.unit, "stock unit", conflicts),
      shelf_life_days: mergeScannedValue(values.shelf_life_days, scanned.shelf_life_days, "shelf life", conflicts),
      unit_price: mergeScannedValue(values.unit_price, scanned.unit_price, "unit price", conflicts),
      base_daily_demand: mergeScannedValue(values.base_daily_demand, scanned.base_daily_demand, "base daily demand", conflicts),
    };
    resolvedName = nextValues.product_name;
    resolvedCategory = nextValues.category;
    setValues((current) => ({ ...current, ...nextValues }));

    let lookupMessage = "";
    const lookupPopulatedFields = [];
    if (/^\d{8,14}$/.test(scanned.barcode) && (!scanned.product_name || !scanned.category)) {
      setLookingUpBarcode(true);
      try {
        const response = await fetch(
          `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(scanned.barcode)}.json?fields=product_name,categories,categories_tags`,
          { signal: AbortSignal.timeout(8000) },
        );
        if (!response.ok) throw new Error(`Product catalogue returned HTTP ${response.status}.`);
        const result = await response.json();
        const item = result?.status === 1 ? result.product : null;
        const categoryTag = item?.categories_tags?.filter(Boolean).pop()?.split(":").pop()?.replace(/-/g, " ");
        const category = categoryTag || item?.categories?.split(",")[0]?.trim() || "";
        const productName = typeof item?.product_name === "string" ? item.product_name.trim() : "";
        if (item) {
          if (!values.product_name && productName) lookupPopulatedFields.push("product name");
          if (!values.category && category) lookupPopulatedFields.push("category");
          resolvedName = resolvedName || productName;
          resolvedCategory = resolvedCategory || category;
          setValues((current) => ({
            ...current,
            product_name: current.product_name || productName,
            category: current.category || category,
          }));
          lookupMessage = "Product catalogue details found.";
        } else {
          lookupMessage = "No catalogue details found for this code.";
        }
      } catch {
        lookupMessage = "Catalogue lookup unavailable; enter any missing details manually.";
      } finally {
        setLookingUpBarcode(false);
      }
    }

    const extractedFields = new Set([...detectedFields, ...lookupPopulatedFields]);
    const notExtracted = [
      "product name",
      "category",
      "barcode",
      "stock unit",
      "shelf life",
      "unit price",
      "base daily demand",
    ].filter((field) => !extractedFields.has(field));
    const missingRequired = [
      !resolvedName && "product name",
      !resolvedCategory && "category",
      !scanned.unit && !values.unit && "stock unit",
      !scanned.shelf_life_days && !values.shelf_life_days && "shelf life in days",
    ].filter(Boolean);
    const remaining = [
      notExtracted.length && ` Not present in the scan: ${notExtracted.join(", ")}.`,
      missingRequired.length && ` Enter the missing required ${missingRequired.join(", ")} manually.`,
      !missingRequired.length && " Check the details before saving.",
    ].filter(Boolean).join("");
    const scanSummary = detectedFields.length
      ? `Scan successful. Filled ${detectedFields.join(", ")}.`
      : "Code read, but no supported product details were found in it.";
    const conflictMessage = conflicts.length
      ? ` Kept your existing ${conflicts.join(", ")} where it conflicted with the scan.`
      : "";
    setScanFeedback(`${scanSummary} ${lookupMessage}${remaining}${conflictMessage}`);
    return {
      populatedFields: [
        ...detectedFields.filter((field) => !conflicts.includes(field)),
        ...lookupPopulatedFields,
      ],
    };
  }

  function submit(event) {
    event.preventDefault();
    const productName = values.product_name.trim();
    const category = values.category.trim();
    const unit = values.unit.trim();
    const shelfLife = values.shelf_life_days === "" ? null : Number(values.shelf_life_days);
    if (productName.length < 2 || category.length < 2 || !unit) {
      setValidationError("Enter a product name, category and stock unit before saving.");
      return;
    }
    if ((!initialProduct && (!Number.isInteger(shelfLife) || shelfLife < 1))
      || (shelfLife !== null && (!Number.isInteger(shelfLife) || shelfLife < 1))) {
      setValidationError("Enter a whole-number shelf life of at least 1 day.");
      return;
    }
    setValidationError("");
    onSave({
      product_name: productName,
      category,
      unit,
      shelf_life_days: shelfLife,
      unit_price: values.unit_price === "" ? 0 : Number(values.unit_price),
      base_daily_demand:
        values.base_daily_demand === "" ? null : Number(values.base_daily_demand),
      ...(values.barcode.trim() ? { barcode: values.barcode.trim() } : {}),
    });
  }

  return (
    <div className="pm-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <section className="pm-modal" role="dialog" aria-modal="true" aria-labelledby="pm-form-title">
        <div className="pm-modal-heading">
          <div className="pm-modal-icon"><Package size={20} /></div>
          <div>
            <span className="pm-eyebrow">PRODUCT CATALOGUE</span>
            <h3 id="pm-form-title">{initialProduct ? "Edit product" : "Register a product"}</h3>
            <p>Enter the reusable details for this product. Stock quantities are tracked separately in Batches and Inventory.</p>
          </div>
          <button type="button" className="pm-icon-button" onClick={onCancel} aria-label="Close form"><X size={19} /></button>
        </div>

        <form onSubmit={submit}>
          {!initialProduct && <Suspense fallback={<div className="scanner-loading" role="status">Loading camera scanner…</div>}><BarcodeScanner onScan={handleScan} /></Suspense>}
          {lookingUpBarcode && <p className="pm-scan-feedback" role="status">Looking up barcode details…</p>}
          {scanFeedback && <p className="pm-scan-feedback" role="status">{scanFeedback}</p>}
          <div className="pm-form-grid">
            <label className="pm-field pm-field-wide">
              <span>Product name <b>*</b></span>
              <input autoFocus required minLength={2} maxLength={120} value={values.product_name} onChange={(event) => update("product_name", event.target.value)} placeholder="e.g. Fresh Apples" />
            </label>
            <label className="pm-field">
              <span>Category <b>*</b></span>
              <input required minLength={2} maxLength={60} value={values.category} onChange={(event) => update("category", event.target.value)} placeholder="e.g. Fruits" />
            </label>
            <label className="pm-field">
              <span>Barcode</span>
              <input maxLength={80} value={values.barcode} onChange={(event) => update("barcode", event.target.value)} placeholder="Scan or enter barcode" />
              <small>Optional. A barcode must be unique when supplied.</small>
            </label>
            <label className="pm-field">
              <span>Shelf life (days) {!initialProduct && <b>*</b>}</span>
              <input required={!initialProduct} type="number" min="1" step="1" value={values.shelf_life_days} onChange={(event) => update("shelf_life_days", event.target.value)} placeholder={initialProduct ? "Not recorded" : "e.g. 7"} />
              <small>Enter the product's maximum shelf life from its manufacturing date.</small>
            </label>
            <label className="pm-field">
              <span>Stock unit <b>*</b></span>
              <input required maxLength={30} value={values.unit} onChange={(event) => update("unit", event.target.value)} placeholder="e.g. kg, pieces, litre" />
            </label>
            <label className="pm-field">
              <span>Unit price (₹)</span>
              <input type="number" min="0" step="0.01" value={values.unit_price} onChange={(event) => update("unit_price", event.target.value)} placeholder="0.00" />
            </label>
            <label className="pm-field">
              <span>Base daily demand</span>
              <input type="number" min="0" step="0.01" value={values.base_daily_demand} onChange={(event) => update("base_daily_demand", event.target.value)} placeholder="Optional" />
              <small>Used as a starting point for demand forecasting.</small>
            </label>
          </div>

          {(validationError || error) && <div className="pm-form-error" role="alert">{validationError || error}</div>}
          <div className="pm-modal-actions">
            <button type="button" className="pm-button pm-button-light" onClick={onCancel} disabled={saving}>Cancel</button>
            <button type="submit" className="pm-button pm-button-primary" disabled={saving}>
              {saving ? "Saving…" : <><Check size={16} /> {initialProduct ? "Save changes" : "Register product"}</>}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function DeleteConfirmation({ product, onCancel, onConfirm, saving, error }) {
  return (
    <div className="pm-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <section className="pm-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="pm-delete-title">
        <div className="pm-delete-icon"><Trash2 size={22} /></div>
        <h3 id="pm-delete-title">Delete this product?</h3>
        <p><strong>{product?.product_name}</strong> will be removed from the product catalogue. This action may be blocked if batches or inventory still reference it.</p>
        {error && <div className="pm-form-error" role="alert">{error}</div>}
        <div className="pm-modal-actions">
          <button className="pm-button pm-button-light" type="button" onClick={onCancel} disabled={saving}>Cancel</button>
          <button className="pm-button pm-button-danger" type="button" onClick={onConfirm} disabled={saving}>{saving ? "Deleting…" : "Delete product"}</button>
        </div>
      </section>
    </div>
  );
}

export default function ProductManagement({ products = [], dataLoading = false, onCreate, onUpdate, onDelete }) {
  const safeProducts = Array.isArray(products) ? products : [];
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [formMode, setFormMode] = useState(null);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [actionNotice, setActionNotice] = useState("");

  const categories = useMemo(() => [...new Set(safeProducts.map((item) => String(item.category ?? "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [safeProducts]);
  const filteredProducts = useMemo(() => {
    const query = normalise(search);
    return safeProducts.filter((product) => {
      const searchText = [product.product_id, product.product_name, product.category, productBarcode(product), product.unit].map((value) => normalise(value)).join(" ");
      const matchesSearch = !query || searchText.includes(query);
      const matchesCategory = categoryFilter === "all" || product.category === categoryFilter;
      return matchesSearch && matchesCategory;
    });
  }, [safeProducts, search, categoryFilter]);

  const barcodeCount = safeProducts.filter((item) => normalise(productBarcode(item))).length;
  const categoryCount = categories.length;

  function openCreate() {
    setSelectedProduct(null);
    setFormError("");
    setFormMode("create");
  }

  function openEdit(product) {
    setSelectedProduct(product);
    setFormError("");
    setFormMode("edit");
  }

  function closeForm() {
    if (saving) return;
    setFormMode(null);
    setSelectedProduct(null);
    setFormError("");
  }

  async function saveProduct(payload) {
    const currentId = formMode === "edit" ? String(productId(selectedProduct)) : "";
    const payloadBarcode = normalise(payload.barcode);
    const duplicate = safeProducts.find((product) => {
      if (formMode === "edit" && String(productId(product)) === currentId) return false;
      const existingBarcode = normalise(productBarcode(product));
      const sameBarcode = payloadBarcode && existingBarcode === payloadBarcode;
      const sameProductDetails =
        normalise(product.product_name) === normalise(payload.product_name) &&
        normalise(product.category) === normalise(payload.category) &&
        normalise(product.unit) === normalise(payload.unit);
      return sameBarcode || sameProductDetails;
    });

    if (duplicate) {
      setFormError(payloadBarcode && normalise(productBarcode(duplicate)) === payloadBarcode
        ? "A product with this barcode is already registered."
        : "A product with the same name, category and unit already exists.");
      return;
    }

    setSaving(true);
    setFormError("");
    setActionNotice("");
    try {
      if (formMode === "edit") {
        await onUpdate(productId(selectedProduct), payload);
        setActionNotice("Product details updated.");
      } else {
        await onCreate(payload);
        setActionNotice("Product registered successfully.");
      }
      setFormMode(null);
      setSelectedProduct(null);
    } catch (error) {
      setFormError(getErrorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setSaving(true);
    setFormError("");
    try {
      await onDelete(productId(deleteTarget));
      setDeleteTarget(null);
      setActionNotice("Product deleted.");
    } catch (error) {
      setFormError(getErrorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="product-management">
      <section className="pm-page-heading">
        <div>
          <span className="pm-eyebrow">MANAGER WORKSPACE / CATALOGUE</span>
          <h2>Product management</h2>
          <p>Maintain reusable product details and shelf life. Track stock quantities and actual expiry dates per batch.</p>
        </div>
        <button type="button" className="pm-button pm-button-primary pm-add-button" onClick={openCreate}><Plus size={17} /> Add product</button>
      </section>

      <section className="pm-stats-grid" aria-label="Product summary">
        <article className="pm-stat-card"><span className="pm-stat-icon green"><Package size={19} /></span><div><small>Total products</small><strong>{dataLoading ? "—" : safeProducts.length.toLocaleString("en-IN")}</strong><span>Registered catalogue items</span></div></article>
        <article className="pm-stat-card"><span className="pm-stat-icon blue"><Boxes size={19} /></span><div><small>Categories</small><strong>{dataLoading ? "—" : categoryCount.toLocaleString("en-IN")}</strong><span>Distinct product categories</span></div></article>
        <article className="pm-stat-card"><span className="pm-stat-icon purple"><Barcode size={19} /></span><div><small>Barcodes assigned</small><strong>{dataLoading ? "—" : barcodeCount.toLocaleString("en-IN")}</strong><span>Products with a barcode value</span></div></article>
      </section>

      <section className="pm-catalogue panel">
        <div className="pm-catalogue-heading">
          <div><h3>Product catalogue</h3><p>Search by product, category, barcode or stock unit.</p></div>
          <span className="pm-results-count">{dataLoading ? "Loading catalogue…" : `${filteredProducts.length} of ${safeProducts.length} products`}</span>
        </div>
        <div className="pm-filters">
          <label className="pm-search search-box"><Search size={17} /><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search products…" aria-label="Search products" /></label>
          <label className="pm-category-filter"><Filter size={16} /><select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)} aria-label="Filter by category"><option value="all">All categories</option>{categories.map((category) => <option key={category} value={category}>{category}</option>)}</select><ChevronDown size={15} /></label>
        </div>

        {filteredProducts.length > 0 ? (
          <>
            <div className="pm-desktop-table table-wrap">
              <table>
                <thead><tr><th>Product</th><th>Barcode</th><th>Stock unit</th><th>Shelf life</th><th>Unit price</th><th>Daily demand</th><th className="pm-actions-heading">Actions</th></tr></thead>
                <tbody>{filteredProducts.map((product, index) => (
                  <tr key={productId(product) ?? `${product.product_name}-${index}`}>
                    <td><div className="pm-product-cell"><span className="pm-product-avatar"><Package size={17} /></span><span><strong>{product.product_name || "Unnamed product"}</strong><small>{product.category || "Uncategorised"} · ID {productId(product) ?? "—"}</small></span></div></td>
                    <td>{productBarcode(product) ? <span className="pm-barcode-value"><Barcode size={14} /> {productBarcode(product)}</span> : <span className="pm-muted">Not assigned</span>}</td>
                    <td><span className="pm-unit-pill">{product.unit || "—"}</span></td>
                    <td>{product.shelf_life_days ? `${product.shelf_life_days} days` : <span className="pm-muted">Not recorded</span>}</td>
                    <td><strong className="pm-price">{formatPrice(product.unit_price)}</strong></td>
                    <td>{product.base_daily_demand ?? "—"}</td>
                    <td><div className="pm-row-actions"><button type="button" className="pm-row-button" onClick={() => openEdit(product)} aria-label={`Edit ${product.product_name}`} title="Edit product"><Pencil size={16} /></button><button type="button" className="pm-row-button danger" onClick={() => { setFormError(""); setDeleteTarget(product); }} aria-label={`Delete ${product.product_name}`} title="Delete product"><Trash2 size={16} /></button></div></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <div className="pm-mobile-list">
              {filteredProducts.map((product, index) => (
                <article className="pm-mobile-card" key={productId(product) ?? `${product.product_name}-${index}`}>
                  <div className="pm-mobile-card-heading"><span className="pm-product-avatar"><Package size={17} /></span><div><strong>{product.product_name || "Unnamed product"}</strong><small>{product.category || "Uncategorised"}</small></div><span className="pm-price">{formatPrice(product.unit_price)}</span></div>
                  <div className="pm-mobile-details"><span><small>Barcode</small><strong>{productBarcode(product) || "Not assigned"}</strong></span><span><small>Stock unit</small><strong>{product.unit || "—"}</strong></span><span><small>Shelf life</small><strong>{product.shelf_life_days ? `${product.shelf_life_days} days` : "Not recorded"}</strong></span><span><small>Daily demand</small><strong>{product.base_daily_demand ?? "—"}</strong></span></div>
                  <div className="pm-mobile-actions"><button type="button" className="pm-button pm-button-light" onClick={() => openEdit(product)}><Pencil size={15} /> Edit</button><button type="button" className="pm-button pm-button-danger-light" onClick={() => { setFormError(""); setDeleteTarget(product); }}><Trash2 size={15} /> Delete</button></div>
                </article>
              ))}
            </div>
          </>
        ) : dataLoading ? (
          <div className="pm-empty-state pm-loading-state"><span className="pm-loading-spinner" /><strong>Loading product catalogue</strong><p>Product records are being retrieved. You can continue using the Manager menu.</p></div>
        ) : (
          <div className="pm-empty-state"><span><Package size={25} /></span><strong>{safeProducts.length === 0 ? "No products registered yet" : "No matching products"}</strong><p>{safeProducts.length === 0 ? "Register your first product to start building the store catalogue." : "Try another search term or category filter."}</p>{safeProducts.length === 0 ? <button type="button" className="pm-button pm-button-primary" onClick={openCreate}><Plus size={16} /> Register first product</button> : <button type="button" className="pm-button pm-button-light" onClick={() => { setSearch(""); setCategoryFilter("all"); }}>Clear filters</button>}</div>
        )}
      </section>

      <div className="pm-help-note"><Barcode size={17} /><p><strong>Product vs. batch:</strong> Register a product once. Each time new stock arrives, create a separate batch with its received quantity, manufacturing date and expiry date.</p></div>
      {actionNotice && <div className="pm-inline-success" role="status"><Check size={15} /> {actionNotice}<button type="button" onClick={() => setActionNotice("")} aria-label="Dismiss message"><X size={15} /></button></div>}

      {formMode && <ProductForm key={`${formMode}-${productId(selectedProduct) ?? "new"}`} initialProduct={selectedProduct} onCancel={closeForm} onSave={saveProduct} saving={saving} error={formError} />}
      {deleteTarget && <DeleteConfirmation product={deleteTarget} onCancel={() => !saving && setDeleteTarget(null)} onConfirm={confirmDelete} saving={saving} error={formError} />}
    </div>
  );
}
