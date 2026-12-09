import { useEffect, useState } from "react";
import { createSale } from "../../services/api";
import BarcodeScanner from "../../components/BarcodeScanner";
import { parseProductScan } from "../../productScan";
import "./StaffSales.css";

export default function StaffSales({ data, storeId, onSaved }) {
  const [items, setItems] = useState([]);
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState(null);

  function stockFor(id) {
    return data.inventory
      .filter((row) => String(row.product_id) === String(id))
      .reduce((sum, row) => sum + Number(row.available_quantity || 0), 0);
  }

  useEffect(() => {
    if (!productId && data.products.length) {
      const firstInStock = data.products.find((product) => stockFor(product.product_id) > 0);
      setProductId((firstInStock || data.products[0]).product_id);
    }
  }, [data.products, data.inventory, productId]);

  function handleScan(rawValue) {
    const scanned = parseProductScan(rawValue);
    const raw = String(rawValue).trim();
    const product = data.products.find((row) => {
      const id = String(row.product_id || "");
      const barcode = String(row.barcode || "");
      return (scanned.product_id && id === scanned.product_id)
        || (scanned.barcode && barcode && barcode.toLowerCase() === scanned.barcode.toLowerCase())
        || id.toLowerCase() === raw.toLowerCase();
    });
    if (!product) {
      setError("Product not registered. Please add it in Product Management.");
      return;
    }
    const qty = Math.max(1, Number(quantity) || 1);
    const available = stockFor(product.product_id);
    const existingQuantity = items.find((item) => String(item.product_id) === String(product.product_id))?.quantity_sold || 0;
    if (existingQuantity + qty > available) {
      setError(`Not enough unexpired stock for ${product.product_name}. Available: ${available} units.`);
      return;
    }
    setProductId(product.product_id);
    setItems((current) => {
      const existing = current.find((item) => String(item.product_id) === String(product.product_id));
      if (existing) {
        return current.map((item) => String(item.product_id) === String(product.product_id)
          ? { ...item, quantity_sold: item.quantity_sold + qty }
          : item);
      }
      return [...current, { product_id: product.product_id, quantity_sold: qty }];
    });
    setMessage(`${product.product_name} added to the bill. Scan the next product.`);
    setError("");
  }

  function addSelected() {
    setError("");
    if (!productId) {
      setError("Select a product.");
      return;
    }
    const qty = Math.max(1, Number(quantity) || 1);
    const available = stockFor(productId);
    if (available < qty) {
      setError(`Not enough unexpired stock. Available: ${available} units.`);
      return;
    }
    setItems((current) => {
      const existing = current.find((row) => String(row.product_id) === String(productId));
      if (existing) {
        return current.map((row) => String(row.product_id) === String(productId)
          ? { ...row, quantity_sold: row.quantity_sold + qty }
          : row);
      }
      return [...current, { product_id: productId, quantity_sold: qty }];
    });
  }

  async function submit(event) {
    event.preventDefault();
    setError("");
    setMessage("");
    if (!storeId || items.length === 0) {
      setError("Add at least one product.");
      return;
    }
    setSaving(true);
    try {
      const response = await createSale({
        store_id: storeId,
        items: items.map((item) => ({
          product_id: item.product_id,
          quantity_sold: Number(item.quantity_sold),
        })),
      });
      setReceipt(response.data);
      setItems([]);
      setQuantity("1");
      setMessage("Sale recorded and FEFO stock deducted once.");
      await onSaved();
    } catch (requestError) {
      setError(requestError?.response?.data?.detail || "Unable to record the sale.");
    } finally {
      setSaving(false);
    }
  }

  const grandTotal = items.reduce((sum, item) => {
    const product = data.products.find((row) => String(row.product_id) === String(item.product_id));
    return sum + Number(item.quantity_sold) * Number(product?.unit_price || 0);
  }, 0);

  return (
    <div className="staff-page">
      <div className="staff-page-heading">
        <div><h1>Record sale</h1><p>Stock is deducted using FEFO across all purchased products.</p></div>
      </div>
      <form className="staff-sale-form" onSubmit={submit}>
        <BarcodeScanner onScan={handleScan} buttonLabel="Scan product barcode or QR" continuous />
        <label>Product
          <select value={productId} onChange={(event) => setProductId(event.target.value)}>
            <option value="">Select product</option>
            {data.products.map((product) => (
              <option key={product.product_id} value={product.product_id}>{product.product_name}</option>
            ))}
          </select>
        </label>
        <label>Quantity sold
          <input required type="number" min="1" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        </label>
        <button type="button" onClick={addSelected} disabled={saving}>Add another product</button>
        {error && <div className="staff-form-error">{error}</div>}
        {message && <div className="staff-form-success">{message}</div>}
        <table>
          <thead><tr><th>Product</th><th>Quantity</th><th>Unit Price</th><th>Subtotal</th><th>Action</th></tr></thead>
          <tbody>
            {items.map((item) => {
              const product = data.products.find((row) => String(row.product_id) === String(item.product_id));
              const price = Number(product?.unit_price || 0);
              return (
                <tr key={item.product_id}>
                  <td>{product?.product_name}</td>
                  <td><input type="number" min="1" value={item.quantity_sold} onChange={(event) => setItems((current) => current.map((row) => row.product_id === item.product_id ? { ...row, quantity_sold: Math.max(1, Number(event.target.value) || 1) } : row))} /></td>
                  <td>₹{price}</td>
                  <td>₹{(Number(item.quantity_sold) * price).toFixed(2)}</td>
                  <td><button type="button" onClick={() => setItems((current) => current.filter((row) => row.product_id !== item.product_id))}>Remove</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <strong>Grand total: ₹{grandTotal.toFixed(2)}</strong>
        <button type="submit" disabled={saving || !items.length}>{saving ? "Saving…" : "Save sale"}</button>
      </form>
      {receipt && (
        <div className="staff-form-success" role="dialog" aria-label="Receipt">
          <h3>Receipt {receipt.receipt_number}</h3>
          {receipt.items?.map((item) => (
            <div key={item.product_id}>{item.product_name} x {item.quantity_sold} @ ₹{item.selling_price} = ₹{item.total_amount}</div>
          ))}
          <strong>Total: ₹{receipt.total_amount}</strong>
          <button type="button" onClick={() => window.print()}>Print receipt</button>
        </div>
      )}
    </div>
  );
}
