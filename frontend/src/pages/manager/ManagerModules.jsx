import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bell,
  ArrowLeftRight,
  BrainCircuit,
  CalendarClock,
  CheckCircle2,
  CircleDollarSign,
  ClipboardList,
  LogOut,
  Package,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Settings,
  ShoppingCart,
  Store,
  Users,
  XCircle,
} from "lucide-react";
import ThemePreferenceControl from "../../components/ThemePreferenceControl";
import RedistributionManagementPage from "./RedistributionManagement";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  createBulkSale,
  createStaff,
  decideCommunityRequest,
  getCommunityOffers,
  getCommunityRequest,
  getCommunityRequests,
  getExpiry,
  getForecast,
  getSales,
  discoverStores,
  geocodeStoreAddress,
  getStoreRoute,
  getStaff,
  getTransferRequests,
  publishCommunityOffer,
  requestCommunityOffer,
  updateStaffStatus,
  updateStore,
  updateTransferStatus,
  reverseGeocodeStoreLocation,
  getCommunityNotifications,
  markCommunityNotificationRead,
  getCommunityFeed,
  getCommunityMessages,
  sendCommunityMessage,
  updateCommunityOffer,
  confirmCommunityAgreement,
} from "../../services/api";
import { logout } from "../../services/auth";
import StoreMap from "../../components/StoreMap";
import BarcodeScanner from "../../components/BarcodeScanner";
import { parseProductScan } from "../../productScan";
import "./ManagerModules.css";

const currency = (value) => `₹${(Number(value) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const receiptCurrency = (value) => new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
}).format(Number(value) || 0);
const number = (value) => (Number(value) || 0).toLocaleString("en-IN");
const dateLabel = (value) => {
  if (!value) return "—";
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};
const dateTimeLabel = (value) => value
  ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })
  : "—";
const errorText = (error) => error?.response?.data?.detail || error?.message || "The request could not be completed.";

function salesErrorText(error) {
  const status = error?.response?.status;
  const detail = error?.response?.data?.detail;
  if (import.meta.env.DEV) console.error("Sales request failed.", error);
  if (status === 401) return "Invalid or expired session. Please log in again.";
  if (!error?.response) return "Unable to connect to the server. Check your connection and try again.";
  if (status === 404) return "Product not found. Refresh the product list and try again.";
  if (status === 409) return detail || "Insufficient available stock. Refresh inventory and try again.";
  if (status === 422) return typeof detail === "string" ? detail : "Quantity or selling price is invalid.";
  if (status >= 500) return "Database transaction failed. No sale should be recorded; refresh sales history before retrying.";
  return detail || "Unable to record the sale.";
}

function getLocalDateKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function getStoreAddress(store) {
  if (!store) return "";
  const address = String(store.address ?? "").trim();
  const addressLower = address.toLowerCase();
  const locality = [store.city, store.state, store.postal_code]
    .map((part) => String(part ?? "").trim())
    .filter((part) => part && !addressLower.includes(part.toLowerCase()));
  return [address, locality.join(", ")].filter(Boolean).join(", ");
}

function getCurrentProfileName() {
  try {
    const profile = JSON.parse(localStorage.getItem("zerowastenet_profile") || "null");
    return typeof profile?.full_name === "string" ? profile.full_name.trim() : "";
  } catch {
    return "";
  }
}

function receiptSaleData(sale, stores, products, recordedBy = "") {
  const store = stores.find((item) => String(item.store_id) === String(sale.store_id));
  const product = products.find((item) => String(item.product_id) === String(sale.product_id));
  return {
    ...sale,
    store_name: sale.store_name || store?.store_name || "",
    store_address: sale.store_address || getStoreAddress(store),
    store_phone: sale.store_phone || store?.phone || "",
    owner_name: sale.owner_name || store?.owner_name || "",
    product_name: sale.product_name || product?.product_name || "",
    unit: sale.unit || product?.unit || "",
    barcode: sale.barcode || product?.barcode || "",
    recorded_by: sale.recorded_by || recordedBy,
  };
}

function receiptCacheKey(storeId) {
  return `zerowastenet_sales_receipts_${storeId}`;
}

function saveReceiptCache(receipt) {
  const key = receiptCacheKey(receipt.store_id);
  const cached = JSON.parse(localStorage.getItem(key) || "[]");
  const updated = [
    receipt,
    ...cached.filter((item) => String(item.sale_id) !== String(receipt.sale_id)),
  ].slice(0, 50);
  localStorage.setItem(key, JSON.stringify(updated));
}

function getCachedReceipt(sale) {
  try {
    const cached = JSON.parse(localStorage.getItem(receiptCacheKey(sale.store_id)) || "[]");
    return cached.find((receipt) =>
      receipt.items?.some((item) => String(item.sale_id) === String(sale.sale_id)),
    ) || null;
  } catch (error) {
    if (import.meta.env.DEV) console.warn("Unable to read the saved receipt cache.", error);
    return null;
  }
}

function groupSalesHistory(sales) {
  const grouped = new Map();
  for (const sale of sales) {
    const cachedReceipt = getCachedReceipt(sale);
    const key = cachedReceipt
      ? `receipt:${sale.store_id}:${cachedReceipt.sale_id}`
      : sale.created_at
        ? `transaction:${sale.store_id}:${sale.created_at}`
        : `sale:${sale.sale_id}`;
    const group = grouped.get(key) || { rows: [], cachedReceipt };
    group.rows.push(sale);
    grouped.set(key, group);
  }

  return Array.from(grouped.values(), ({ rows, cachedReceipt }) => {
    const items = cachedReceipt?.items || rows.map((row) => ({
      ...row,
      total_amount: Number(row.total_amount ?? Number(row.quantity_sold || 0) * Number(row.selling_price || 0)),
    }));
    const first = rows[0];
    const grandTotal = cachedReceipt?.grand_total
      ?? items.reduce((sum, item) => sum + Number(item.total_amount || 0), 0);
    const receipt = cachedReceipt || {
      ...first,
      sale_id: first.sale_id,
      grand_total: grandTotal,
      items,
    };
    return {
      ...first,
      sale_id: receipt.sale_id,
      product_name: items.map((item) => item.product_name || item.product_id).join(", "),
      quantity_sold: items.length > 1 ? null : items[0]?.quantity_sold,
      selling_price: items.length > 1 ? null : items[0]?.selling_price,
      total_amount: grandTotal,
      receipt,
    };
  });
}

function receiptDateLabel(sale) {
  if (sale.created_at) {
    const date = new Date(sale.created_at);
    if (!Number.isNaN(date.getTime())) {
      return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
    }
  }
  return dateLabel(sale.sale_date);
}

function receiptTimeLabel(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

function useMessage() {
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  function clear() { setMessage(""); setError(""); }
  return { message, error, setMessage, setError, clear };
}

function PageHeading({ eyebrow, title, description, action, icon: Icon = Package }) {
  return (
    <header className="mm-heading">
      <div className="mm-heading-icon"><Icon size={22} /></div>
      <div className="mm-heading-copy">
        <span className="mm-eyebrow">{eyebrow || "MANAGER WORKSPACE"}</span>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      {action && <div className="mm-heading-action">{action}</div>}
    </header>
  );
}

function StatCard({ label, value, note, icon: Icon = Package, tone = "green" }) {
  return (
    <article className="mm-stat-card">
      <span className={`mm-stat-icon ${tone}`}><Icon size={19} /></span>
      <div><small>{label}</small><strong>{value}</strong><span>{note}</span></div>
    </article>
  );
}

function Notice({ message, error, onDismiss }) {
  if (!message && !error) return null;
  return <div className={`mm-notice ${error ? "is-error" : "is-success"}`} role={error ? "alert" : "status"}>
    <span>{error || message}</span><button type="button" onClick={onDismiss} aria-label="Dismiss">×</button>
  </div>;
}

function LoadingLine({ text = "Loading records…" }) {
  return <div className="mm-loading"><span className="mm-spinner" />{text}</div>;
}

function EmptyState({ title = "No records found", detail = "Records will appear here when data is available." }) {
  return <div className="mm-empty"><ClipboardList size={25} /><strong>{title}</strong><span>{detail}</span></div>;
}

function DataTable({ columns, rows, emptyTitle, emptyDetail }) {
  if (!rows.length) return <EmptyState title={emptyTitle} detail={emptyDetail} />;
  return <div className="mm-table-wrap"><table className="mm-table">
    <thead><tr>{columns.map((column) => <th key={column.key}>{column.label}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={row.id ?? row.sale_id ?? row.batch_id ?? row.offer_id ?? row.request_id ?? row.transfer_id ?? row.user_id ?? `${index}`}>
      {columns.map((column) => <td key={column.key} data-label={column.label}>{column.render ? column.render(row) : (row[column.key] ?? "—")}</td>)}
    </tr>)}</tbody>
  </table></div>;
}

function StatusTag({ status, children }) {
  const value = String(status || "unknown").toLowerCase().replaceAll(" ", "-");
  return <span className={`mm-status ${value}`}>{children || status || "Unknown"}</span>;
}

function communityRequestStatusLabel(request) {
  if (request.status === "cancelled" || request.transfer_status === "cancelled") return "Cancelled";
  if (request.status === "completed" || ["received", "completed"].includes(request.transfer_status)) return "Received";
  if (request.transfer_status === "in_transit") return "Dispatched";
  if (request.agreement_status === "proposed") return "Waiting for confirmation";
  if (request.status === "accepted") return "Accepted";
  if (request.status === "rejected") return "Declined";
  return "Pending";
}

function SaleReceipt({ sale, onClose }) {
  const items = Array.isArray(sale.items) && sale.items.length ? sale.items : [sale];
  const amount = Number(sale.grand_total ?? sale.total_amount);
  const [printError, setPrintError] = useState("");
  const receiptRef = useRef(null);

  function printReceipt() {
    if (!sale.sale_id || !items.length || items.some((item) => !item.product_id || item.quantity_sold === undefined || item.selling_price === undefined)) {
      setPrintError("Receipt data could not be loaded. Refresh sales history and open the saved receipt again.");
      return;
    }
    if (typeof window.open !== "function") {
      setPrintError("Unable to open the print dialog in this browser.");
      return;
    }
    setPrintError("");
    try {
      const printWindow = window.open("", "_blank", "width=800,height=700");
      if (!printWindow) {
        setPrintError("The receipt print window was blocked. Allow pop-ups for this site and try again.");
        return;
      }
      const stylesheets = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
        .map((link) => `<link rel="stylesheet" href="${link.href}">`)
        .join("");
      const receiptMarkup = receiptRef.current.outerHTML;
      let printed = false;
      const printWhenReady = () => {
        if (printed || printWindow.closed) return;
        printed = true;
        printWindow.requestAnimationFrame(() => {
          try {
            if (typeof printWindow.print !== "function") throw new Error("Print is unavailable");
            printWindow.focus();
            printWindow.print();
          } catch (error) {
            if (import.meta.env.DEV) console.error("Unable to open receipt print dialog.", error);
            setPrintError("Unable to open the print dialog. Check your browser's print settings and try again.");
            printWindow.close();
          }
        });
      };
      printWindow.onload = printWhenReady;
      printWindow.document.open();
      printWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Receipt ${sale.sale_id}</title>${stylesheets}<style>@media print { @page { margin: 5mm; } body { margin: 0; background: #fff; } .mm-receipt-backdrop { position: static !important; display: block !important; padding: 0 !important; background: #fff !important; } .mm-receipt { margin: 0 auto !important; box-shadow: none !important; } .mm-receipt-actions, .mm-receipt-close { display: none !important; } }</style></head><body>${receiptMarkup}</body></html>`);
      printWindow.document.close();
    } catch (error) {
      if (import.meta.env.DEV) console.error("Unable to print receipt.", error);
      setPrintError("Unable to open the print dialog. Check your browser's print settings and try again.");
    }
  }

  return <div className="mm-receipt-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section ref={receiptRef} className="mm-receipt" role="dialog" aria-modal="true" aria-labelledby="mm-receipt-title">
      <header className="mm-receipt-header">
        <span className="mm-receipt-brand">ZERO WASTENET</span>
        <h2 id="mm-receipt-title">{sale.store_name || "Store receipt"}</h2>
        {sale.owner_name && <p>Owner: {sale.owner_name}</p>}
        {sale.store_address && <address>{sale.store_address}</address>}
        {sale.store_phone && <p>Phone: {sale.store_phone}</p>}
        <button type="button" className="mm-close mm-receipt-close" onClick={onClose} aria-label="Close receipt">×</button>
      </header>
      <section className="mm-receipt-meta" aria-label="Receipt details">
        <div><span>Receipt number</span><strong>#{sale.sale_id}</strong></div>
        <div><span>Date</span><strong>{receiptDateLabel(sale)}</strong></div>
        {sale.created_at && <div><span>Time</span><strong>{receiptTimeLabel(sale.created_at)}</strong></div>}
        <div><span>Store ID</span><strong>{sale.store_id || "—"}</strong></div>
        {sale.recorded_by && <div><span>Recorded by</span><strong>{sale.recorded_by}</strong></div>}
      </section>
      <table className="mm-receipt-items">
        <thead><tr><th>Sl.</th><th>Product</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr></thead>
        <tbody>{items.map((item, index) => (
          <tr key={item.sale_id || item.product_id || index}>
            <td>{index + 1}</td>
            <td><strong>{item.product_name || item.product_id}</strong><small>ID {item.product_id}</small></td>
            <td>{number(item.quantity_sold)}{item.unit ? ` ${item.unit}` : ""}</td>
            <td>{receiptCurrency(item.selling_price)}</td>
            <td>{receiptCurrency(item.total_amount ?? Number(item.quantity_sold) * Number(item.selling_price))}</td>
          </tr>
        ))}</tbody>
      </table>
      <section className="mm-receipt-summary" aria-label="Bill summary">
        <div><span>Subtotal</span><strong>{receiptCurrency(amount)}</strong></div>
        <div className="grand-total"><span>Grand total</span><strong>{receiptCurrency(amount)}</strong></div>
      </section>
      <p className="mm-receipt-thanks">Thank you for your purchase!</p>
      {printError && <p className="mm-notice is-error" role="alert">{printError}</p>}
      <div className="mm-receipt-actions">
        <button type="button" className="mm-button light" onClick={onClose}>Close</button>
        <button type="button" className="mm-button primary" onClick={printReceipt}><Printer size={15} /> Print receipt</button>
      </div>
    </section>
  </div>;
}

// ------------------------------ SALES ------------------------------
export function SalesManagement({ products = [], stores = [], batches = [], onRefresh = () => {} }) {
  const [sales, setSales] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [receipt, setReceipt] = useState(null);
  const [cart, setCart] = useState([]);
  const [manualBarcode, setManualBarcode] = useState("");
  const [scanError, setScanError] = useState("");
  const productSelectRef = useRef(null);
  const savingRef = useRef(false);
  const notice = useMessage();
  const recordedBy = useMemo(() => getCurrentProfileName(), []);
  const today = getLocalDateKey();
  const selectedStoreId = stores[0]?.store_id || "";

  async function load() {
    setLoading(true); notice.clear();
    try { const response = await getSales(); setSales(Array.isArray(response.data) ? response.data : []); }
    catch (error) { notice.setError(salesErrorText(error)); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  const saleableStock = useMemo(() => {
    const stock = new Map();
    batches.forEach((batch) => {
      const expiry = String(batch.expiry_date ?? "").slice(0, 10);
      const quantityAvailable = Number(batch.quantity_remaining ?? 0);
      if (String(batch.store_id) !== String(selectedStoreId)
        || !batch.product_id
        || !/^\d{4}-\d{2}-\d{2}$/.test(expiry)
        || expiry < today
        || !Number.isFinite(quantityAvailable)
        || quantityAvailable <= 0) return;
      const productId = String(batch.product_id);
      stock.set(productId, (stock.get(productId) || 0) + quantityAvailable);
    });
    return stock;
  }, [batches, selectedStoreId, today]);
  const availableProducts = useMemo(
    () => products.filter((product) => saleableStock.get(String(product.product_id)) > 0),
    [products, saleableStock],
  );
  const cartRows = useMemo(() => cart.map((line) => {
    const product = availableProducts.find((item) => String(item.product_id) === String(line.product_id));
    const quantity = Number(line.quantity);
    const price = product?.unit_price === null || product?.unit_price === undefined || product?.unit_price === ""
      ? Number.NaN
      : Number(product.unit_price);
    return {
      ...line,
      product,
      quantity,
      price,
      subtotal: Number.isFinite(quantity) && quantity > 0 && Number.isFinite(price) ? quantity * price : 0,
    };
  }), [cart, availableProducts]);
  const grandTotal = cartRows.reduce((sum, line) => sum + line.subtotal, 0);

  const historySales = useMemo(() => groupSalesHistory(sales), [sales]);
  const filteredSales = useMemo(() => {
    const query = search.trim().toLowerCase();
    return historySales.filter((sale) => !query || [
      sale.sale_id,
      sale.product_name,
      sale.store_name,
      sale.store_id,
      ...(sale.receipt?.items || []).flatMap((item) => [item.product_name, item.product_id]),
    ].some((value) => String(value ?? "").toLowerCase().includes(query)));
  }, [historySales, search]);
  const revenue = sales.reduce((sum, sale) => sum + Number(sale.total_amount ?? Number(sale.quantity_sold || 0) * Number(sale.selling_price || 0)), 0);
  const units = sales.reduce((sum, sale) => sum + Number(sale.quantity_sold || 0), 0);

  function addProduct(productId) {
    if (!availableProducts.some((product) => String(product.product_id) === String(productId))) {
      setScanError("Product not registered or has no unexpired stock.");
      return false;
    }
    setScanError("");
    setCart((current) => {
      const existing = current.find((line) => String(line.product_id) === String(productId));
      if (existing) {
        return current.map((line) => String(line.product_id) === String(productId)
          ? { ...line, quantity: String(Number(line.quantity || 0) + 1) }
          : line);
      }
      return [...current, { key: `${productId}-${Date.now()}`, product_id: productId, quantity: "1" }];
    });
    return true;
  }

  function handleProductScan(rawValue) {
    const scanned = parseProductScan(rawValue);
    const raw = String(rawValue ?? "").trim();
    const normalizeReference = (value) => String(value ?? "").trim().toLocaleLowerCase();
    const directMatches = products.filter((item) => {
      const id = String(item.product_id ?? "");
      const barcode = String(item.barcode ?? item.barcode_number ?? "");
      return (scanned.product_id && normalizeReference(id) === normalizeReference(scanned.product_id))
        || (scanned.barcode && barcode && normalizeReference(barcode) === normalizeReference(scanned.barcode))
        || normalizeReference(id) === normalizeReference(raw)
        || normalizeReference(barcode) === normalizeReference(raw);
    });
    const nameReference = scanned.product_name || raw;
    const nameMatches = directMatches.length
      ? []
      : products.filter((item) => normalizeReference(item.product_name) === normalizeReference(nameReference));
    const matches = directMatches.length ? directMatches : nameMatches;
    if (matches.length > 1) {
      const message = "More than one registered product matches this name. Select the correct product manually.";
      setScanError(message);
      throw new Error(message);
    }
    const product = matches[0];
    if (!product) {
      const message = "Product not registered. Please add it in Product Management.";
      setScanError(message);
      throw new Error(message);
    }
    if (!availableProducts.some((item) => String(item.product_id) === String(product.product_id))) {
      const message = `${product.product_name} is registered, but has no unexpired stock available for sale.`;
      setScanError(message);
      throw new Error(message);
    }
    addProduct(product.product_id);
    setManualBarcode("");
    return { populatedFields: ["product"] };
  }

  function submitManualBarcode(event) {
    event.preventDefault();
    if (!manualBarcode.trim()) return;
    try {
      handleProductScan(manualBarcode);
    } catch (error) {
      setScanError(error?.message || "Unable to find a registered product.");
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (savingRef.current) return;
    notice.clear();
    if (!selectedStoreId) {
      notice.setError("No authenticated store profile is available.");
      return;
    }
    if (!cartRows.length) {
      notice.setError("Add at least one product to the sale.");
      return;
    }
    for (const line of cartRows) {
      if (!line.product) {
        notice.setError("A selected product is no longer available.");
        return;
      }
      if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
        notice.setError("Every quantity must be a whole number greater than zero.");
        return;
      }
      if (!Number.isFinite(line.price) || line.price < 0) {
        notice.setError(`${line.product.product_name} has no valid stored selling price.`);
        return;
      }
      if (line.quantity > Number(saleableStock.get(String(line.product_id)) || 0)) {
        notice.setError(`Requested quantity for ${line.product.product_name} exceeds available unexpired stock.`);
        return;
      }
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const response = await createBulkSale({
        items: cartRows.map((line) => ({
          product_id: line.product_id,
          quantity_sold: line.quantity,
          selling_price: null,
        })),
      });
      const saved = response?.data;
      if (!saved?.transaction_id || !Array.isArray(saved.items) || !saved.items.length) {
        throw new Error("The server accepted the sale but returned incomplete receipt details.");
      }
      const receiptItems = saved.items.map((item) => receiptSaleData(item, stores, products, recordedBy));
      const savedReceipt = {
        ...receiptItems[0],
        transaction_id: saved.transaction_id,
        sale_id: saved.transaction_id,
        grand_total: saved.grand_total,
        items: receiptItems,
      };
      let receiptCached = true;
      try {
        saveReceiptCache(savedReceipt);
      } catch (cacheError) {
        receiptCached = false;
        if (import.meta.env.DEV) console.error("Unable to save receipt for later reprinting.", cacheError);
      }
      setReceipt(savedReceipt);
      setShowForm(false);
      setCart([]);
      await load(); await onRefresh();
      notice.setMessage(receiptCached
        ? "Sale recorded. FEFO stock deducted once."
        : "Sale recorded, but this receipt could not be cached for reprinting after a page refresh.");
    } catch (error) { notice.setError(salesErrorText(error)); }
    finally { savingRef.current = false; setSaving(false); }
  }

  return <div className="mm-page">
    <PageHeading title="Sales management" description="Record store sales, review transaction history and deduct stock from the earliest-expiring eligible batches." icon={ShoppingCart} action={<div className="mm-heading-actions"><button className="mm-button light" type="button" onClick={load} disabled={loading}><RefreshCw size={15} /> Refresh sales</button><button className="mm-button primary" onClick={() => setShowForm((open) => !open)} type="button" aria-expanded={showForm}><Plus size={16} /> {showForm ? "Close sale form" : "Record sale"}</button></div>} />
    <Notice {...notice} onDismiss={notice.clear} />
    <section className="mm-stat-grid">
      <StatCard label="Sales transactions" value={loading ? "—" : number(historySales.length)} note="Bills returned by the API" icon={ShoppingCart} />
      <StatCard label="Units sold" value={loading ? "—" : number(units)} note="Across the loaded sales history" icon={Package} tone="blue" />
      <StatCard label="Gross sales in loaded history" value={loading ? "—" : currency(revenue)} note="Based on up to 250 returned transactions" icon={CircleDollarSign} tone="purple" />
      <StatCard label="Stores represented" value={loading ? "—" : number(new Set(sales.map((sale) => sale.store_id)).size)} note="Stores with recorded sales" icon={Store} tone="orange" />
    </section>
    {showForm && <div className="mm-sale-dialog-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !saving && setShowForm(false)}>
      <section className="mm-panel mm-form-panel mm-sale-dialog" role="dialog" aria-modal="true" aria-labelledby="mm-sale-form-title">
        <div className="mm-panel-heading"><div><h3 id="mm-sale-form-title">Record a sale</h3><p>Choose an in-stock registered product. Stock is deducted by the backend after validation.</p></div><button className="mm-close" onClick={() => !saving && setShowForm(false)} type="button" disabled={saving} aria-label="Close sale form">×</button></div>
        <form className="mm-form-grid" onSubmit={submit}>
          {!selectedStoreId && <div className="mm-sale-form-blocker wide" role="alert">No authenticated store profile is available.</div>}
          {scanError && <div className="mm-sale-form-blocker wide" role="alert">{scanError}</div>}
          <div className="wide">
            <BarcodeScanner onScan={handleProductScan} buttonLabel="Scan product barcode or QR" continuous />
          </div>
          <div className="mm-form-grid wide">
            <label className="wide">Manual barcode or product ID
              <input value={manualBarcode} onChange={(event) => setManualBarcode(event.target.value)} placeholder="Enter barcode or product ID" />
            </label>
            <div className="mm-form-actions wide"><button className="mm-button light" type="button" disabled={saving || !manualBarcode.trim()} onClick={submitManualBarcode}>Find product</button></div>
          </div>
          <label className="wide">Add registered product
            <select ref={productSelectRef} value="" onChange={(event) => event.target.value && addProduct(event.target.value)} disabled={saving || !selectedStoreId}>
              <option value="">Select an in-stock product</option>
              {availableProducts.map((product) => <option key={product.product_id} value={product.product_id}>{product.product_name} ({product.product_id}) · {number(saleableStock.get(String(product.product_id)))} {product.unit || "units"} available</option>)}
            </select>
          </label>
          <div className="wide"><button type="button" className="mm-button primary" disabled={saving || !availableProducts.length} onClick={() => { productSelectRef.current?.focus(); productSelectRef.current?.click(); }}>Add another product</button></div>
          {selectedStoreId && !availableProducts.length && <div className="mm-sale-form-blocker wide" role="status">No unexpired stock is currently available for sale at this store.</div>}
          {cartRows.length > 0 && <div className="mm-table-wrap wide"><table className="mm-table"><thead><tr><th>Product</th><th>Quantity</th><th>Unit price</th><th>Subtotal</th><th>Action</th></tr></thead><tbody>
            {cartRows.map((line) => <tr key={line.key}>
              <td><strong>{line.product?.product_name}</strong><small>{line.product_id}</small></td>
              <td><input type="number" min="1" step="1" value={line.quantity} disabled={saving} onChange={(event) => setCart((current) => current.map((item) => item.key === line.key ? { ...item, quantity: event.target.value } : item))} /></td>
              <td>{receiptCurrency(line.price)}</td>
              <td><strong>{receiptCurrency(line.subtotal)}</strong></td>
              <td><button type="button" className="mm-button light small" disabled={saving} onClick={() => setCart((current) => current.filter((item) => item.key !== line.key))}>Remove</button></td>
            </tr>)}
          </tbody></table></div>}
          <div className="mm-sale-total wide"><span>Grand total</span><strong>{receiptCurrency(grandTotal)}</strong></div>
          <div className="mm-form-note wide">The server checks current unexpired stock and deducts it using FEFO. Printing a receipt never creates or changes a sale.</div>
          <div className="mm-form-actions"><button className="mm-button light" type="button" onClick={() => !saving && setShowForm(false)} disabled={saving}>Cancel</button><button className="mm-button primary" type="submit" disabled={saving || !cartRows.length || !selectedStoreId}>{saving ? "Saving…" : "Save sale"}</button></div>
        </form>
      </section>
    </div>}
    <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>Sales history</h3><p>Latest persisted transactions returned by the API (maximum 250).</p></div><label className="mm-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search product, store or ID" /></label></div>
      {loading ? <LoadingLine text="Loading sales history…" /> : <DataTable rows={filteredSales} emptyTitle="No sales records" emptyDetail="Record a sale to begin building transaction history." columns={[
        { key: "sale_id", label: "Sale ID" }, { key: "sale_date", label: "Date", render: (row) => dateLabel(row.sale_date) },
        { key: "product_name", label: "Product", render: (row) => <div><strong>{row.receipt.items.length > 1 ? `${row.receipt.items.length} products in bill` : row.product_name || row.product_id}</strong>{row.receipt.items.length > 1 && <small>{row.receipt.items.map((item) => `${item.product_name || item.product_id} × ${number(item.quantity_sold)}`).join(", ")}</small>}</div> },
        { key: "store_name", label: "Store", render: (row) => row.store_name || row.store_id },
        { key: "quantity_sold", label: "Quantity", render: (row) => row.receipt.items.length > 1 ? `${row.receipt.items.length} product lines` : number(row.quantity_sold) }, { key: "selling_price", label: "Unit price", render: (row) => row.receipt.items.length > 1 ? "Multiple" : currency(row.selling_price) },
        { key: "total_amount", label: "Total", render: (row) => <strong>{currency(row.total_amount)}</strong> },
        { key: "bill", label: "Receipt", render: (row) => <button type="button" className="mm-button light small" onClick={() => setReceipt(row.receipt)}><Printer size={13} /> View receipt</button> },
      ]} />}
    </section>
    {receipt && <SaleReceipt sale={receipt} onClose={() => setReceipt(null)} />}
  </div>;
}

// ------------------------------ EXPIRY ------------------------------
export function ExpiryManagement({ onNavigate = () => {} }) {
  const [rows, setRows] = useState([]); const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all"); const [search, setSearch] = useState(""); const notice = useMessage();
  const [selected, setSelected] = useState([]);
  const [showShare, setShowShare] = useState(false);
  const [savingShare, setSavingShare] = useState(false);
  const [publishedOfferId, setPublishedOfferId] = useState(null);
  const [shareValues, setShareValues] = useState({
    quantity_available: "1",
    transfer_type: "free",
    unit_price: "0",
    sharing_radius_km: "25",
    fulfillment_option: "pickup",
    description: "",
  });
  async function load() { setLoading(true); notice.clear(); try { const response = await getExpiry(); const nextRows = Array.isArray(response.data) ? response.data : []; setRows(nextRows); setSelected((current) => current.filter((id) => nextRows.some((row) => row.batch_id === id && row.expiry_status !== "expired" && Number(row.quantity_shareable ?? row.quantity_remaining) > 0))); } catch (error) { notice.setError(errorText(error)); } finally { setLoading(false); } }
  useEffect(() => { load(); }, []);
  const expired = rows.filter((row) => row.expiry_status === "expired");
  const near = rows.filter((row) => row.expiry_status === "near");
  const safe = rows.filter((row) => row.expiry_status === "safe");
  const visible = rows.filter((row) => {
    const matchesFilter = filter === "all" || row.expiry_status === filter;
    const query = search.trim().toLowerCase();
    const matchesSearch = !query || [row.batch_code, row.product_name, row.store_name, row.product_id, row.store_id].some((value) => String(value ?? "").toLowerCase().includes(query));
    return matchesFilter && matchesSearch;
  });
  const eligible = rows.filter((row) =>
    row.expiry_status !== "expired"
    && Number(row.quantity_shareable ?? row.quantity_remaining) > 0
  );
  const selectedRows = eligible.filter((row) => selected.includes(row.batch_id));
  const maxShareQuantity = selectedRows.length
    ? Math.min(...selectedRows.map((row) => Number(row.quantity_shareable ?? row.quantity_remaining)))
    : 0;
  function openShare(batch) {
    if (!eligible.some((row) => row.batch_id === batch.batch_id)) return;
    setSelected([batch.batch_id]);
    setPublishedOfferId(null);
    setShareValues({
      quantity_available: "1",
      transfer_type: "free",
      unit_price: "0",
      sharing_radius_km: "25",
      fulfillment_option: "pickup",
      description: "",
    });
    setShowShare(true);
  }
  async function publishSelected(event) {
    event.preventDefault();
    setSavingShare(true);
    notice.clear();
    const publishedIds = [];
    let publishedCount = 0;
    try {
      for (const batchId of selected) {
        const batch = selectedRows.find((row) => row.batch_id === batchId);
        if (!batch) continue;
        const response = await publishCommunityOffer({
          product_id: batch.product_id,
          batch_id: batch.batch_id,
          quantity_available: Number(shareValues.quantity_available),
          unit: batch.unit || "unit",
          transfer_type: shareValues.transfer_type,
          unit_price: shareValues.transfer_type === "free" ? 0 : Number(shareValues.unit_price),
          sharing_radius_km: Number(shareValues.sharing_radius_km),
          fulfillment_option: "pickup",
          description: shareValues.description || null,
          notes: shareValues.description || null,
          near_expiry: batch.expiry_status === "near",
        });
        publishedCount += 1;
        if (response.data?.offer_id) publishedIds.push(response.data.offer_id);
        setSelected((current) => current.filter((id) => id !== batchId));
      }
      setShowShare(false);
      setPublishedOfferId(publishedIds[0] || null);
      await load();
      notice.setMessage(`${publishedCount} ${publishedCount === 1 ? "offer" : "offers"} published. Stock has not been deducted.`);
      if (publishedIds[0]) {
        localStorage.setItem("zerowastenet_community_offer_to_open", String(publishedIds[0]));
        onNavigate("community");
      }
    } catch (error) {
      setPublishedOfferId(publishedIds[0] || null);
      if (publishedCount > 0) {
        await load();
        notice.setError(`${publishedCount} ${publishedCount === 1 ? "offer was" : "offers were"} published. Remaining selections were not published. ${errorText(error)}`);
      } else {
        notice.setError(errorText(error));
      }
    } finally {
      setSavingShare(false);
    }
  }
  return <div className="mm-page">
    <PageHeading title="Expiry management" description="Review remaining quantities by expiry date and prioritise stock that needs immediate action." icon={CalendarClock} action={<button className="mm-button light" type="button" onClick={load}><RefreshCw size={15} /> Refresh</button>} />
    <Notice {...notice} onDismiss={notice.clear} />
    {publishedOfferId && <button type="button" className="mm-button light" onClick={() => {
      localStorage.setItem("zerowastenet_community_offer_to_open", String(publishedOfferId));
      onNavigate("community");
    }}>View published offer</button>}
    <section className="mm-stat-grid"><StatCard label="Expired stock lots" value={loading ? "—" : number(expired.length)} note="Positive quantity past expiry" icon={XCircle} tone="red" /><StatCard label="Near expiry" value={loading ? "—" : number(near.length)} note="Expires within the next 7 days" icon={AlertTriangle} tone="orange" /><StatCard label="Safe stock lots" value={loading ? "—" : number(safe.length)} note="More than 7 days remaining" icon={CheckCircle2} tone="green" /><StatCard label="Units needing attention" value={loading ? "—" : number([...expired, ...near].reduce((sum, row) => sum + Number(row.quantity_remaining || 0), 0))} note="Expired plus near-expiry units" icon={Package} tone="purple" /></section>
    <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>Expiry register</h3><p>Current date is evaluated by the database server.</p></div><label className="mm-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search product, batch or store" /></label></div>
      <div className="mm-filter-row">{[{ id: "all", label: "All lots", count: rows.length }, { id: "expired", label: "Expired", count: expired.length }, { id: "near", label: "Near expiry", count: near.length }, { id: "safe", label: "Safe", count: safe.length }].map((item) => <button type="button" key={item.id} className={`mm-filter ${filter === item.id ? "active" : ""}`} onClick={() => setFilter(item.id)}>{item.label}<span>{item.count}</span></button>)}</div>
      {eligible.length > 0 && <p className="mm-muted">Share any non-expired batch with remaining stock using the action on each row.</p>}
      {showShare && <div className="mm-sharing-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !savingShare && setShowShare(false)}>
        <section className="mm-sharing-dialog" role="dialog" aria-modal="true" aria-labelledby="share-dialog-title">
          <div className="mm-panel-heading"><div><h3 id="share-dialog-title">Share with stores</h3><p>Publishing does not change your stock.</p></div><button type="button" className="mm-close" onClick={() => setShowShare(false)} aria-label="Close dialog">×</button></div>
          <div className="mm-selected-batches">{selectedRows.map((row) => <div key={row.batch_id}>
            <strong>{row.product_name || row.product_id}</strong>
            <span>Product ID {row.product_id} · Batch {row.batch_code || row.batch_id}</span>
            <span>Store {row.store_name} · Expires {dateLabel(row.expiry_date)} ({row.days_to_expiry} days remaining)</span>
            <span>Available to share: {row.quantity_shareable ?? row.quantity_remaining} {row.unit || "units"}</span>
          </div>)}</div>
          <form className="mm-form-grid" onSubmit={publishSelected}>
            <label>Quantity to share<input type="number" required min="1" max={maxShareQuantity} value={shareValues.quantity_available} onChange={(event) => setShareValues((v) => ({ ...v, quantity_available: event.target.value }))} /></label>
            <label>Offer type<select value={shareValues.transfer_type} onChange={(event) => setShareValues((v) => ({ ...v, transfer_type: event.target.value }))}><option value="free">Free</option><option value="for_sale">For Sale</option></select></label>
            <label>Price per unit (₹)<input type="number" required={shareValues.transfer_type === "for_sale"} disabled={shareValues.transfer_type === "free"} min="0" step="0.01" value={shareValues.transfer_type === "free" ? "0" : shareValues.unit_price} onChange={(event) => setShareValues((v) => ({ ...v, unit_price: event.target.value }))} /></label>
            <label>Sharing radius (km)<input type="number" required min="1" max="500" value={shareValues.sharing_radius_km} onChange={(event) => setShareValues((v) => ({ ...v, sharing_radius_km: event.target.value }))} /></label>
            <div className="mm-form-note">Pickup only: the selected receiving store owner visits your store and collects the stock using their own vehicle.</div>
            <label className="wide">Optional message<textarea rows="2" maxLength="1000" value={shareValues.description} onChange={(event) => setShareValues((v) => ({ ...v, description: event.target.value }))} placeholder="Add any useful collection or handling details" /></label>
            <div className="mm-form-actions"><button type="button" className="mm-button light" onClick={() => setShowShare(false)} disabled={savingShare}>Cancel</button><button type="submit" className="mm-button primary" disabled={savingShare || !maxShareQuantity || Number(shareValues.quantity_available) > maxShareQuantity}>{savingShare ? "Publishing…" : "Publish offer"}</button></div>
          </form>
        </section>
      </div>}
      {loading ? <LoadingLine /> : <DataTable rows={visible} emptyTitle="No batches in this category" columns={[
        { key: "quantity_shareable", label: "Shareable", render: (row) => `${row.quantity_shareable ?? row.quantity_remaining} ${row.unit || ""}` },
        { key: "batch_code", label: "Batch", render: (row) => <strong>{row.batch_code || row.batch_id}</strong> },
        { key: "product_name", label: "Product" }, { key: "store_name", label: "Store" },
        { key: "quantity_remaining", label: "Remaining" }, { key: "expiry_date", label: "Expiry date", render: (row) => dateLabel(row.expiry_date) },
        { key: "days_to_expiry", label: "Days", render: (row) => <strong className={row.days_to_expiry < 0 ? "mm-danger-text" : row.days_to_expiry <= 7 ? "mm-warning-text" : ""}>{row.days_to_expiry < 0 ? `${Math.abs(row.days_to_expiry)} overdue` : row.days_to_expiry === 0 ? "Today" : `${row.days_to_expiry} days`}</strong> },
        { key: "expiry_status", label: "Status", render: (row) => <StatusTag status={row.expiry_status}>{row.expiry_status === "near" ? "Near expiry" : row.expiry_status}</StatusTag> },
        { key: "share", label: "Action", render: (row) => eligible.some((item) => item.batch_id === row.batch_id)
          ? <button type="button" className="mm-button small primary" onClick={() => openShare(row)}><Store size={13} /> Share with stores</button>
          : <span className="mm-muted">—</span> },
      ]} />}
    </section>
  </div>;
}

// ------------------------------ FORECAST ------------------------------
export function ForecastManagement({ stores = [] }) {
  const [forecast, setForecast] = useState({ rows: [], is_stale: true, generated_through: null, source: "" });
  const [loading, setLoading] = useState(true); const [storeId, setStoreId] = useState(""); const notice = useMessage();
  async function load(nextStore = storeId) { setLoading(true); notice.clear(); try { const response = await getForecast(nextStore || undefined); setForecast(response.data || { rows: [] }); } catch (error) { notice.setError(errorText(error)); setForecast({ rows: [], is_stale: true }); } finally { setLoading(false); } }
  useEffect(() => { load(""); }, []);
  const rows = Array.isArray(forecast.rows) ? forecast.rows : [];
  const daily = useMemo(() => {
    const map = new Map(); rows.forEach((row) => map.set(row.forecast_date, (map.get(row.forecast_date) || 0) + Number(row.predicted_units || 0)));
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, units]) => ({ date: date.slice(5), units }));
  }, [rows]);
  const total = rows.reduce((sum, row) => sum + Number(row.predicted_units || 0), 0);
  const productsCount = new Set(rows.map((row) => row.product_id)).size;
  return <div className="mm-page">
    <PageHeading title="AI demand forecast" description="Review the saved 7-day demand predictions generated by the backend forecasting pipeline." icon={BrainCircuit} action={<button className="mm-button light" type="button" onClick={() => load()}><RefreshCw size={15} /> Refresh forecast</button>} />
    <Notice {...notice} onDismiss={notice.clear} />
    <section className="mm-panel mm-filter-panel"><span className="mm-source-label">Authenticated store forecast</span><span className="mm-source-label">Source: {forecast.source || "Backend forecast output"}</span><span className="mm-source-label">Last forecast date: {dateLabel(forecast.generated_through)}</span></section>
    {forecast.is_stale && <div className="mm-inline-warning"><AlertTriangle size={18} /><div><strong>The saved forecast is older than today.</strong><span>Refresh reloads the saved file. To generate current predictions, run your existing backend 7-day forecast pipeline first.</span></div></div>}
    <section className="mm-stat-grid"><StatCard label="Predicted units" value={loading ? "—" : number(total)} note="Sum of rows in the selected view" icon={BrainCircuit} /><StatCard label="Forecast records" value={loading ? "—" : number(rows.length)} note="Store and product prediction rows" icon={ClipboardList} tone="blue" /><StatCard label="Products forecast" value={loading ? "—" : number(productsCount)} note="Distinct products represented" icon={Package} tone="purple" /><StatCard label="Forecast horizon" value={loading ? "—" : number(daily.length)} note="Distinct forecast dates in file" icon={CalendarClock} tone="orange" /></section>
    <section className="mm-panel"><div className="mm-panel-heading"><div><h3>Daily predicted demand</h3><p>Predicted units aggregated across the selected stores and products.</p></div></div>
      {loading ? <LoadingLine /> : daily.length ? <div className="mm-chart"><ResponsiveContainer width="100%" height="100%"><BarChart data={daily} margin={{ top: 12, right: 14, left: 0, bottom: 4 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="date" /><YAxis allowDecimals={false} /><Tooltip formatter={(value) => [`${number(value)} units`, "Predicted demand"]} /><Bar dataKey="units" radius={[7, 7, 0, 0]} fill="var(--blue)" /></BarChart></ResponsiveContainer></div> : <EmptyState title="No forecast rows" detail="The forecast CSV is empty or has not been generated." />}
    </section>
    <section className="mm-panel"><div className="mm-panel-heading"><div><h3>Forecast details</h3><p>Product-level predicted demand for each day in the source file.</p></div></div>
      {loading ? <LoadingLine /> : <DataTable rows={rows} emptyTitle="No forecast detail available" columns={[
        { key: "forecast_date", label: "Date", render: (row) => dateLabel(row.forecast_date) }, { key: "store_name", label: "Store" },
        { key: "product_name", label: "Product" }, { key: "predicted_demand", label: "Predicted demand", render: (row) => Number(row.predicted_demand || 0).toFixed(2) },
        { key: "predicted_units", label: "Predicted units", render: (row) => `${number(row.predicted_units)} ${row.unit || "units"}` },
      ]} />}
    </section>
  </div>;
}

// ------------------------------ REDISTRIBUTION ------------------------------
export function RedistributionManagement(props) {
  return <RedistributionManagementPage {...props} />;
}

export function LegacyRedistributionManagement({ stores = [], requestId = "", onNavigate = () => {} }) {
  const [transfers, setTransfers] = useState([]);
  const [communityRequests, setCommunityRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState("");
  const [search, setSearch] = useState("");
  const [activeTab, setActiveTab] = useState("overview");
  const [selectedMessageRequest, setSelectedMessageRequest] = useState(null);
  const [agreementRequest, setAgreementRequest] = useState(null);
  const [agreementValues, setAgreementValues] = useState(null);
  const [conversation, setConversation] = useState([]);
  const [messageDraft, setMessageDraft] = useState("");
  const [messageLoading, setMessageLoading] = useState(false);
  const [selectedTrackingRequest, setSelectedTrackingRequest] = useState(null);
  const [routeData, setRouteData] = useState(null);
  const [routeError, setRouteError] = useState("");
  const [routeLoading, setRouteLoading] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const notice = useMessage();
  const routeControllerRef = useRef(null);
  const requestControllerRef = useRef(null);
  const selectTrackingRequestRef = useRef(null);
  const noticeRef = useRef(notice);

  async function load() {
    setLoading(true);
    notice.clear();
    const [transferRows, requestRows, notificationRows] = await Promise.allSettled([
      getTransferRequests(),
      getCommunityRequests(),
      getCommunityNotifications(),
    ]);
    if (transferRows.status === "fulfilled") setTransfers(Array.isArray(transferRows.value.data) ? transferRows.value.data : []);
    else notice.setError(errorText(transferRows.reason));
    if (requestRows.status === "fulfilled") setCommunityRequests(Array.isArray(requestRows.value.data) ? requestRows.value.data : []);
    else notice.setError(errorText(requestRows.reason));
    if (notificationRows.status === "fulfilled") setNotifications(Array.isArray(notificationRows.value.data) ? notificationRows.value.data : []);
    else notice.setError(errorText(notificationRows.reason));
    setLoading(false);
  }
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!requestId) return undefined;
    const controller = new AbortController();
    requestControllerRef.current?.abort();
    requestControllerRef.current = controller;
    getCommunityRequest(requestId, { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        const request = response.data;
        setCommunityRequests((current) => [
          request,
          ...current.filter((row) => String(row.request_id) !== String(request.request_id)),
        ]);
        if (["received", "completed", "cancelled"].includes(request.transfer_status) || ["completed", "rejected", "cancelled"].includes(request.status)) {
          setActiveTab("history");
        } else if (request.transfer_id && ["accepted", "preparing", "in_transit"].includes(request.transfer_status)) {
          setActiveTab("active");
        } else {
          setActiveTab("requests");
        }
        selectTrackingRequestRef.current?.(request);
      })
      .catch((error) => {
        if (!controller.signal.aborted) noticeRef.current.setError(errorText(error));
      });
    return () => controller.abort();
  }, [requestId]);
  useEffect(() => () => {
    routeControllerRef.current?.abort();
    requestControllerRef.current?.abort();
  }, []);

  const query = search.trim().toLowerCase();
  const currentStoreId = String(stores[0]?.store_id || "");
  const acceptedCommunityRequests = communityRequests.filter((request) =>
    request.status === "accepted"
    && [String(request.offering_store_id), String(request.requesting_store_id)].includes(currentStoreId)
  );

  const incomingCommunityRequests = communityRequests.filter((request) =>
    String(request.offering_store_id) === currentStoreId
    && ["pending", "accepted"].includes(request.status)
  );
  const incomingTransfers = transfers.filter((row) =>
    !row.request_id && String(row.to_store) === currentStoreId && ["requested", "pending"].includes(row.status)
  );
  const activeTransfers = transfers.filter((row) =>
    !row.request_id
    && ["accepted", "preparing", "in_transit"].includes(row.status)
    && [String(row.from_store), String(row.to_store)].includes(currentStoreId)
  );
  const completedTransfers = transfers.filter((row) =>
    !row.request_id
    && ["received", "completed"].includes(row.status)
    && [String(row.from_store), String(row.to_store)].includes(currentStoreId)
  );
  const activeCommunityTransfers = communityRequests.filter((request) =>
    request.transfer_id
    && [String(request.offering_store_id), String(request.requesting_store_id)].includes(currentStoreId)
    && ["accepted", "preparing", "in_transit"].includes(request.transfer_status)
  );
  const communityHistory = communityRequests.filter((request) =>
    [String(request.offering_store_id), String(request.requesting_store_id)].includes(currentStoreId)
    && (["rejected", "cancelled"].includes(request.status)
      || ["received", "completed", "cancelled"].includes(request.transfer_status))
  );
  const unreadNotificationCount = notifications.filter((notification) => !notification.is_read).length;

  const agreementFulfillmentChoices = agreementRequest
    ? agreementRequest.preferred_fulfillment && agreementRequest.preferred_fulfillment !== "either"
      ? [agreementRequest.preferred_fulfillment]
      : agreementRequest.fulfillment_option === "either"
        ? ["pickup", "delivery", "either"]
        : [agreementRequest.fulfillment_option || "pickup"]
    : [];
  const selectedSourceLatitude = selectedTrackingRequest?.offering_store_latitude ?? selectedTrackingRequest?.from_store_latitude;
  const selectedSourceLongitude = selectedTrackingRequest?.offering_store_longitude ?? selectedTrackingRequest?.from_store_longitude;
  const selectedDestinationLatitude = selectedTrackingRequest?.requesting_store_latitude ?? selectedTrackingRequest?.to_store_latitude;
  const selectedDestinationLongitude = selectedTrackingRequest?.requesting_store_longitude ?? selectedTrackingRequest?.to_store_longitude;
  const selectedHasRouteCoordinates = Boolean(
    selectedSourceLatitude != null && selectedSourceLongitude != null
    && selectedDestinationLatitude != null && selectedDestinationLongitude != null
  );
  const selectedAgreedQuantity = Number(
    selectedTrackingRequest?.transfer_quantity
      ?? selectedTrackingRequest?.agreed_quantity
      ?? selectedTrackingRequest?.quantity_requested
      ?? 0
  );
  const selectedUnitPrice = Number(
    selectedTrackingRequest?.transfer_agreed_unit_price
      ?? selectedTrackingRequest?.agreed_unit_price
      ?? selectedTrackingRequest?.unit_price
      ?? 0
  );
  const selectedProductCost = selectedAgreedQuantity * selectedUnitPrice;
  const selectedTransferStatus = selectedTrackingRequest?.transfer_status || (!selectedTrackingRequest?.request_id ? selectedTrackingRequest?.status : "");
  const selectedTermsConfirmed = selectedTrackingRequest?.request_id
    ? selectedTrackingRequest?.agreement_status === "confirmed"
    : ["accepted", "preparing", "in_transit", "received", "completed"].includes(selectedTransferStatus);
  const selectedDispatchDate = selectedTrackingRequest?.transfer_agreed_dispatch_date
    ?? selectedTrackingRequest?.agreed_dispatch_date;
  const selectedDispatchTime = selectedTrackingRequest?.transfer_agreed_dispatch_time
    ?? selectedTrackingRequest?.agreed_dispatch_time;


  async function selectTrackingRequest(request) {
    setSelectedTrackingRequest(request);
    setRouteData(null);
    setRouteError("");
    setRouteLoading(false);
    routeControllerRef.current?.abort();
    if (request.request_id && String(requestId || "") !== String(request.request_id)) {
      setActiveTab(request.transfer_id ? "active" : "requests");
      onNavigate("redistribution", { requestId: String(request.request_id) });
      return;
    }
    const controller = new AbortController();
    routeControllerRef.current = controller;
    const source = {
      latitude: request.offering_store_latitude ?? request.from_store_latitude,
      longitude: request.offering_store_longitude ?? request.from_store_longitude,
    };
    const destination = {
      latitude: request.requesting_store_latitude ?? request.to_store_latitude,
      longitude: request.requesting_store_longitude ?? request.to_store_longitude,
    };
    if (request.request_id && !["accepted", "completed"].includes(request.status)) {
      setRouteError("Precise store locations and routes are available after the request is accepted.");
      return;
    }
    if (source.latitude == null || source.longitude == null
        || destination.latitude == null || destination.longitude == null) {
      setRouteError("A road route is unavailable because one or both stores have no registered coordinates.");
      return;
    }
    setRouteLoading(true);
    try {
      const response = await getStoreRoute(source, destination, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setRouteData(response.data);
    } catch (error) {
      if (!controller.signal.aborted) {
        setRouteError(error?.response?.data?.detail || "Road route calculation failed. No route details are available.");
      }
    } finally {
      if (!controller.signal.aborted) setRouteLoading(false);
    }
  }

  useEffect(() => {
    selectTrackingRequestRef.current = selectTrackingRequest;
    noticeRef.current = notice;
  });

  async function openConversation(request) {
    setSelectedMessageRequest(request);
    setConversation([]);
    setMessageLoading(true);
    try {
      const response = await getCommunityMessages(request.request_id);
      setConversation(Array.isArray(response.data) ? response.data : []);
      await load();
    } catch (error) {
      notice.setError(errorText(error));
    } finally {
      setMessageLoading(false);
    }
  }

  async function sendTransferMessage(event) {
    event.preventDefault();
    if (!selectedMessageRequest || !messageDraft.trim()) return;
    setSavingKey(`message-${selectedMessageRequest.request_id}`);
    notice.clear();
    try {
      await sendCommunityMessage(selectedMessageRequest.request_id, messageDraft.trim());
      setMessageDraft("");
      await openConversation(selectedMessageRequest);
    } catch (error) {
      notice.setError(errorText(error));
    } finally {
      setSavingKey("");
    }
  }

  async function updateTransferStatusLocal(row, status) {
    setSavingKey(`transfer-${row.transfer_id}`);
    notice.clear();
    try {
      await updateTransferStatus(row.transfer_id, status);
      await load();
      notice.setMessage(`Transfer ${status === "accepted" ? "accepted" : status.replace("_", " ")}.`);
    } catch (error) {
      notice.setError(errorText(error));
    } finally {
      setSavingKey("");
    }
  }

  function startAgreement(request) {
      setAgreementRequest(request);
      setAgreementValues({
        agreed_quantity: String(request.agreed_quantity || request.quantity_requested),
        agreed_unit_price: String(request.agreed_unit_price ?? request.unit_price ?? 0),
        agreed_fulfillment: request.agreed_fulfillment
          || (request.preferred_fulfillment && request.preferred_fulfillment !== "either"
            ? request.preferred_fulfillment
            : request.fulfillment_option === "either" ? "pickup" : request.fulfillment_option || "pickup"),
        agreed_dispatch_date: request.agreed_dispatch_date || "",
        agreed_dispatch_time: String(request.agreed_dispatch_time || "").slice(0, 5),
        agreement_instructions: request.agreement_instructions || "",
      });
    }

  async function reviewCommunityRequest(request, status) {
      setSavingKey(`request-${request.request_id}`);
      notice.clear();
      try {
        await decideCommunityRequest(request.request_id, status);
        await load();
        if (status === "accepted") startAgreement(request);
        else notice.setMessage("Request declined.");
      } catch (error) {
        notice.setError(errorText(error));
      } finally {
        setSavingKey("");
      }
    }

  async function submitAgreement(event) {
      event.preventDefault();
      if (!agreementRequest || !agreementValues) return;
      setSavingKey(`agreement-${agreementRequest.request_id}`);
      notice.clear();
      try {
        const response = await confirmCommunityAgreement(agreementRequest.request_id, {
          ...agreementValues,
          agreed_quantity: Number(agreementValues.agreed_quantity),
          agreed_unit_price: Number(agreementValues.agreed_unit_price),
          agreed_dispatch_date: agreementValues.agreed_dispatch_date,
          agreed_dispatch_time: agreementValues.agreed_dispatch_time,
          agreement_instructions: agreementValues.agreement_instructions.trim() || null,
        });
        setAgreementRequest(null);
        setAgreementValues(null);
        await load();
        notice.setMessage(response.data.waiting_for_other_store
          ? "Your store confirmed these terms. The requesting store must confirm before stock is reserved."
          : "Both stores confirmed. The transfer is ready for dispatch.");
      } catch (error) {
        notice.setError(errorText(error));
      } finally {
        setSavingKey("");
      }
    }

  async function markNotificationRead(notification) {
      if (notification.is_read) return;
      try {
        await markCommunityNotificationRead(notification.notification_id);
        setNotifications((current) => current.map((item) => item.notification_id === notification.notification_id
          ? { ...item, is_read: true }
          : item));
      } catch (error) {
        notice.setError(errorText(error));
      }
  }

  async function openRequestNotification(notification) {
    if (!notification.interest_id) {
      notice.setError("This notification is not linked to a Store Community request.");
      return;
    }
    try {
      const response = await getCommunityRequest(notification.interest_id);
      setNotificationsOpen(false);
      onNavigate("redistribution", { requestId: String(response.data.request_id) });
      if (!notification.is_read) {
        markCommunityNotificationRead(notification.notification_id)
          .then(() => setNotifications((current) => current.map((item) => item.notification_id === notification.notification_id
            ? { ...item, is_read: true }
            : item)))
          .catch((error) => notice.setError(errorText(error)));
      }
    } catch (error) {
      notice.setError(errorText(error));
    }
  }

  const sentCommunityRequests = communityRequests.filter((request) =>
    String(request.requesting_store_id) === currentStoreId
    && ["pending", "accepted"].includes(request.status)
  );
  const sentDirectRequests = transfers.filter((row) =>
    !row.request_id && String(row.from_store) === currentStoreId && ["requested", "pending"].includes(row.status)
  );
  const directHistory = transfers.filter((row) =>
    !row.request_id && ["rejected", "cancelled"].includes(row.status)
    && [String(row.from_store), String(row.to_store)].includes(currentStoreId)
  );
  const pendingReviewRequests = incomingCommunityRequests.filter((request) => request.status === "pending");
  const pendingAgreementRequests = acceptedCommunityRequests.filter((request) => {
    if (request.agreement_status === "confirmed") return false;
    const isSource = String(request.offering_store_id) === currentStoreId;
    const isDestination = String(request.requesting_store_id) === currentStoreId;
    if (!isSource && !isDestination) return false;
    return isSource ? !request.source_confirmed : !request.destination_confirmed;
  });
  const pendingCommunityDispatches = activeCommunityTransfers.filter((request) =>
    String(request.offering_store_id) === currentStoreId
    && ["accepted", "preparing"].includes(request.transfer_status)
    && request.agreement_status === "confirmed"
  );
  const pendingCommunityReceipts = activeCommunityTransfers.filter((request) =>
    String(request.requesting_store_id) === currentStoreId && request.transfer_status === "in_transit"
  );
  const pendingDirectDispatches = activeTransfers.filter((transfer) =>
    String(transfer.from_store) === currentStoreId && ["accepted", "preparing"].includes(transfer.status)
  );
  const pendingDirectReceipts = activeTransfers.filter((transfer) =>
    String(transfer.to_store) === currentStoreId && transfer.status === "in_transit"
  );
  const pendingActionCount = pendingReviewRequests.length + pendingAgreementRequests.length
    + pendingCommunityDispatches.length + pendingCommunityReceipts.length
    + incomingTransfers.length + pendingDirectDispatches.length + pendingDirectReceipts.length;
  const directIncomingRows = incomingTransfers.filter((transfer) =>
    !query || [transfer.product_name, transfer.from_store_name, transfer.to_store_name, transfer.status].some((value) => String(value ?? "").toLowerCase().includes(query))
  );
  const visibleIncomingRequests = incomingCommunityRequests.filter((request) =>
    !query || [request.product_name, request.requesting_store_name, request.requesting_store_city, request.status].some((value) => String(value ?? "").toLowerCase().includes(query))
  );
  const visibleSentRequests = sentCommunityRequests.filter((request) =>
    !query || [request.product_name, request.offering_store_name, request.offering_store_city, request.status].some((value) => String(value ?? "").toLowerCase().includes(query))
  );

  function closeSelectedDetails() {
    setSelectedTrackingRequest(null);
    setRouteData(null);
    setRouteError("");
  }


  return <div className="mm-page rm-page">
    <PageHeading title="Redistribution" description="Move surplus stock between stores through one clear request, agreement and delivery process." icon={ArrowLeftRight} action={<div className="mm-heading-actions">
      <div className="mm-notification-wrap">
        <button type="button" className="mm-notification-button" aria-label={`${unreadNotificationCount} unread notifications`} aria-expanded={notificationsOpen} onClick={() => setNotificationsOpen((open) => !open)}>
          <Bell size={17} />{unreadNotificationCount > 0 && <span>{unreadNotificationCount}</span>}
        </button>
        {notificationsOpen && <div className="mm-notification-panel">
          <div className="mm-notification-heading"><strong>Notifications</strong><span>{unreadNotificationCount} unread</span></div>
          {notifications.length ? notifications.map((notification) => <article key={notification.notification_id} className={notification.is_read ? "" : "unread"}>
            <strong>{notification.title}</strong><p>{notification.body}</p><small>{dateTimeLabel(notification.created_at)}</small>
            {notification.interest_id && <button type="button" className="mm-button small primary" onClick={() => openRequestNotification(notification)}>Open request</button>}
            {!notification.is_read && <button type="button" className="mm-button small light" onClick={() => markNotificationRead(notification)}>Mark as read</button>}
          </article>) : <p className="mm-muted">No notifications yet.</p>}
        </div>}
      </div>
      <button type="button" className="mm-button light" onClick={load} disabled={loading}><RefreshCw size={15} /> Refresh</button>
    </div>} />
    <Notice {...notice} onDismiss={notice.clear} />

    <section className="mm-stat-grid rm-stat-grid" aria-label="Redistribution summary">
      <StatCard label="Incoming Requests" value={loading ? "—" : number(pendingReviewRequests.length + incomingTransfers.length)} note="Waiting for your review" icon={ClipboardList} tone="blue" />
      <StatCard label="Awaiting My Action" value={loading ? "—" : number(pendingActionCount)} note="Requests that need your store" icon={Bell} tone="orange" />
      <StatCard label="Active Transfers" value={loading ? "—" : number(activeCommunityTransfers.length + activeTransfers.length)} note="Accepted or moving between stores" icon={ArrowLeftRight} tone="green" />
      <StatCard label="Completed" value={loading ? "—" : number(communityHistory.filter((request) => ["received", "completed"].includes(request.transfer_status)).length + completedTransfers.length)} note="Successfully received stock" icon={CheckCircle2} tone="purple" />
    </section>

    <nav className="rm-tabs" aria-label="Redistribution sections">
      {[
        ["overview", "Overview", pendingActionCount],
        ["requests", "Requests", incomingCommunityRequests.length + sentCommunityRequests.length + incomingTransfers.length + sentDirectRequests.length],
        ["active", "Active Transfers", activeCommunityTransfers.length + activeTransfers.length],
        ["history", "History", communityHistory.length + completedTransfers.length + directHistory.length],
      ].map(([id, label, count]) => <button type="button" key={id} className={activeTab === id ? "active" : ""} onClick={() => setActiveTab(id)}>{label}<span>{count}</span></button>)}
    </nav>

    {activeTab === "overview" && <>
      <section className="mm-panel rm-overview-intro">
        <div><span className="rm-eyebrow">YOUR STORE WORKFLOW</span><h3>My Pending Actions</h3><p>Only tasks that your currently signed-in store needs to complete are shown here.</p></div>
        <span className="rm-pending-count">{loading ? "…" : pendingActionCount} pending</span>
      </section>
      {loading ? <section className="mm-panel"><LoadingLine text="Loading your pending actions…" /></section> : pendingActionCount === 0
        ? <section className="mm-panel"><EmptyState title="You're all caught up" detail="There are no redistribution actions waiting for your store." /></section>
        : <div className="rm-pending-list">
          {pendingReviewRequests.map((request) => <article className="rm-action-card" key={`review-${request.request_id}`}>
            <div className="rm-action-icon review"><ClipboardList size={19} /></div><div className="rm-action-content"><div className="rm-action-top"><strong>{request.product_name}</strong><StatusTag status="pending">Needs review</StatusTag></div><p>{request.requesting_store_name} requested {number(request.quantity_requested)} {request.unit || "units"} · Request #{request.request_id}</p><small>Next step: review the quantity and accept or decline this request.</small></div>
            <div className="rm-action-buttons"><button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => reviewCommunityRequest(request, "accepted")}>Accept</button><button type="button" className="mm-button small danger" disabled={Boolean(savingKey)} onClick={() => reviewCommunityRequest(request, "rejected")}>Decline</button><button type="button" className="mm-button small light" onClick={() => selectTrackingRequest(request)}>Details</button></div>
          </article>)}
          {pendingAgreementRequests.map((request) => <article className="rm-action-card" key={`agreement-${request.request_id}`}>
            <div className="rm-action-icon agreement"><CheckCircle2 size={19} /></div><div className="rm-action-content"><div className="rm-action-top"><strong>{request.product_name}</strong><StatusTag status="waiting_for_confirmation">Confirm details</StatusTag></div><p>{request.offering_store_name} ↔ {request.requesting_store_name} · Request #{request.request_id}</p><small>Next step: confirm the final quantity, price and collection arrangement.</small></div>
            <div className="rm-action-buttons"><button type="button" className="mm-button small primary" onClick={() => startAgreement(request)}>Confirm details</button><button type="button" className="mm-button small light" onClick={() => selectTrackingRequest(request)}>Details</button></div>
          </article>)}
          {pendingCommunityDispatches.map((request) => <article className="rm-action-card" key={`community-dispatch-${request.transfer_id}`}>
            <div className="rm-action-icon dispatch"><Package size={19} /></div><div className="rm-action-content"><div className="rm-action-top"><strong>{request.product_name}</strong><StatusTag status="preparing">Ready to dispatch</StatusTag></div><p>{request.offering_store_name} → {request.requesting_store_name} · {number(request.transfer_quantity || request.agreed_quantity)} {request.unit || "units"}</p><small>Next step: source store must mark the agreed stock as dispatched.</small></div>
            <div className="rm-action-buttons"><button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal({ transfer_id: request.transfer_id }, "in_transit")}>Mark dispatched</button><button type="button" className="mm-button small light" onClick={() => selectTrackingRequest(request)}>Details</button></div>
          </article>)}
          {pendingCommunityReceipts.map((request) => <article className="rm-action-card" key={`community-receipt-${request.transfer_id}`}>
            <div className="rm-action-icon receipt"><CheckCircle2 size={19} /></div><div className="rm-action-content"><div className="rm-action-top"><strong>{request.product_name}</strong><StatusTag status="in_transit">Awaiting receipt</StatusTag></div><p>{request.offering_store_name} → Your store · {number(request.transfer_quantity || request.agreed_quantity)} {request.unit || "units"}</p><small>Next step: check the delivered stock and confirm the quantity received.</small></div>
            <div className="rm-action-buttons"><button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal({ transfer_id: request.transfer_id }, "received")}>Confirm receipt</button><button type="button" className="mm-button small light" onClick={() => selectTrackingRequest(request)}>Details</button></div>
          </article>)}
          {incomingTransfers.map((transfer) => <article className="rm-action-card" key={`direct-incoming-${transfer.transfer_id}`}>
            <div className="rm-action-icon review"><ClipboardList size={19} /></div><div className="rm-action-content"><div className="rm-action-top"><strong>{transfer.product_name}</strong><StatusTag status="pending">Needs review</StatusTag></div><p>{transfer.from_store_name} → Your store · {number(transfer.transfer_quantity)} units · Transfer #{transfer.transfer_id}</p><small>Next step: accept or decline this transfer request.</small></div>
            <div className="rm-action-buttons"><button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(transfer, "accepted")}>Accept</button><button type="button" className="mm-button small danger" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(transfer, "rejected")}>Decline</button></div>
          </article>)}
          {pendingDirectDispatches.map((transfer) => <article className="rm-action-card" key={`direct-dispatch-${transfer.transfer_id}`}>
            <div className="rm-action-icon dispatch"><Package size={19} /></div><div className="rm-action-content"><div className="rm-action-top"><strong>{transfer.product_name}</strong><StatusTag status={transfer.status}>{transfer.status === "accepted" ? "Prepare transfer" : "Ready to dispatch"}</StatusTag></div><p>Your store → {transfer.to_store_name} · {number(transfer.transfer_quantity)} units · Transfer #{transfer.transfer_id}</p><small>Next step: prepare the stock, then mark it as dispatched.</small></div>
            <div className="rm-action-buttons">{transfer.status === "accepted" ? <button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(transfer, "preparing")}>Prepare</button> : <button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(transfer, "in_transit")}>Mark dispatched</button>}<button type="button" className="mm-button small light" onClick={() => selectTrackingRequest(transfer)}>Details</button></div>
          </article>)}
          {pendingDirectReceipts.map((transfer) => <article className="rm-action-card" key={`direct-receipt-${transfer.transfer_id}`}>
            <div className="rm-action-icon receipt"><CheckCircle2 size={19} /></div><div className="rm-action-content"><div className="rm-action-top"><strong>{transfer.product_name}</strong><StatusTag status="in_transit">Awaiting receipt</StatusTag></div><p>{transfer.from_store_name} → Your store · {number(transfer.transfer_quantity)} units · Transfer #{transfer.transfer_id}</p><small>Next step: confirm that the stock has arrived.</small></div>
            <div className="rm-action-buttons"><button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(transfer, "received")}>Confirm receipt</button><button type="button" className="mm-button small light" onClick={() => selectTrackingRequest(transfer)}>Details</button></div>
          </article>)}
        </div>}
      <section className="mm-panel rm-process-panel"><div className="mm-panel-heading"><div><h3>How redistribution works</h3><p>The same simple process is followed for every stock transfer.</p></div></div><ol className="rm-process-steps"><li><b>1</b><strong>Request stock</strong><span>Destination store asks for stock.</span></li><li><b>2</b><strong>Review request</strong><span>Source store accepts or declines.</span></li><li><b>3</b><strong>Agree details</strong><span>Both stores confirm the same terms.</span></li><li><b>4</b><strong>Dispatch</strong><span>Source store sends the stock.</span></li><li><b>5</b><strong>Confirm receipt</strong><span>Destination store checks delivery.</span></li><li><b>6</b><strong>Completed</strong><span>Transfer is saved in history.</span></li></ol></section>
    </>}

    {activeTab === "requests" && <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>Requests</h3><p>Review requests received by your store and follow up on requests your store sent.</p></div><label className="mm-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search product or store" /></label></div>
      <div className="rm-request-columns">
        <div className="rm-request-column"><div className="rm-subheading"><div><h4>Incoming Requests</h4><p>Other stores are asking for your shared stock.</p></div><span>{visibleIncomingRequests.length + directIncomingRows.length}</span></div>
          {loading ? <LoadingLine /> : visibleIncomingRequests.length || directIncomingRows.length ? <div className="rm-request-stack">
            {visibleIncomingRequests.map((request) => <article className="mm-request-card" key={`incoming-${request.request_id}`}>
              <div className="mm-request-card-heading"><div><strong>{request.product_name}</strong><span>From {request.requesting_store_name} · {request.requesting_store_city || "City unavailable"}</span></div><StatusTag status={communityRequestStatusLabel(request)} /></div>
              <p>{number(request.quantity_requested)} {request.unit || "units"} requested · {request.transfer_type === "free" ? "Free" : `${currency(request.unit_price)} per unit`} · Request #{request.request_id}</p>
              {request.message && <blockquote>{request.message}</blockquote>}
              <div className="mm-row-actions"><button type="button" className="mm-button small light" onClick={() => selectTrackingRequest(request)}>View details</button>
                {request.status === "pending" && <><button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => reviewCommunityRequest(request, "accepted")}>Accept</button><button type="button" className="mm-button small danger" disabled={Boolean(savingKey)} onClick={() => reviewCommunityRequest(request, "rejected")}>Decline</button></>}
                {request.status === "accepted" && request.agreement_status !== "confirmed" && !request.source_confirmed && <button type="button" className="mm-button small primary" onClick={() => startAgreement(request)}>Confirm details</button>}
                {request.transfer_id && <button type="button" className="mm-button small light" onClick={() => { setActiveTab("active"); selectTrackingRequest(request); }}>Track transfer</button>}
              </div>
            </article>)}
            {directIncomingRows.map((transfer) => <article className="mm-request-card" key={`direct-in-${transfer.transfer_id}`}><div className="mm-request-card-heading"><div><strong>{transfer.product_name}</strong><span>From {transfer.from_store_name}</span></div><StatusTag status={transfer.status}>Needs review</StatusTag></div><p>Transfer #{transfer.transfer_id} · {number(transfer.transfer_quantity)} units</p><div className="mm-row-actions"><button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(transfer, "accepted")}>Accept</button><button type="button" className="mm-button small danger" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(transfer, "rejected")}>Decline</button></div></article>)}
          </div> : <EmptyState title="No incoming requests" detail="Requests from other stores will appear here." />}
        </div>
        <div className="rm-request-column"><div className="rm-subheading"><div><h4>Sent Requests</h4><p>Requests your store sent to other stores.</p></div><span>{visibleSentRequests.length + sentDirectRequests.length}</span></div>
          {loading ? <LoadingLine /> : visibleSentRequests.length || sentDirectRequests.length ? <div className="rm-request-stack">
            {visibleSentRequests.map((request) => <article className="mm-request-card" key={`sent-${request.request_id}`}><div className="mm-request-card-heading"><div><strong>{request.product_name}</strong><span>To {request.offering_store_name} · Request #{request.request_id}</span></div><StatusTag status={communityRequestStatusLabel(request)} /></div><p>{number(request.quantity_requested)} {request.unit || "units"} requested · Submitted {dateTimeLabel(request.created_at)}</p><div className="mm-row-actions"><button type="button" className="mm-button small light" onClick={() => selectTrackingRequest(request)}>View details</button>{request.status === "accepted" && request.agreement_status !== "confirmed" && !request.destination_confirmed && <button type="button" className="mm-button small primary" onClick={() => startAgreement(request)}>Confirm details</button>}{request.transfer_id && <button type="button" className="mm-button small light" onClick={() => { setActiveTab("active"); selectTrackingRequest(request); }}>Track transfer</button>}</div><small className="rm-next-line">{request.status === "pending" ? "Waiting for the source store to review your request." : request.agreement_status !== "confirmed" ? "Both stores must confirm the transfer details." : "Your request is being processed."}</small></article>)}
            {sentDirectRequests.map((transfer) => <article className="mm-request-card" key={`direct-out-${transfer.transfer_id}`}><div className="mm-request-card-heading"><div><strong>{transfer.product_name}</strong><span>To {transfer.to_store_name} · Transfer #{transfer.transfer_id}</span></div><StatusTag status={transfer.status}>{transfer.status === "accepted" ? "Accepted" : "Waiting for review"}</StatusTag></div><p>{number(transfer.transfer_quantity)} units · Submitted {dateTimeLabel(transfer.created_at)}</p><small className="rm-next-line">Waiting for the destination store to review this request.</small></article>)}
          </div> : <EmptyState title="No sent requests" detail="Requests submitted by your store will appear here." />}
        </div>
      </div>
    </section>}

    {activeTab === "active" && <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>Active Transfers</h3><p>Transfers accepted by both sides or currently moving between stores.</p></div><label className="mm-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search active transfers" /></label></div>
      {loading ? <LoadingLine /> : activeCommunityTransfers.length || activeTransfers.length ? <div className="rm-transfer-stack">
        {activeCommunityTransfers.filter((request) => !query || [request.product_name, request.offering_store_name, request.requesting_store_name].some((value) => String(value ?? "").toLowerCase().includes(query))).map((request) => {
          const isSource = String(request.offering_store_id) === currentStoreId;
          const termsDone = request.agreement_status === "confirmed";
          const dispatchDone = Boolean(request.dispatched_at) || ["in_transit", "received", "completed"].includes(request.transfer_status);
          const receiptDone = Boolean(request.received_at) || ["received", "completed"].includes(request.transfer_status);
          return <article className="rm-transfer-card" key={`community-active-${request.transfer_id}`}>
            <div className="rm-transfer-head"><div><span className="rm-eyebrow">TRANSFER #{request.transfer_id}</span><h4>{request.product_name}</h4><p>{request.offering_store_name} <span>→</span> {request.requesting_store_name}</p></div><StatusTag status={request.transfer_status}>{request.transfer_status === "in_transit" ? "Dispatched" : request.transfer_status === "preparing" ? "Preparing" : "Accepted"}</StatusTag></div>
            <div className="rm-transfer-meta"><span><b>Quantity</b>{number(request.transfer_quantity || request.agreed_quantity || request.quantity_requested)} {request.unit || "units"}</span><span><b>Batch</b>{request.batch_code || request.batch_id || "—"}</span><span><b>Agreed amount</b>{currency(Number(request.transfer_quantity || request.agreed_quantity || 0) * Number(request.transfer_agreed_unit_price ?? request.agreed_unit_price ?? request.unit_price ?? 0))}</span></div>
            <ol className="rm-progress" aria-label="Transfer progress"><li className="done"><span>1</span><b>Accepted</b></li><li className={termsDone ? "done" : "waiting"}><span>2</span><b>Terms confirmed</b></li><li className={dispatchDone ? "done" : "waiting"}><span>3</span><b>Dispatched</b></li><li className={receiptDone ? "done" : "waiting"}><span>4</span><b>Received</b></li></ol>
            <div className="rm-next-action"><div><b>Next step</b><span>{!termsDone ? "Both stores must confirm the same transfer details." : !dispatchDone ? (isSource ? "Your store must dispatch the agreed stock." : "Waiting for the source store to dispatch.") : !receiptDone ? (isSource ? "Waiting for the destination store to confirm receipt." : "Your store must confirm the received stock.") : "Transfer completed."}</span></div><div className="mm-row-actions">
              {!termsDone && !(isSource ? request.source_confirmed : request.destination_confirmed) && <button type="button" className="mm-button small primary" onClick={() => startAgreement(request)}>Confirm details</button>}
              {termsDone && isSource && ["accepted", "preparing"].includes(request.transfer_status) && <button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal({ transfer_id: request.transfer_id }, "in_transit")}>Mark dispatched</button>}
              {termsDone && !isSource && request.transfer_status === "in_transit" && <button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal({ transfer_id: request.transfer_id }, "received")}>Confirm receipt</button>}
              <button type="button" className="mm-button small light" onClick={() => selectTrackingRequest(request)}>View details</button>
            </div></div>
          </article>;
        })}
        {activeTransfers.filter((transfer) => !query || [transfer.product_name, transfer.from_store_name, transfer.to_store_name].some((value) => String(value ?? "").toLowerCase().includes(query))).map((transfer) => {
          const isSource = String(transfer.from_store) === currentStoreId;
          const termsDone = ["accepted", "preparing", "in_transit", "received", "completed"].includes(transfer.status);
          const dispatchDone = ["in_transit", "received", "completed"].includes(transfer.status);
          const receiptDone = ["received", "completed"].includes(transfer.status);
          return <article className="rm-transfer-card" key={`direct-active-${transfer.transfer_id}`}>
            <div className="rm-transfer-head"><div><span className="rm-eyebrow">TRANSFER #{transfer.transfer_id}</span><h4>{transfer.product_name}</h4><p>{transfer.from_store_name} <span>→</span> {transfer.to_store_name}</p></div><StatusTag status={transfer.status}>{transfer.status === "in_transit" ? "Dispatched" : transfer.status === "preparing" ? "Preparing" : "Accepted"}</StatusTag></div>
            <div className="rm-transfer-meta"><span><b>Quantity</b>{number(transfer.transfer_quantity)} units</span><span><b>Batch</b>{transfer.batch_code || transfer.batch_id || "—"}</span></div>
            <ol className="rm-progress" aria-label="Transfer progress"><li className="done"><span>1</span><b>Accepted</b></li><li className="done"><span>2</span><b>Terms confirmed</b></li><li className={dispatchDone ? "done" : "waiting"}><span>3</span><b>Dispatched</b></li><li className={receiptDone ? "done" : "waiting"}><span>4</span><b>Received</b></li></ol>
            <div className="rm-next-action"><div><b>Next step</b><span>{!dispatchDone ? (isSource ? "Prepare and dispatch the stock." : "Waiting for the source store to dispatch.") : !receiptDone ? (isSource ? "Waiting for the destination store to confirm receipt." : "Your store must confirm the received stock.") : "Transfer completed."}</span></div><div className="mm-row-actions">{isSource && transfer.status === "accepted" && <button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(transfer, "preparing")}>Prepare</button>}{isSource && transfer.status === "preparing" && <button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(transfer, "in_transit")}>Mark dispatched</button>}{!isSource && transfer.status === "in_transit" && <button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(transfer, "received")}>Confirm receipt</button>}<button type="button" className="mm-button small light" onClick={() => selectTrackingRequest(transfer)}>View details</button></div></div>
          </article>;
        })}
      </div> : <EmptyState title="No active transfers" detail="Accepted transfers will appear here until the destination store confirms receipt." />}
    </section>}

    {activeTab === "history" && <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>Redistribution History</h3><p>Completed, rejected and cancelled requests remain available for reference.</p></div><label className="mm-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search history" /></label></div>
      {loading ? <LoadingLine /> : <>
        {communityHistory.filter((row) => !query || [row.product_name, row.offering_store_name, row.requesting_store_name, row.status, row.transfer_status].some((value) => String(value ?? "").toLowerCase().includes(query))).length ? <DataTable rows={communityHistory.filter((row) => !query || [row.product_name, row.offering_store_name, row.requesting_store_name, row.status, row.transfer_status].some((value) => String(value ?? "").toLowerCase().includes(query)))} emptyTitle="No community history" columns={[
          { key: "request_id", label: "Request" }, { key: "product_name", label: "Product" }, { key: "offering_store_name", label: "From" }, { key: "requesting_store_name", label: "To" },
          { key: "agreed_quantity", label: "Quantity", render: (row) => `${number(row.agreed_quantity || row.quantity_requested)} ${row.unit || "units"}` },
          { key: "transfer_status", label: "Result", render: (row) => <StatusTag status={row.transfer_status || row.status}>{communityRequestStatusLabel(row)}</StatusTag> },
          { key: "created_at", label: "Date", render: (row) => dateLabel(row.created_at) },
          { key: "actions", label: "Details", render: (row) => <button type="button" className="mm-button small light" onClick={() => selectTrackingRequest(row)}>View</button> },
        ]} /> : <EmptyState title="No community history" detail="Completed, rejected and cancelled community requests will appear here." />}
        {[...completedTransfers, ...directHistory].filter((row) => !query || [row.product_name, row.from_store_name, row.to_store_name, row.status].some((value) => String(value ?? "").toLowerCase().includes(query))).map((transfer) => <article className="mm-request-card rm-history-card" key={`history-transfer-${transfer.transfer_id}`}><div className="mm-request-card-heading"><div><strong>{transfer.product_name}</strong><span>{transfer.from_store_name} → {transfer.to_store_name}</span></div><StatusTag status={transfer.status}>{transfer.status === "received" || transfer.status === "completed" ? "Completed" : transfer.status === "rejected" ? "Declined" : "Cancelled"}</StatusTag></div><p>Transfer #{transfer.transfer_id} · {number(transfer.transfer_quantity)} units · {dateLabel(transfer.received_at || transfer.created_at)}</p><button type="button" className="mm-button small light" onClick={() => selectTrackingRequest(transfer)}>View details</button></article>)}
      </>}
    </section>}

    {selectedTrackingRequest && <section className="mm-panel rm-detail-panel">
      <div className="mm-panel-heading"><div><span className="rm-eyebrow">REQUEST / TRANSFER DETAILS</span><h3>{selectedTrackingRequest.product_name || "Stock transfer"}</h3><p>{selectedTrackingRequest.offering_store_name || selectedTrackingRequest.from_store_name || "Source store"} → {selectedTrackingRequest.requesting_store_name || selectedTrackingRequest.to_store_name || "Destination store"} · {selectedTrackingRequest.request_id ? `Request #${selectedTrackingRequest.request_id}` : `Transfer #${selectedTrackingRequest.transfer_id}`}</p></div><button type="button" className="mm-close" onClick={closeSelectedDetails} aria-label="Close details">×</button></div>
      <div className="rm-detail-layout"><div className="rm-detail-main">
        <div className="mm-agreement-summary">
          <div><span>Product</span><strong>{selectedTrackingRequest.product_name || "Product"}{selectedTrackingRequest.category ? ` · ${selectedTrackingRequest.category}` : ""}</strong></div>
          <div><span>Batch</span><strong>{selectedTrackingRequest.batch_code || selectedTrackingRequest.batch_id || "Not provided"}</strong></div>
          <div><span>Quantity</span><strong>{number(selectedTrackingRequest.transfer_quantity ?? selectedTrackingRequest.agreed_quantity ?? selectedTrackingRequest.quantity_requested)} {selectedTrackingRequest.unit || "units"}</strong></div>
          <div><span>Unit price</span><strong>{selectedTrackingRequest.transfer_type === "free" ? "Free" : currency(selectedUnitPrice)}</strong></div>
          <div><span>Product cost</span><strong>{selectedTermsConfirmed ? currency(selectedProductCost) : "Awaiting agreement"}</strong></div>
          <div><span>Expiry</span><strong>{dateLabel(selectedTrackingRequest.expiry_date)}</strong></div>
          <div><span>Collection / delivery</span><strong>{selectedTrackingRequest.agreed_fulfillment || selectedTrackingRequest.transfer_agreed_fulfillment || selectedTrackingRequest.preferred_fulfillment || selectedTrackingRequest.fulfillment_option || "Not set"}</strong></div>
          <div><span>Agreed dispatch</span><strong>{selectedDispatchDate ? `${dateLabel(selectedDispatchDate)} · ${String(selectedDispatchTime || "").slice(0, 5) || "Time not set"}` : "Not set"}</strong></div>
        </div>
        {selectedTrackingRequest.request_id && <div className="rm-confirmation-state"><span>Source store: <b>{selectedTrackingRequest.source_confirmed ? "Confirmed" : "Waiting"}</b></span><span>Requesting store: <b>{selectedTrackingRequest.destination_confirmed ? "Confirmed" : "Waiting"}</b></span></div>}
        <ol className="rm-progress rm-detail-progress" aria-label="Transfer progress">
          <li className={(selectedTrackingRequest.request_id ? ["accepted", "completed"].includes(selectedTrackingRequest.status) : ["accepted", "preparing", "in_transit", "received", "completed"].includes(selectedTrackingRequest.status)) ? "done" : "waiting"}><span>1</span><b>Accepted</b></li>
          <li className={selectedTermsConfirmed || ["in_transit", "received", "completed"].includes(selectedTransferStatus) ? "done" : "waiting"}><span>2</span><b>Terms confirmed</b></li>
          <li className={Boolean(selectedTrackingRequest.dispatched_at) || ["in_transit", "received", "completed"].includes(selectedTransferStatus) ? "done" : "waiting"}><span>3</span><b>Dispatched</b></li>
          <li className={Boolean(selectedTrackingRequest.received_at) || ["received", "completed"].includes(selectedTransferStatus) ? "done" : "waiting"}><span>4</span><b>Received</b></li>
        </ol>
        {selectedTrackingRequest.message && <blockquote>{selectedTrackingRequest.message}</blockquote>}
        <div className="mm-row-actions rm-detail-actions">
          {selectedTrackingRequest.request_id && selectedTrackingRequest.status === "pending" && String(selectedTrackingRequest.offering_store_id) === currentStoreId && <><button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => reviewCommunityRequest(selectedTrackingRequest, "accepted")}>Accept request</button><button type="button" className="mm-button small danger" disabled={Boolean(savingKey)} onClick={() => reviewCommunityRequest(selectedTrackingRequest, "rejected")}>Decline</button></>}
          {selectedTrackingRequest.request_id && selectedTrackingRequest.status === "accepted" && selectedTrackingRequest.agreement_status !== "confirmed" && !(String(selectedTrackingRequest.offering_store_id) === currentStoreId ? selectedTrackingRequest.source_confirmed : selectedTrackingRequest.destination_confirmed) && <button type="button" className="mm-button small primary" onClick={() => startAgreement(selectedTrackingRequest)}>Confirm transfer details</button>}
          {selectedTrackingRequest.request_id && selectedTrackingRequest.transfer_id && selectedTrackingRequest.agreement_status === "confirmed" && String(selectedTrackingRequest.offering_store_id) === currentStoreId && ["accepted", "preparing"].includes(selectedTrackingRequest.transfer_status) && <button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal({ transfer_id: selectedTrackingRequest.transfer_id }, "in_transit")}>Mark dispatched</button>}
          {selectedTrackingRequest.request_id && selectedTrackingRequest.transfer_status === "in_transit" && String(selectedTrackingRequest.requesting_store_id) === currentStoreId && <button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal({ transfer_id: selectedTrackingRequest.transfer_id }, "received")}>Confirm receipt</button>}
          {!selectedTrackingRequest.request_id && ["requested", "pending"].includes(selectedTrackingRequest.status) && String(selectedTrackingRequest.to_store) === currentStoreId && <><button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(selectedTrackingRequest, "accepted")}>Accept</button><button type="button" className="mm-button small danger" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(selectedTrackingRequest, "rejected")}>Decline</button></>}
          {!selectedTrackingRequest.request_id && String(selectedTrackingRequest.from_store) === currentStoreId && selectedTrackingRequest.status === "accepted" && <button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(selectedTrackingRequest, "preparing")}>Prepare transfer</button>}
          {!selectedTrackingRequest.request_id && String(selectedTrackingRequest.from_store) === currentStoreId && selectedTrackingRequest.status === "preparing" && <button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(selectedTrackingRequest, "in_transit")}>Mark dispatched</button>}
          {!selectedTrackingRequest.request_id && String(selectedTrackingRequest.to_store) === currentStoreId && selectedTrackingRequest.status === "in_transit" && <button type="button" className="mm-button small primary" disabled={Boolean(savingKey)} onClick={() => updateTransferStatusLocal(selectedTrackingRequest, "received")}>Confirm receipt</button>}
          {selectedTrackingRequest.request_id && selectedTrackingRequest.status === "accepted" && <button type="button" className="mm-button small light" onClick={() => openConversation(selectedTrackingRequest)}>Open private messages</button>}
        </div>
      </div>
      <div className="rm-detail-map"><div className="rm-subheading"><div><h4>Store route</h4><p>Road directions appear only when both stores have saved coordinates.</p></div></div>
        {selectedHasRouteCoordinates ? <><StoreMap source={{ store_id: selectedTrackingRequest.offering_store_id || selectedTrackingRequest.from_store, store_name: selectedTrackingRequest.offering_store_name || selectedTrackingRequest.from_store_name, address: selectedTrackingRequest.offering_store_address || selectedTrackingRequest.from_store_address, latitude: selectedSourceLatitude, longitude: selectedSourceLongitude }} stores={[{ store_id: selectedTrackingRequest.requesting_store_id || selectedTrackingRequest.to_store, store_name: selectedTrackingRequest.requesting_store_name || selectedTrackingRequest.to_store_name, address: selectedTrackingRequest.requesting_store_address || selectedTrackingRequest.to_store_address, latitude: selectedDestinationLatitude, longitude: selectedDestinationLongitude }]} selectedStore={{ store_id: selectedTrackingRequest.requesting_store_id || selectedTrackingRequest.to_store }} routeGeometry={routeData?.geometry} loading={routeLoading} height={300} />{routeData && <p className="mm-route-summary">Road distance: <b>{routeData.distance_km} km</b> · Estimated travel: <b>{Math.round(routeData.duration_minutes)} min</b></p>}{routeError && <p className="mm-route-fallback" role="status">{routeError}</p>}</> : <p className="mm-route-fallback" role="status">{routeError || "Route unavailable because one or both stores have no saved coordinates."}</p>}
      </div></div>
    </section>}

    {selectedMessageRequest && <section className="mm-panel mm-redistribution-messages rm-inline-messages">
      <div className="mm-panel-heading"><div><h3>Private messages · {selectedMessageRequest.product_name}</h3><p>Visible only to the two stores participating in this request.</p></div><button type="button" className="mm-close" onClick={() => setSelectedMessageRequest(null)} aria-label="Close messages">×</button></div>
      <div className="mm-chat-log" role="log" aria-live="polite">{messageLoading ? <span>Loading messages…</span> : conversation.length ? conversation.map((message) => <article key={message.message_id} className={String(message.sender_store_id) === String(stores[0]?.store_id) ? "own" : ""}><strong>{String(message.sender_store_id) === String(stores[0]?.store_id) ? "Your store" : "Other store"}</strong><p>{message.message_text}</p><small>{dateTimeLabel(message.created_at)}</small></article>) : <span>No messages yet. Send a private message to coordinate the transfer.</span>}</div>
      <form className="mm-chat-compose" onSubmit={sendTransferMessage}><textarea rows="2" maxLength="2000" value={messageDraft} onChange={(event) => setMessageDraft(event.target.value)} placeholder="Write a private message" aria-label="Write a private message" /><button type="submit" className="mm-button primary" disabled={!messageDraft.trim() || Boolean(savingKey)}>{savingKey === `message-${selectedMessageRequest.request_id}` ? "Sending…" : "Send message"}</button></form>
    </section>}

    {agreementRequest && agreementValues && <div className="mm-sharing-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setAgreementRequest(null); }}>
      <form className="mm-sharing-dialog mm-sharing-dialog-compact mm-form-grid" onSubmit={submitAgreement} aria-label="Confirm transfer terms">
        <div className="mm-modal-heading"><div><h2>Agree on transfer details</h2><p>{agreementRequest.product_name} · {agreementRequest.offering_store_name} → {agreementRequest.requesting_store_name}</p></div><button type="button" className="mm-close" onClick={() => setAgreementRequest(null)} aria-label="Close">×</button></div>
        <div className="mm-agreement-summary"><div><span>Batch and expiry</span><strong>{agreementRequest.batch_code || agreementRequest.batch_id} · {dateLabel(agreementRequest.expiry_date)}</strong></div><div><span>Requested quantity</span><strong>{number(agreementRequest.quantity_requested)} {agreementRequest.unit || "units"}</strong></div><div><span>Other store's message</span><strong>{agreementRequest.message || "No message provided"}</strong></div></div>
        <label>Final quantity<input type="number" min="1" max={agreementRequest.quantity_requested} required value={agreementValues.agreed_quantity} onChange={(event) => setAgreementValues((current) => ({ ...current, agreed_quantity: event.target.value }))} /></label>
        <label>Price per unit (₹)<input type="number" min="0" step="0.01" required readOnly={agreementRequest.transfer_type === "free"} value={agreementValues.agreed_unit_price} onChange={(event) => setAgreementValues((current) => ({ ...current, agreed_unit_price: event.target.value }))} /></label>
        <label>Collection / delivery<select required value={agreementValues.agreed_fulfillment} onChange={(event) => setAgreementValues((current) => ({ ...current, agreed_fulfillment: event.target.value }))}>{agreementFulfillmentChoices.map((choice) => <option key={choice} value={choice}>{choice === "pickup" ? "Store pickup" : choice === "delivery" ? "Delivery" : "Either"}</option>)}</select></label>
        <label>Proposed dispatch date<input type="date" required value={agreementValues.agreed_dispatch_date} onChange={(event) => setAgreementValues((current) => ({ ...current, agreed_dispatch_date: event.target.value }))} /></label>
        <label>Proposed dispatch time<input type="time" required value={agreementValues.agreed_dispatch_time} onChange={(event) => setAgreementValues((current) => ({ ...current, agreed_dispatch_time: event.target.value }))} /></label>
        <label className="wide">Instructions (optional)<textarea rows="2" maxLength="1000" value={agreementValues.agreement_instructions} onChange={(event) => setAgreementValues((current) => ({ ...current, agreement_instructions: event.target.value }))} /></label>
        <div className="rm-agreement-note">Both stores must confirm the same final terms. Stock is not deducted when you submit this agreement.</div>
        <div className="mm-modal-actions"><button type="button" className="mm-button light" onClick={() => setAgreementRequest(null)}>Cancel</button><button type="submit" className="mm-button primary" disabled={Boolean(savingKey)}>{savingKey === `agreement-${agreementRequest.request_id}` ? "Confirming…" : "Confirm these details"}</button></div>
      </form>
    </div>}
  </div>;
}

// ------------------------------ COMMUNITY ------------------------------
export function LegacyCommunityManagement({ products = [], stores = [], batches = [] }) {
  const [offers, setOffers] = useState([]); const [requests, setRequests] = useState([]); const [loading, setLoading] = useState(true);
  const [communityStores, setCommunityStores] = useState([]);
  const [selectedCommunityStore, setSelectedCommunityStore] = useState(null);
  const [showOffer, setShowOffer] = useState(false); const [requestOffer, setRequestOffer] = useState(null);
  const [offerValues, setOfferValues] = useState({ store_id: stores[0]?.store_id || "", product_id: products[0]?.product_id || "", batch_id: "", quantity_available: "1", unit_price: "0", pickup_deadline: "", notes: "" });
  const [requestValues, setRequestValues] = useState({ requesting_store_id: stores.find((store) => store.store_id !== requestOffer?.store_id)?.store_id || "", quantity_requested: "1", message: "" });
  const [saving, setSaving] = useState(false); const notice = useMessage();
  const [offerSearch, setOfferSearch] = useState("");
  const [requestSearch, setRequestSearch] = useState("");
  async function load() {
    setLoading(true); notice.clear();
    const [offerResponse, requestResponse, storeResponse] = await Promise.allSettled([
      getCommunityOffers(),
      getCommunityRequests(),
      discoverStores(),
    ]);
    if (offerResponse.status === "fulfilled") setOffers(Array.isArray(offerResponse.value.data) ? offerResponse.value.data : []);
    else notice.setError(errorText(offerResponse.reason));
    if (requestResponse.status === "fulfilled") setRequests(Array.isArray(requestResponse.value.data) ? requestResponse.value.data : []);
    else if (offerResponse.status === "fulfilled") notice.setError(errorText(requestResponse.reason));
    if (storeResponse.status === "fulfilled") setCommunityStores(Array.isArray(storeResponse.value.data) ? storeResponse.value.data : []);
    setLoading(false);
  }
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!offerValues.store_id && stores[0]) setOfferValues((current) => ({ ...current, store_id: stores[0].store_id }));
    if (!offerValues.product_id && products[0]) setOfferValues((current) => ({ ...current, product_id: products[0].product_id }));
    const product = products.find((item) => String(item.product_id) === String(offerValues.product_id));
    const firstBatch = batches.find((batch) => String(batch.product_id) === String(offerValues.product_id) && String(batch.store_id) === String(offerValues.store_id) && Number(batch.quantity_remaining) > 0);
    setOfferValues((current) => ({ ...current, batch_id: current.batch_id || firstBatch?.batch_id || "", unit_price: current.unit_price === "0" && product ? String(product.unit_price || 0) : current.unit_price }));
  }, [products, batches, offerValues.product_id, offerValues.store_id]);
  const availableBatches = batches.filter((batch) => String(batch.product_id) === String(offerValues.product_id) && (!offerValues.store_id || String(batch.store_id) === String(offerValues.store_id)) && Number(batch.quantity_remaining) > 0);
  const offerQuery = offerSearch.trim().toLowerCase();
  const requestQuery = requestSearch.trim().toLowerCase();
  const visibleOffers = offers.filter((row) => !offerQuery || [row.product_name, row.store_name, row.store_id, row.status].some((value) => String(value ?? "").toLowerCase().includes(offerQuery)));
  const visibleRequests = requests.filter((row) => !requestQuery || [row.product_name, row.requesting_store_name, row.requesting_store_id, row.requesting_store_address, row.requesting_store_phone, row.message, row.status].some((value) => String(value ?? "").toLowerCase().includes(requestQuery)));
  async function publish(event) {
    event.preventDefault(); setSaving(true); notice.clear();
    try { await publishCommunityOffer({ ...offerValues, quantity_available: Number(offerValues.quantity_available), unit_price: Number(offerValues.unit_price), pickup_deadline: offerValues.pickup_deadline || null, notes: offerValues.notes || null }); setShowOffer(false); await load(); notice.setMessage("Offer published to the store community."); }
    catch (error) { notice.setError(errorText(error)); }
    finally { setSaving(false); }
  }
  async function submitRequest(event) {
    event.preventDefault(); if (!requestOffer) return; setSaving(true); notice.clear();
    try { await requestCommunityOffer(requestOffer.offer_id, { ...requestValues, quantity_requested: Number(requestValues.quantity_requested), message: requestValues.message || null }); setRequestOffer(null); await load(); notice.setMessage("Purchase request submitted to the offering store."); }
    catch (error) { notice.setError(errorText(error)); }
    finally { setSaving(false); }
  }
  async function decide(requestId, status) {
    setSaving(true); notice.clear();
    try { await decideCommunityRequest(requestId, status); await load(); notice.setMessage(`Request ${status}. Accepted quantities are transferred into the requesting store's inventory as a new batch.`); }
    catch (error) { notice.setError(errorText(error)); }
    finally { setSaving(false); }
  }
  return <div className="mm-page">
    <PageHeading title="Store community" description="Share surplus or near-expiry stock with other stores. Review purchase interest and contact the requesting store directly." icon={Store} action={<div className="mm-heading-actions"><button className="mm-button light" type="button" onClick={load} disabled={loading}><RefreshCw size={15} /> Refresh</button><button className="mm-button primary" type="button" onClick={() => setShowOffer((open) => !open)}><Plus size={16} /> Share stock</button></div>} />
    <Notice {...notice} onDismiss={notice.clear} />
    <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>Community store map</h3><p>Browse registered stores geographically and open their community offers.</p></div></div>
      <StoreMap
        source={stores[0] || null}
        stores={communityStores}
        selectedStore={selectedCommunityStore}
        onSelectStore={setSelectedCommunityStore}
        loading={loading}
        height={360}
      />
      {selectedCommunityStore && <div className="mm-route-summary">
        <div><strong>{selectedCommunityStore.store_name}</strong><span>{selectedCommunityStore.store_id} · {selectedCommunityStore.address || "Address unavailable"}</span></div>
        <button type="button" className="mm-button small primary" onClick={() => setOfferSearch(selectedCommunityStore.store_name || "")}>View offers</button>
      </div>}
    </section>
    {showOffer && <section className="mm-panel mm-form-panel"><div className="mm-panel-heading"><div><h3>Publish surplus stock</h3><p>Choose a batch with remaining quantity and set the quantity available to other stores.</p></div><button className="mm-close" type="button" onClick={() => setShowOffer(false)}>×</button></div>
      <form className="mm-form-grid" onSubmit={publish}>
        <label>Offering store<input value={stores[0]?.store_name || "Authenticated store"} readOnly /></label>
        <label>Product<select required value={offerValues.product_id} onChange={(event) => setOfferValues((v) => ({ ...v, product_id: event.target.value, batch_id: "" }))}><option value="">Select product</option>{products.map((product) => <option key={product.product_id} value={product.product_id}>{product.product_name}</option>)}</select></label>
        <label>Source batch<select required value={offerValues.batch_id} onChange={(event) => setOfferValues((v) => ({ ...v, batch_id: event.target.value }))}><option value="">Select batch</option>{availableBatches.map((batch) => <option key={batch.batch_id} value={batch.batch_id}>{batch.batch_code} · {batch.quantity_remaining} remaining · expires {dateLabel(batch.expiry_date)}</option>)}</select></label>
        <label>Quantity offered<input type="number" required min="1" max={availableBatches.find((b) => String(b.batch_id) === String(offerValues.batch_id))?.quantity_remaining || undefined} value={offerValues.quantity_available} onChange={(event) => setOfferValues((v) => ({ ...v, quantity_available: event.target.value }))} /></label>
        <label>Offer price per unit (₹)<input type="number" min="0" step="0.01" required value={offerValues.unit_price} onChange={(event) => setOfferValues((v) => ({ ...v, unit_price: event.target.value }))} /></label>
        <label>Pickup deadline<input type="date" value={offerValues.pickup_deadline} onChange={(event) => setOfferValues((v) => ({ ...v, pickup_deadline: event.target.value }))} /></label>
        <label className="wide">Notes<textarea rows="2" value={offerValues.notes} onChange={(event) => setOfferValues((v) => ({ ...v, notes: event.target.value }))} placeholder="Collection instructions or product condition" /></label>
        <div className="mm-form-actions"><button className="mm-button light" type="button" onClick={() => setShowOffer(false)}>Cancel</button><button className="mm-button primary" type="submit" disabled={saving || availableBatches.length === 0}>{saving ? "Publishing…" : "Publish offer"}</button></div>
      </form>
    </section>}
    {requestOffer && <section className="mm-panel mm-form-panel"><div className="mm-panel-heading"><div><h3>Request {requestOffer.product_name}</h3><p>Offer from {requestOffer.store_name}. {requestOffer.quantity_available} units available.</p></div><button className="mm-close" type="button" onClick={() => setRequestOffer(null)}>×</button></div>
      <form className="mm-form-grid" onSubmit={submitRequest}>
        <label>Your store<input value={stores[0]?.store_name || "Authenticated store"} readOnly /></label>
        <label>Quantity requested<input type="number" required min="1" max={requestOffer.quantity_available} value={requestValues.quantity_requested} onChange={(event) => setRequestValues((v) => ({ ...v, quantity_requested: event.target.value }))} /></label>
        <label className="wide">Message<textarea rows="2" value={requestValues.message} onChange={(event) => setRequestValues((v) => ({ ...v, message: event.target.value }))} placeholder="Optional message to the offering store" /></label>
        <div className="mm-form-actions"><button className="mm-button light" type="button" onClick={() => setRequestOffer(null)}>Cancel</button><button className="mm-button primary" type="submit" disabled={saving}>{saving ? "Submitting…" : "Submit request"}</button></div>
      </form>
    </section>}
    <section className="mm-panel">
      <div className="mm-panel-heading">
        <div><h3>Stock shared with other stores</h3><p>Open offers available for another store to request or purchase.</p></div>
        <div className="mm-panel-tools"><label className="mm-search"><Search size={16} /><input value={offerSearch} onChange={(event) => setOfferSearch(event.target.value)} placeholder="Search product or offering store" /></label><button className="mm-button light" type="button" onClick={load} disabled={loading}><RefreshCw size={14} /> Refresh</button></div>
      </div>
      {loading ? <LoadingLine text="Loading available stock…" /> : <DataTable rows={visibleOffers} emptyTitle="No stock has been shared yet" emptyDetail="Publish an offer when a batch is available for another store." columns={[
        { key: "product_name", label: "Product", render: (row) => <strong>{row.product_name || row.product_id}</strong> },
        { key: "store_name", label: "Offering store", render: (row) => <div className="mm-store-contact"><strong>{row.store_name || row.store_id}</strong><span>{row.store_id}</span></div> },
        { key: "quantity_available", label: "Available" },
        { key: "unit_price", label: "Price / unit", render: (row) => currency(row.unit_price) },
        { key: "expiry_date", label: "Expires", render: (row) => dateLabel(row.expiry_date) },
        { key: "status", label: "Status", render: (row) => <StatusTag status={row.status} /> },
        { key: "action", label: "Action", render: (row) => row.status === "open" && Number(row.quantity_available) > 0 ? <button type="button" className="mm-button small primary" disabled={!stores.some((store) => String(store.store_id) !== String(row.store_id))} onClick={() => { setRequestOffer(row); setRequestValues({ requesting_store_id: stores.find((store) => String(store.store_id) !== String(row.store_id))?.store_id || "", quantity_requested: "1", message: "" }); }}>Request stock</button> : <span className="mm-muted">Unavailable</span> },
      ]} />}
    </section>
    <section className="mm-panel">
      <div className="mm-panel-heading">
        <div><h3>Purchase requests from other stores</h3><p>Review the interested store, address, phone number, requested item and quantity.</p></div>
        <label className="mm-search"><Search size={16} /><input value={requestSearch} onChange={(event) => setRequestSearch(event.target.value)} placeholder="Search store, product or phone" /></label>
      </div>
      {loading ? <LoadingLine text="Loading purchase requests…" /> : <DataTable rows={visibleRequests} emptyTitle="No purchase requests received" emptyDetail="Requests from interested stores will appear here with their contact details." columns={[
        { key: "product_name", label: "Requested item", render: (row) => <strong>{row.product_name || "Product"}</strong> },
        { key: "requesting_store", label: "Interested store", render: (row) => <div className="mm-store-contact"><strong>{row.requesting_store_name || row.requesting_store_id}</strong><span>Store ID: {row.requesting_store_id}</span><span>{row.requesting_store_address || "Address not available"}</span>{row.requesting_store_phone ? <a href={`tel:${row.requesting_store_phone}`}>{row.requesting_store_phone}</a> : <span>Phone not available</span>}</div> },
        { key: "quantity_requested", label: "Quantity" },
        { key: "message", label: "Message", render: (row) => row.message || <span className="mm-muted">No message</span> },
        { key: "status", label: "Status", render: (row) => <StatusTag status={row.status} /> },
        { key: "action", label: "Review", render: (row) => row.status === "pending" ? <div className="mm-row-actions"><button className="mm-button small primary" type="button" disabled={saving} onClick={() => decide(row.request_id, "accepted")}>Accept</button><button className="mm-button small danger" type="button" disabled={saving} onClick={() => decide(row.request_id, "rejected")}>Reject</button></div> : <span className="mm-muted">Reviewed</span> },
      ]} />}
    </section>
    <p className="mm-footnote">Community persistence requires the one-time SQL migration in <code>backend/sql/manager_modules.sql</code>.</p>
  </div>;
}

export function CommunityManagement({ products = [], stores = [], batches = [], onNavigate = () => {} }) {
  const [offers, setOffers] = useState([]);
  const [requests, setRequests] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showOffer, setShowOffer] = useState(false);
  const [interestOffer, setInterestOffer] = useState(null);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [transferType, setTransferType] = useState("all");
  const [listingStatus, setListingStatus] = useState("available");
  const [nearExpiryOnly, setNearExpiryOnly] = useState(false);
  const [sort, setSort] = useState("latest");
  const [offerValues, setOfferValues] = useState({
    product_id: products[0]?.product_id || "",
    batch_id: "",
    quantity_available: "1",
    unit: "kg",
    transfer_type: "for_sale",
    unit_price: "0",
    pickup_deadline: "",
    description: "",
  });
  const [interestQuantity, setInterestQuantity] = useState("1");
  const [interestMessage, setInterestMessage] = useState("");
  const notice = useMessage();

  async function load() {
    setLoading(true);
    notice.clear();
    try {
      const [feed, interestRows, notificationRows] = await Promise.all([
        getCommunityFeed({
          search: search.trim() || undefined,
          category: category !== "all" ? category : undefined,
          transfer_type: transferType !== "all" ? transferType : undefined,
          listing_status: listingStatus,
          near_expiry: nearExpiryOnly,
          sort,
        }),
        getCommunityRequests(),
        getCommunityNotifications(),
      ]);
      setOffers(Array.isArray(feed.data) ? feed.data : []);
      setRequests(Array.isArray(interestRows.data) ? interestRows.data : []);
      setNotifications(Array.isArray(notificationRows.data) ? notificationRows.data : []);
    } catch (error) {
      notice.setError(errorText(error));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, [search, category, transferType, listingStatus, nearExpiryOnly, sort]);
  useEffect(() => {
    if (!offerValues.product_id && products[0]) {
      setOfferValues((current) => ({ ...current, product_id: products[0].product_id }));
    }
  }, [products]);
  useEffect(() => {
    const firstBatch = batches.find((batch) =>
      String(batch.product_id) === String(offerValues.product_id)
      && (!stores[0] || String(batch.store_id) === String(stores[0].store_id))
      && Number(batch.quantity_remaining) > 0
    );
    setOfferValues((current) => ({
      ...current,
      batch_id: current.batch_id || firstBatch?.batch_id || "",
      unit: products.find((product) => String(product.product_id) === String(offerValues.product_id))?.unit || current.unit,
    }));
  }, [batches, offerValues.product_id, products, stores]);
  useEffect(() => {
    const timer = window.setInterval(async () => {
      try {
        const response = await getCommunityNotifications();
        setNotifications(Array.isArray(response.data) ? response.data : []);
      } catch {
        // Keep the last successfully loaded notifications visible.
      }
    }, 30000);
    return () => window.clearInterval(timer);
  }, []);

  const availableBatches = batches.filter((batch) =>
    String(batch.product_id) === String(offerValues.product_id)
    && (!stores[0] || String(batch.store_id) === String(stores[0].store_id))
    && Number(batch.quantity_remaining) > 0
  );
  const categories = ["all", ...Array.from(new Set(products.map((product) => product.category).filter(Boolean)))];
  const unreadCount = notifications.filter((notification) => !notification.is_read).length;
  const submittedRequests = requests.filter((request) =>
    String(request.requesting_store_id) === String(stores[0]?.store_id)
  );
  const incomingRequests = requests.filter((request) =>
    String(request.offering_store_id) === String(stores[0]?.store_id)
  );

  async function publish(event) {
    event.preventDefault();
    setSaving(true);
    notice.clear();
    try {
      await publishCommunityOffer({
        product_id: offerValues.product_id,
        batch_id: offerValues.batch_id,
        quantity_available: Number(offerValues.quantity_available),
        unit: offerValues.unit,
        transfer_type: offerValues.transfer_type,
        unit_price: offerValues.transfer_type === "free" ? 0 : Number(offerValues.unit_price),
        pickup_deadline: offerValues.pickup_deadline || null,
        description: offerValues.description || null,
        notes: offerValues.description || null,
      });
      setShowOffer(false);
      await load();
      notice.setMessage("Product offer published to the global community.");
    } catch (error) {
      notice.setError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function submitInterest(event) {
    event.preventDefault();
    if (!interestOffer) return;
    setSaving(true);
    notice.clear();
    try {
      await requestCommunityOffer(interestOffer.offer_id, {
        quantity_requested: Number(interestQuantity),
        message: interestMessage || null,
      });
      setInterestOffer(null);
      setInterestQuantity("1");
      setInterestMessage("");
      await load();
      notice.setMessage(`Interest request sent to ${interestOffer.store_name}.`);
    } catch (error) {
      notice.setError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function deactivateOffer(offer) {
    if (!window.confirm("Mark this product listing unavailable?")) return;
    setSaving(true);
    notice.clear();
    try {
      await updateCommunityOffer(offer.offer_id, { listing_status: "unavailable" });
      await load();
      notice.setMessage("Product listing marked unavailable.");
    } catch (error) {
      notice.setError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function decideIncoming(request, status) {
    setSaving(true);
    notice.clear();
    try {
      await decideCommunityRequest(request.request_id, status);
      await load();
      notice.setMessage(`Interest request ${status}.`);
    } catch (error) {
      notice.setError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function confirmIncomingAgreement(request) {
    setSaving(true);
    notice.clear();
    try {
      await confirmCommunityAgreement(request.request_id, {
        agreed_quantity: Number(request.agreed_quantity || request.quantity_requested),
        agreed_unit_price: Number(request.agreed_unit_price ?? request.unit_price ?? 0),
      });
      await load();
      notice.setMessage("Agreement confirmation recorded.");
    } catch (error) {
      notice.setError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function openNotification(notification) {
    await markCommunityNotificationRead(notification.notification_id).catch(() => {});
    setNotificationOpen(false);
    if (notification.interest_id) {
      localStorage.setItem("zerowastenet_interest_request_id", String(notification.interest_id));
      onNavigate("redistribution");
    }
  }

  return <div className="mm-page mm-community-page">
    <PageHeading title="Store Community" description="Discover. Share. Redistribute." icon={Store}
      action={<div className="mm-community-actions">
        <div className="mm-notification-wrap">
          <button type="button" className="mm-notification-button" aria-label={`${unreadCount} unread notifications`} onClick={() => setNotificationOpen((open) => !open)}>
            <Bell size={18} />{unreadCount > 0 && <span>{unreadCount}</span>}
          </button>
          {notificationOpen && <div className="mm-notification-panel">
            <div className="mm-notification-heading"><strong>Notifications</strong><span>{unreadCount} unread</span></div>
            {notifications.length === 0 ? <div className="mm-empty"><strong>No notifications</strong><span>Interest requests will appear here.</span></div> : notifications.map((notification) => <article className={notification.is_read ? "" : "unread"} key={notification.notification_id}>
              <strong>{notification.title}</strong>
              <p>{notification.body}</p>
              <small>{dateLabel(notification.created_at)}</small>
              {notification.interest_id && <button type="button" className="mm-button small primary" onClick={() => openNotification(notification)}>View request</button>}
            </article>)}
          </div>}
        </div>
        <button type="button" className="mm-button primary" onClick={() => setShowOffer(true)}><Plus size={16} /> Share Product</button>
      </div>}
    />
    <Notice {...notice} onDismiss={notice.clear} />
    <section className="mm-community-toolbar">
      <label className="mm-search mm-community-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search product, category, store or city" /></label>
      <label className="mm-select-field">Category<select value={category} onChange={(event) => setCategory(event.target.value)}>{categories.map((item) => <option key={item} value={item}>{item === "all" ? "All categories" : item}</option>)}</select></label>
      <label className="mm-select-field">Transfer<select value={transferType} onChange={(event) => setTransferType(event.target.value)}><option value="all">All products</option><option value="free">Free Transfer</option><option value="for_sale">For Sale</option></select></label>
      <label className="mm-select-field">Availability<select value={listingStatus} onChange={(event) => setListingStatus(event.target.value)}><option value="available">Available</option><option value="all">All statuses</option></select></label>
      <label className="mm-checkbox"><input type="checkbox" checked={nearExpiryOnly} onChange={(event) => setNearExpiryOnly(event.target.checked)} /> Near-Expiry Offers</label>
      <label className="mm-select-field">Sort<select value={sort} onChange={(event) => setSort(event.target.value)}><option value="latest">Latest posts</option><option value="lowest_price">Lowest price</option><option value="highest_quantity">Highest quantity</option><option value="earliest_expiry">Earliest expiry</option></select></label>
    </section>
    {showOffer && <section className="mm-panel mm-form-panel">
      <div className="mm-panel-heading"><div><h3>Share a product</h3><p>Publish surplus inventory without changing physical stock.</p></div><button type="button" className="mm-close" onClick={() => setShowOffer(false)}>×</button></div>
      <form className="mm-form-grid" onSubmit={publish}>
        <label>Product<select required value={offerValues.product_id} onChange={(event) => setOfferValues((v) => ({ ...v, product_id: event.target.value, batch_id: "" }))}><option value="">Select product</option>{products.map((product) => <option key={product.product_id} value={product.product_id}>{product.product_name}</option>)}</select></label>
        <label>Batch<select required value={offerValues.batch_id} onChange={(event) => setOfferValues((v) => ({ ...v, batch_id: event.target.value }))}><option value="">Select batch</option>{availableBatches.map((batch) => <option key={batch.batch_id} value={batch.batch_id}>{batch.batch_code} · {batch.quantity_remaining} remaining · expires {dateLabel(batch.expiry_date)}</option>)}</select></label>
        <label>Quantity to share<input type="number" required min="1" max={availableBatches.find((batch) => String(batch.batch_id) === String(offerValues.batch_id))?.quantity_remaining || undefined} value={offerValues.quantity_available} onChange={(event) => setOfferValues((v) => ({ ...v, quantity_available: event.target.value }))} /></label>
        <label>Unit<input required value={offerValues.unit} onChange={(event) => setOfferValues((v) => ({ ...v, unit: event.target.value }))} /></label>
        <label>Transfer type<select value={offerValues.transfer_type} onChange={(event) => setOfferValues((v) => ({ ...v, transfer_type: event.target.value }))}><option value="for_sale">For Sale</option><option value="free">Free Transfer</option></select></label>
        <label>Price per unit (₹)<input type="number" required={offerValues.transfer_type === "for_sale"} disabled={offerValues.transfer_type === "free"} min="0" step="0.01" value={offerValues.transfer_type === "free" ? "0" : offerValues.unit_price} onChange={(event) => setOfferValues((v) => ({ ...v, unit_price: event.target.value }))} /></label>
        <label>Expiry date<input type="date" readOnly value={availableBatches.find((batch) => String(batch.batch_id) === String(offerValues.batch_id))?.expiry_date?.slice(0, 10) || ""} /></label>
        <label>Pickup deadline<input type="date" value={offerValues.pickup_deadline} onChange={(event) => setOfferValues((v) => ({ ...v, pickup_deadline: event.target.value }))} /></label>
        <label className="wide">Description<textarea rows="3" value={offerValues.description} onChange={(event) => setOfferValues((v) => ({ ...v, description: event.target.value }))} placeholder="Describe the product or collection details" /></label>
        <div className="mm-form-actions"><button type="button" className="mm-button light" onClick={() => setShowOffer(false)}>Cancel</button><button type="submit" className="mm-button primary" disabled={saving || !offerValues.batch_id}>{saving ? "Publishing…" : "Publish listing"}</button></div>
      </form>
    </section>}
    {interestOffer && <section className="mm-panel mm-form-panel">
      <div className="mm-panel-heading"><div><h3>Interested in {interestOffer.product_name}</h3><p>Send an interest request to {interestOffer.store_name}. This does not reserve or transfer stock.</p></div><button type="button" className="mm-close" onClick={() => setInterestOffer(null)}>×</button></div>
      <form className="mm-form-grid" onSubmit={submitInterest}>
        <label>Requested quantity<input type="number" required min="1" max={interestOffer.quantity_available} value={interestQuantity} onChange={(event) => setInterestQuantity(event.target.value)} /></label>
        <label>Available quantity<input readOnly value={`${interestOffer.quantity_available} ${interestOffer.unit || ""}`} /></label>
        <label className="wide">Message<textarea rows="3" value={interestMessage} onChange={(event) => setInterestMessage(event.target.value)} placeholder="Optional quantity or pickup details" /></label>
        <div className="mm-form-actions"><button type="button" className="mm-button light" onClick={() => setInterestOffer(null)}>Cancel</button><button type="submit" className="mm-button primary" disabled={saving}>{saving ? "Sending…" : "Send interest"}</button></div>
      </form>
    </section>}
    {loading ? <LoadingLine text="Loading community posts…" /> : offers.length === 0 ? <section className="mm-panel"><EmptyState title="No product posts found" detail="Try clearing filters or publishing a product." /></section> : <section className="mm-community-feed">
      {offers.map((offer) => {
        const ownListing = String(offer.store_id) === String(stores[0]?.store_id);
        const activeRequest = requests.find((request) => String(request.offer_id) === String(offer.offer_id));
        return <article className="mm-community-card" key={offer.offer_id}>
          <div className="mm-community-card-head"><div><strong>{offer.store_name || "Registered store"}</strong><span>{offer.city || "City unavailable"} · {offer.address || "Address unavailable"}</span></div><div className="mm-community-statuses"><StatusTag status={offer.listing_status || "available"} /><StatusTag status={offer.transfer_type === "free" ? "free" : "for_sale"} /></div></div>
          <div className="mm-community-card-body"><h3>{offer.product_name || "Product"}</h3><dl>
            <div><dt>Category</dt><dd>{offer.category || "Other"}</dd></div>
            <div><dt>Available</dt><dd>{offer.quantity_available} {offer.unit || ""}</dd></div>
            <div><dt>Price</dt><dd>{offer.transfer_type === "free" ? "Free transfer" : `${currency(offer.unit_price)} / ${offer.unit || "unit"}`}</dd></div>
            <div><dt>Expiry</dt><dd>{dateLabel(offer.expiry_date)}</dd></div>
          </dl>{offer.description && <p>{offer.description}</p>}</div>
          <div className="mm-community-card-actions">
            {ownListing ? <button type="button" className="mm-button light" onClick={() => deactivateOffer(offer)}>Mark unavailable</button> : activeRequest ? <button type="button" className="mm-button light" disabled>Interest: {activeRequest.status}</button> : <button type="button" className="mm-button primary" onClick={() => { setInterestOffer(offer); setInterestQuantity("1"); }}>Interested</button>}
          </div>
        </article>;
      })}
    </section>}
    {incomingRequests.length > 0 && <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>Incoming interest requests</h3><p>Accept a request, then confirm the final quantity and price with both stores.</p></div></div>
      <DataTable rows={incomingRequests} emptyTitle="No incoming requests" emptyDetail="Requests for your listings will appear here." columns={[
        { key: "product_name", label: "Product" },
        { key: "requesting_store_name", label: "Interested store" },
        { key: "quantity_requested", label: "Requested" },
        { key: "message", label: "Message", render: (row) => row.message || "No message" },
        { key: "status", label: "Status", render: (row) => <StatusTag status={row.status} /> },
        { key: "agreement", label: "Agreement", render: (row) => row.agreement_status === "confirmed" ? <StatusTag status="completed">Confirmed</StatusTag> : row.status === "accepted" ? <button type="button" className="mm-button small primary" disabled={saving} onClick={() => confirmIncomingAgreement(row)}>{row.source_confirmed ? "Confirmed" : "Confirm terms"}</button> : <span className="mm-muted">Awaiting review</span> },
        { key: "review", label: "Review", render: (row) => row.status === "pending" ? <div className="mm-row-actions"><button type="button" className="mm-button small primary" disabled={saving} onClick={() => decideIncoming(row, "accepted")}>Accept</button><button type="button" className="mm-button small danger" disabled={saving} onClick={() => decideIncoming(row, "rejected")}>Reject</button></div> : <span className="mm-muted">Reviewed</span> },
      ]} />
    </section>}
    {submittedRequests.length > 0 && <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>Submitted interest requests</h3><p>Track requests sent to other stores.</p></div></div>
      <DataTable rows={submittedRequests} emptyTitle="No submitted interest" emptyDetail="Interest requests will appear here." columns={[
        { key: "product_name", label: "Product" },
        { key: "offering_store_name", label: "Store" },
        { key: "quantity_requested", label: "Requested" },
        { key: "status", label: "Status", render: (row) => <StatusTag status={row.status} /> },
        { key: "agreement_status", label: "Agreement", render: (row) => row.agreement_status === "confirmed" ? <StatusTag status="completed">Confirmed</StatusTag> : row.status === "accepted" ? <button type="button" className="mm-button small primary" disabled={saving} onClick={() => confirmIncomingAgreement(row)}>{row.destination_confirmed ? "Confirmed" : "Confirm terms"}</button> : <span className="mm-muted">Not started</span> },
        { key: "created_at", label: "Sent", render: (row) => dateLabel(row.created_at) },
      ]} />
    </section>}
  </div>;
}

// ------------------------------ STAFF ------------------------------
export function StaffManagement({ stores = [] }) {
  const [staff, setStaff] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [createdStaff, setCreatedStaff] = useState(null);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [values, setValues] = useState({ full_name: "", email: "", phone: "", password: "" });
  const notice = useMessage();
  const assignedStore = stores[0] || null;

  async function load() {
    setLoading(true);
    notice.clear();
    try {
      const response = await getStaff();
      setStaff(Array.isArray(response.data) ? response.data : []);
    } catch (error) { notice.setError(errorText(error)); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);
  async function submit(event) {
    event.preventDefault();
    setSaving(true);
    notice.clear();
    try {
      const response = await createStaff({
        full_name: values.full_name.trim(),
        email: values.email.trim(),
        phone: values.phone.trim(),
        password: values.password,
      });
      setCreatedStaff(response.data);
      setValues({ full_name: "", email: "", phone: "", password: "" });
      await load();
    } catch (error) { notice.setError(errorText(error)); }
    finally { setSaving(false); }
  }
  function closeCreatePage() {
    setShowForm(false);
    setCreatedStaff(null);
    notice.clear();
  }
  async function toggle(member) {
    setSaving(true);
    notice.clear();
    try {
      await updateStaffStatus(member.user_id, !member.is_active);
      await load();
      notice.setMessage(`${member.full_name} active status updated.`);
    } catch (error) { notice.setError(errorText(error)); }
    finally { setSaving(false); }
  }

  const activeCount = staff.filter((member) => member.is_active).length;
  const unassignedCount = staff.filter((member) => !member.store_id).length;
  const query = search.trim().toLowerCase();
  const visibleStaff = staff.filter((member) => {
    const searchable = [member.full_name, member.email, member.phone, member.user_id, member.role, member.store_id,
      stores.find((store) => String(store.store_id) === String(member.store_id))?.store_name].join(" ").toLowerCase();
    const matchesSearch = !query || searchable.includes(query);
    const matchesStatus = filter === "all" || (filter === "active" ? member.is_active : !member.is_active);
    return matchesSearch && matchesStatus;
  });

  return <div className="mm-page">
    <PageHeading title="Staff management" description="Create staff login accounts for your store and manage team access." icon={Users} action={!showForm && <div className="mm-heading-actions"><button className="mm-button light" type="button" onClick={load} disabled={loading}><RefreshCw size={15} /> Refresh</button><button className="mm-button primary" type="button" onClick={() => { setCreatedStaff(null); setShowForm(true); }}><Plus size={16} /> Add staff member</button></div>} />
    <Notice {...notice} onDismiss={notice.clear} />
    {showForm ? (
      <section className="mm-panel mm-form-panel">
        {createdStaff ? (
          <>
            <div className="mm-panel-heading"><div><h3>Staff account created</h3><p>Share the staff login email and initial password with the new team member securely.</p></div></div>
            <div className="mm-stat-grid">
              <StatCard label="Staff name" value={createdStaff.full_name} note="Staff account" icon={Users} />
              <StatCard label="Email" value={createdStaff.email} note="Use this email to log in" icon={Users} />
              <StatCard label="Phone number" value={createdStaff.phone} note="Contact number" icon={Users} />
              <StatCard label="Store ID" value={createdStaff.store_id} note="Assigned automatically from your manager account" icon={Store} />
            </div>
            <div className="mm-panel-heading"><div><h3>Staff ID</h3><p>{createdStaff.staff_id}</p></div></div>
            <div className="mm-form-actions">
              <button type="button" className="mm-button light" onClick={closeCreatePage}>Back to staff directory</button>
              <button type="button" className="mm-button primary" onClick={() => { setCreatedStaff(null); notice.clear(); }}>Add another staff member</button>
            </div>
          </>
        ) : (
          <>
            <div className="mm-panel-heading"><div><h3>Add staff member</h3><p>The staff account will be assigned to your store automatically. They can sign in through the Staff Login page.</p></div><button type="button" className="mm-close" onClick={closeCreatePage} aria-label="Close form">×</button></div>
            {!assignedStore ? <EmptyState title="Store profile is unavailable" detail="Refresh the manager workspace and try again after the assigned store loads." /> : (
              <form className="mm-form-grid" onSubmit={submit}>
                <label>Full name<input required minLength="2" maxLength="120" value={values.full_name} onChange={(event) => setValues((current) => ({ ...current, full_name: event.target.value }))} /></label>
                <label>Email<input required type="email" maxLength="255" autoComplete="email" value={values.email} onChange={(event) => setValues((current) => ({ ...current, email: event.target.value }))} /></label>
                <label>Phone number<input required type="tel" minLength="7" maxLength="20" autoComplete="tel" value={values.phone} onChange={(event) => setValues((current) => ({ ...current, phone: event.target.value }))} /></label>
                <label>Initial password<input required type="password" minLength="8" maxLength="128" autoComplete="new-password" value={values.password} onChange={(event) => setValues((current) => ({ ...current, password: event.target.value }))} /></label>
                <label className="wide">Assigned store<input value={`${assignedStore.store_name} (${assignedStore.store_id})`} readOnly /></label>
                <div className="mm-form-actions"><button type="button" className="mm-button light" onClick={closeCreatePage} disabled={saving}>Cancel</button><button type="submit" className="mm-button primary" disabled={saving}>{saving ? "Creating…" : "Create staff account"}</button></div>
              </form>
            )}
          </>
        )}
      </section>
    ) : <>
    <section className="mm-stat-grid">
      <StatCard label="Staff profiles" value={loading ? "—" : number(staff.length)} note="Profiles with staff role" icon={Users} />
      <StatCard label="Active staff" value={loading ? "—" : number(activeCount)} note="Marked active in profiles" icon={CheckCircle2} tone="green" />
      <StatCard label="Inactive staff" value={loading ? "—" : number(staff.length - activeCount)} note="Can be reactivated" icon={XCircle} tone="orange" />
      <StatCard label="Unassigned staff" value={loading ? "—" : number(unassignedCount)} note="Need a store assignment" icon={Store} tone="blue" />
    </section>
    <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>Staff directory</h3><p>Search by name, email, phone, staff ID or assigned store.</p></div><div className="mm-panel-tools"><label className="mm-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search staff directory" /></label><button className="mm-button light" type="button" onClick={load} disabled={loading}><RefreshCw size={15} /> Refresh</button></div></div>
      <div className="mm-filter-row" role="group" aria-label="Filter staff status">
        {[{ id: "all", label: "All staff", count: staff.length }, { id: "active", label: "Active", count: activeCount }, { id: "inactive", label: "Inactive", count: staff.length - activeCount }].map((item) => <button type="button" key={item.id} className={`mm-filter ${filter === item.id ? "active" : ""}`} onClick={() => setFilter(item.id)}>{item.label}<span>{item.count}</span></button>)}
      </div>
      {loading ? <LoadingLine /> : <DataTable rows={visibleStaff} emptyTitle={staff.length ? "No staff match your search" : "No staff profiles found"} emptyDetail={staff.length ? "Try another name, email or status filter." : "Create a staff account to add a team member to the directory."} columns={[
        { key: "staff_id", label: "Staff ID", render: (row) => <span className="mm-muted">{row.user_id}</span> },
        { key: "full_name", label: "Staff member", render: (row) => <strong>{row.full_name}</strong> },
        { key: "email", label: "Email", render: (row) => row.email || <span className="mm-muted">Managed by Supabase Auth</span> },
        { key: "phone", label: "Phone", render: (row) => row.phone || <span className="mm-muted">Not provided</span> },
        { key: "store_id", label: "Assigned store", render: (row) => stores.find((store) => String(store.store_id) === String(row.store_id))?.store_name || row.store_id || <StatusTag status="pending">Not assigned</StatusTag> },
        { key: "role", label: "Role", render: (row) => <StatusTag status={row.role} /> },
        { key: "is_active", label: "Status", render: (row) => <StatusTag status={row.is_active ? "active" : "inactive"}>{row.is_active ? "Active" : "Inactive"}</StatusTag> },
        { key: "action", label: "Access", render: (row) => <button type="button" className={`mm-button small ${row.is_active ? "danger" : "primary"}`} disabled={saving} onClick={() => toggle(row)}>{row.is_active ? "Set inactive" : "Set active"}</button> },
      ]} />}
    </section>
    <p className="mm-footnote">Staff accounts use the same assigned store as the manager who creates them. Staff IDs are the Supabase Auth user IDs.</p>
    </>}
  </div>;
}

// ------------------------------ SETTINGS ------------------------------
export function SettingsManagement({ stores = [], storesLoading = false, onRefresh = () => {} }) {
  const [storeId, setStoreId] = useState(stores[0]?.store_id || "");
  const [values, setValues] = useState({
    store_name: "",
    address: "",
    city: "",
    state: "",
    postal_code: "",
    phone: "",
    latitude: "",
    longitude: "",
    selected_address: "",
    place_id: "",
  });
  const [saving, setSaving] = useState(false); const notice = useMessage();
  const [locationResults, setLocationResults] = useState([]);
  const [locationLoading, setLocationLoading] = useState(false);
  const selected = stores.find((store) => String(store.store_id) === String(storeId));
  useEffect(() => {
    if (!storeId && stores[0]) setStoreId(stores[0].store_id);
  }, [storeId, stores]);
  useEffect(() => {
    if (selected) setValues({
      store_name: selected.store_name || "",
      address: selected.address || "",
      city: selected.city || "",
      state: selected.state || "",
      postal_code: selected.postal_code || "",
      phone: selected.phone || "",
      latitude: selected.latitude ?? "",
      longitude: selected.longitude ?? "",
      selected_address: selected.address || "",
      place_id: selected.place_id || "",
    });
  }, [storeId, stores]);
  async function searchLocation() {
    if (!values.address.trim()) return;
    setLocationLoading(true); notice.clear();
    try {
      const response = await geocodeStoreAddress(values.address);
      setLocationResults(Array.isArray(response.data?.results) ? response.data.results : []);
      if (!response.data?.results?.length) notice.setError("No matching location was found.");
    } catch (error) {
      notice.setError(errorText(error));
    } finally {
      setLocationLoading(false);
    }
  }
  function chooseLocationResult(result) {
    const address = result.address || {};
    setLocationResults([]);
    setValues((current) => ({
      ...current,
      latitude: String(result.latitude),
      longitude: String(result.longitude),
      selected_address: result.display_name || current.address,
      address: current.address || result.display_name || "",
      city: address.city || address.town || address.village || current.city,
      state: address.state || current.state,
      postal_code: address.postcode || current.postal_code,
      place_id: result.place_id,
    }));
  }
  async function selectMapPosition(position) {
    const [latitude, longitude] = position;
    setValues((current) => ({ ...current, latitude: String(latitude), longitude: String(longitude) }));
    try {
      const response = await reverseGeocodeStoreLocation(latitude, longitude);
      const address = response.data?.address || {};
      setValues((current) => ({
        ...current,
        selected_address: response.data?.display_name || current.selected_address,
        address: response.data?.display_name || current.address,
        city: address.city || address.town || address.village || current.city,
        state: address.state || current.state,
        postal_code: address.postcode || current.postal_code,
        place_id: response.data?.place_id || current.place_id,
      }));
    } catch {
      // Coordinates remain usable if reverse geocoding is unavailable.
    }
  }
  function useCurrentLocation() {
    if (!navigator.geolocation) {
      notice.setError("This browser does not support current-location access.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => selectMapPosition([coords.latitude, coords.longitude]),
      () => notice.setError("Current location could not be obtained. Search or select the location manually."),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
    );
  }
  async function submit(event) {
    event.preventDefault(); if (!selected) return; setSaving(true); notice.clear();
    if (!values.address.trim()) {
      setSaving(false);
      notice.setError("Enter or select a valid store address.");
      return;
    }
    const latitude = values.latitude === "" ? null : Number(values.latitude);
    const longitude = values.longitude === "" ? null : Number(values.longitude);
    if (latitude === null || longitude === null || !Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      setSaving(false);
      notice.setError("Search or select a valid location on the map before saving.");
      return;
    }
    const payload = {
      store_name: values.store_name,
      address: values.selected_address || values.address,
      phone: values.phone,
      city: values.city || null,
      state: values.state || null,
      postal_code: values.postal_code || null,
      place_id: values.place_id || null,
      latitude,
      longitude,
    };
    try { await updateStore(storeId, payload); notice.setMessage("Store settings updated."); await onRefresh(); }
    catch (error) { notice.setError(errorText(error)); }
    finally { setSaving(false); }
  }
  return <div className="mm-page">
    <PageHeading title="Settings" description="Maintain the store profile used on receipts, staff assignments and store-to-store purchase requests." icon={Settings} />
    <Notice {...notice} onDismiss={notice.clear} />
    <section className="mm-panel mm-settings-panel">
      <div className="mm-panel-heading"><div><h3>Appearance</h3><p>Choose the theme for this browser. Your preference remains saved after sign-out.</p></div></div>
      <ThemePreferenceControl />
    </section>
    <section className="mm-panel mm-settings-panel">
      <div className="mm-panel-heading"><div><h3>Store profile</h3><p>Keep the contact and location details accurate so other stores can reach you when they submit or receive a purchase request.</p></div></div>
      {storesLoading ? <LoadingLine text="Loading store profile…" /> : stores.length === 0 ? <EmptyState title="No store profile available" detail="A store profile must be connected before these settings can be edited." /> : <form className="mm-form-grid" onSubmit={submit}>
        <label className="wide">Assigned store<input value={stores[0] ? `${stores[0].store_name} (${stores[0].store_id})` : "Authenticated store unavailable"} readOnly /></label>
        <label>Store name<input required minLength="2" value={values.store_name} onChange={(event) => setValues((v) => ({ ...v, store_name: event.target.value }))} /></label>
        <label>Phone<input value={values.phone} onChange={(event) => setValues((v) => ({ ...v, phone: event.target.value }))} /></label>
        <label className="wide">Address<textarea required minLength="3" rows="3" value={values.address} onChange={(event) => setValues((v) => ({ ...v, address: event.target.value }))} /></label>
        <label>City<input value={values.city} onChange={(event) => setValues((v) => ({ ...v, city: event.target.value }))} /></label>
        <label>State<input value={values.state} onChange={(event) => setValues((v) => ({ ...v, state: event.target.value }))} /></label>
        <label>Postal code<input value={values.postal_code} onChange={(event) => setValues((v) => ({ ...v, postal_code: event.target.value }))} /></label>
        <div className="mm-location-actions wide">
          <button type="button" className="mm-button light" onClick={searchLocation} disabled={locationLoading || !values.address.trim()}>{locationLoading ? "Searching…" : "Search address"}</button>
          <button type="button" className="mm-button light" onClick={useCurrentLocation}>Use my current location</button>
        </div>
        {locationResults.length > 0 && <div className="mm-location-results wide">{locationResults.map((result) => <button type="button" key={result.place_id} onClick={() => chooseLocationResult(result)}><strong>{result.display_name}</strong></button>)}</div>}
        <label>Latitude<input type="number" min="-90" max="90" step="any" value={values.latitude} onChange={(event) => setValues((v) => ({ ...v, latitude: event.target.value }))} /></label>
        <label>Longitude<input type="number" min="-180" max="180" step="any" value={values.longitude} onChange={(event) => setValues((v) => ({ ...v, longitude: event.target.value }))} /></label>
        {values.selected_address && <div className="wide mm-selected-address"><strong>Selected address</strong><span>{values.selected_address}</span></div>}
        <div className="wide"><StoreMap
          source={values.latitude !== "" && values.longitude !== "" ? { ...selected, latitude: Number(values.latitude), longitude: Number(values.longitude) } : { ...selected, latitude: null, longitude: null }}
          onSelectLocation={selectMapPosition}
          draggableLocation
          height={300}
        /></div>
        <div className="mm-form-actions"><button type="submit" className="mm-button primary" disabled={saving}>{saving ? "Saving…" : "Save settings"}</button></div>
      </form>}
    </section>
    <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>Account session</h3><p>Sign out of your store manager account on this device.</p></div></div>
      <button type="button" className="mm-button danger" onClick={logout}><LogOut size={15} /> Log out</button>
    </section>
    <p className="mm-footnote">The current app's manager authentication flow is still bypassed for UI development. Store-level authorization and row-level security must be enabled before deploying this to production.</p>
  </div>;
}
