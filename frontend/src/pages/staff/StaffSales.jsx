import { useMemo, useRef, useState } from "react";
import { createBulkSale } from "../../services/api";
import BarcodeScanner from "../../components/BarcodeScanner";
import { parseProductScan } from "../../productScan";
import "./StaffSales.css";

export default function StaffSales({ data, storeId, onSaved }) {
  const [cart, setCart] = useState([]);
  const [manualBarcode, setManualBarcode] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const stockByProduct = useMemo(() => new Map(
    (data.inventory || []).map((row) => [String(row.product_id), Number(row.available_quantity || 0)]),
  ), [data.inventory]);
  const availableProducts = useMemo(
    () => (data.products || []).filter((product) => Number(stockByProduct.get(String(product.product_id)) || 0) > 0),
    [data.products, stockByProduct],
  );

  function addProduct(productId) {
    if (!availableProducts.some((product) => String(product.product_id) === String(productId))) {
      setError("Product not registered. Please add it in Product Management.");
      return false;
    }
    setError("");
    setCart((current) => {
      const existing = current.find((line) => String(line.product_id) === String(productId));
      if (existing) return current.map((line) => String(line.product_id) === String(productId)
        ? { ...line, quantity: Number(line.quantity || 0) + 1 } : line);
      return [...current, { key: `${productId}-${Date.now()}`, product_id: productId, quantity: 1 }];
    });
    return true;
  }

  function handleScan(rawValue) {
    const scanned = parseProductScan(rawValue);
    const raw = String(rawValue || "").trim();
    const product = availableProducts.find((item) =>
      String(item.product_id) === String(scanned.product_id)
      || (scanned.barcode && String(item.barcode || "").toLowerCase() === String(scanned.barcode).toLowerCase())
      || String(item.product_id).toLowerCase() === raw.toLowerCase()
      || String(item.barcode || "").toLowerCase() === raw.toLowerCase());
    if (!product) throw new Error("Product not registered. Please add it in Product Management.");
    addProduct(product.product_id);
    setManualBarcode("");
    return { populatedFields: ["product"] };
  }

  const grandTotal = cart.reduce((sum, line) => {
    const product = data.products.find((item) => String(item.product_id) === String(line.product_id));
    return sum + Number(line.quantity || 0) * Number(product?.unit_price || 0);
  }, 0);

  function submitManualBarcode() {
    if (!manualBarcode.trim()) return;
    try {
      handleScan(manualBarcode);
    } catch (scanError) {
      setError(scanError?.message || "Unable to find a registered product.");
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (savingRef.current) return;
    setError("");
    setMessage("");
    if (!storeId || !cart.length) {
      setError("Add at least one product to the sale.");
      return;
    }
    for (const line of cart) {
      if (!Number.isInteger(Number(line.quantity)) || Number(line.quantity) <= 0) {
        setError("Every quantity must be a whole number greater than zero.");
        return;
      }
      if (Number(line.quantity) > Number(stockByProduct.get(String(line.product_id)) || 0)) {
        setError("Requested quantity exceeds available unexpired stock.");
        return;
      }
    }
    savingRef.current = true;
    setSaving(true);
    try {
      await createBulkSale({
        items: cart.map((line) => ({ product_id: line.product_id, quantity_sold: Number(line.quantity) })),
      });
      setCart([]);
      setMessage("Sale recorded once and FEFO stock deducted.");
      await onSaved();
    } catch (requestError) {
      setError(requestError?.response?.data?.detail || "Unable to record the sale.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="staff-page">
      <div className="staff-page-heading"><div><h1>Record sale</h1><p>Stock is deducted using the earliest-expiring eligible batch.</p></div></div>
      <form className="staff-sale-form" onSubmit={submit}>
        <BarcodeScanner onScan={handleScan} buttonLabel="Scan product barcode or QR" />
        <label>Manual barcode or product ID<input value={manualBarcode} onChange={(event) => setManualBarcode(event.target.value)} /></label>
        <button type="button" onClick={submitManualBarcode}>Find product</button>
        <label>Add registered product<select value="" onChange={(event) => event.target.value && addProduct(event.target.value)}><option value="">Select product</option>{availableProducts.map((product) => <option key={product.product_id} value={product.product_id}>{product.product_name} · {stockByProduct.get(String(product.product_id))} available</option>)}</select></label>
        {cart.length > 0 && <div className="staff-sale-cart"><table><thead><tr><th>Product</th><th>Quantity</th><th>Unit price</th><th>Subtotal</th><th>Action</th></tr></thead><tbody>
          {cart.map((line) => {
            const product = data.products.find((item) => String(item.product_id) === String(line.product_id));
            const price = Number(product?.unit_price || 0);
            return <tr key={line.key}><td>{product?.product_name}</td><td><input type="number" min="1" step="1" value={line.quantity} onChange={(event) => setCart((current) => current.map((item) => item.key === line.key ? { ...item, quantity: Number(event.target.value) } : item))} /></td><td>₹{price}</td><td>₹{Number(line.quantity || 0) * price}</td><td><button type="button" onClick={() => setCart((current) => current.filter((item) => item.key !== line.key))}>Remove</button></td></tr>;
          })}
        </tbody></table><strong>Grand total: ₹{grandTotal}</strong></div>}
        {error && <div className="staff-form-error">{error}</div>}
        {message && <div className="staff-form-success">{message}</div>}
        <button type="submit" disabled={saving}>{saving ? "Saving…" : "Record sale"}</button>
      </form>
    </div>
  );
}
