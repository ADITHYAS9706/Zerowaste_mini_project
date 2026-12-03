import "./StaffInventory.css";

export default function StaffInventory({ data, loading }) {
  const productMap = new Map(data.products.map((item) => [String(item.product_id), item]));
  return (
    <div className="staff-page">
      <div className="staff-page-heading"><div><h1>Inventory</h1><p>Available stock for your assigned store.</p></div></div>
      <div className="staff-table-wrap"><table className="staff-table"><thead><tr><th>Product</th><th>Product ID</th><th>Available</th><th>Status</th></tr></thead><tbody>
        {loading ? <tr><td colSpan="4">Loading inventory...</td></tr> : data.inventory.map((row) => {
          const product = productMap.get(String(row.product_id));
          const quantity = Number(row.available_quantity || 0);
          return <tr key={`${row.store_id}-${row.product_id}`}><td>{product?.product_name || row.product_id}</td><td>{row.product_id}</td><td>{quantity}</td><td><span className={quantity <= 10 ? "warning" : "good"}>{quantity <= 10 ? "Low stock" : "Available"}</span></td></tr>;
        })}
      </tbody></table></div>
    </div>
  );
}
