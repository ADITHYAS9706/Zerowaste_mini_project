import "./StaffExpiry.css";

export default function StaffExpiry({ data, loading }) {
  return (
    <div className="staff-page">
      <div className="staff-page-heading"><div><h1>Expiry alerts</h1><p>Review expired and near-expiry batches for your assigned store.</p></div></div>
      <div className="staff-expiry-grid">
        {loading ? <div className="staff-empty">Loading expiry records...</div> : data.filter((row) => row.expiry_status !== "safe").map((row) => (
          <article className={row.expiry_status} key={row.batch_id}>
            <div><strong>{row.product_name || row.product_id}</strong><span>{row.batch_code}</span></div>
            <div className="staff-expiry-meta"><span>{row.quantity_remaining} units</span><span>{row.expiry_status === "expired" ? "Expired" : `${row.days_to_expiry} days left`}</span></div>
          </article>
        ))}
        {!loading && data.filter((row) => row.expiry_status !== "safe").length === 0 && <div className="staff-empty">No expiry alerts for this store.</div>}
      </div>
    </div>
  );
}
