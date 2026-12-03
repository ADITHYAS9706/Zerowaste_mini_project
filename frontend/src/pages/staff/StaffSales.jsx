import { useState } from "react";
import { createSale } from "../../services/api";
import "./StaffSales.css";

export default function StaffSales({ data, storeId, onSaved }) {
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function submit(event) {
    event.preventDefault();
    setError("");
    setMessage("");
    if (!storeId || !productId || Number(quantity) <= 0) {
      setError("Select a product and enter a valid quantity.");
      return;
    }
    try {
      await createSale({
        store_id: storeId,
        product_id: productId,
        quantity_sold: Number(quantity),
      });
      setQuantity("");
      setMessage("Sale recorded and FEFO stock deducted.");
      await onSaved();
    } catch (requestError) {
      setError(requestError?.response?.data?.detail || "Unable to record the sale.");
    }
  }

  return (
    <div className="staff-page">
      <div className="staff-page-heading"><div><h1>Record sale</h1><p>Stock is deducted using the earliest-expiring eligible batch.</p></div></div>
      <form className="staff-sale-form" onSubmit={submit}>
        <label>Product<select required value={productId} onChange={(event) => setProductId(event.target.value)}><option value="">Select product</option>{data.products.map((product) => <option key={product.product_id} value={product.product_id}>{product.product_name}</option>)}</select></label>
        <label>Assigned store<input value={storeId || ""} readOnly /></label>
        <label>Quantity sold<input required type="number" min="1" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} /></label>
        {error && <div className="staff-form-error">{error}</div>}
        {message && <div className="staff-form-success">{message}</div>}
        <button type="submit">Record sale</button>
      </form>
    </div>
  );
}
