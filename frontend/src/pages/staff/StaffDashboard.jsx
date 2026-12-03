import { useEffect, useState } from "react";
import { Package, Warehouse, ShoppingCart, CalendarClock } from "lucide-react";
import StaffLayout from "../layouts/StaffLayout";
import api, { getBatches, getInventory, getProducts, getStores, getExpiry } from "../../services/api";
import "./StaffDashboard.css";
import StaffInventory from "./StaffInventory";
import StaffSales from "./StaffSales";
import StaffExpiry from "./StaffExpiry";

export default function StaffDashboard() {
  const [activePage, setActivePage] = useState("dashboard");
  const [profile, setProfile] = useState(null);
  const [data, setData] = useState({ inventory: [], batches: [], products: [], stores: [], expiry: [] });
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    const results = await Promise.allSettled([
      api.get("/auth/me"),
      getInventory(),
      getBatches(),
      getProducts(),
      getStores(),
      getExpiry(),
    ]);
    const profileResult = results[0];
    if (profileResult.status === "fulfilled") {
      setProfile(profileResult.value.data);
      localStorage.setItem("zerowastenet_profile", JSON.stringify(profileResult.value.data));
    }
    const keys = ["inventory", "batches", "products", "stores", "expiry"];
    setData((current) => {
      const next = { ...current };
      results.slice(1).forEach((result, index) => { next[keys[index]] = result.status === "fulfilled" && Array.isArray(result.value.data) ? result.value.data : []; });
      return next;
    });
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  const lowStock = data.inventory.filter((row) => Number(row.available_quantity || 0) <= 10).length;
  const nearExpiry = data.expiry.filter((row) => row.expiry_status !== "safe").length;

  return (
    <StaffLayout activePage={activePage} onNavigate={setActivePage} profile={profile}>
      {activePage === "dashboard" && (
        <div className="staff-dashboard-page">
          <section className="staff-hero"><div><span>STORE OPERATIONS</span><h1>Good to see you, {profile?.full_name?.split(" ")[0] || "team member"}</h1><p>Monitor assigned-store stock, record sales and handle expiry alerts.</p></div></section>
          <section className="staff-stat-grid">
            <article><Warehouse /><div><span>Inventory rows</span><strong>{loading ? "—" : data.inventory.length}</strong></div></article>
            <article><Package /><div><span>Products</span><strong>{loading ? "—" : data.products.length}</strong></div></article>
            <article><ShoppingCart /><div><span>Low stock</span><strong>{loading ? "—" : lowStock}</strong></div></article>
            <article><CalendarClock /><div><span>Expiry alerts</span><strong>{loading ? "—" : nearExpiry}</strong></div></article>
          </section>
          <section className="staff-panel"><h2>Quick actions</h2><div className="staff-actions"><button onClick={() => setActivePage("inventory")}>View inventory</button><button onClick={() => setActivePage("sales")}>Record sale</button><button onClick={() => setActivePage("sales")}>Scan product QR</button><button onClick={() => setActivePage("expiry")}>Check expiry</button></div></section>
          <section className="staff-panel staff-account-panel">
            <h2>My staff account</h2>
            <dl>
              <div><dt>Staff ID</dt><dd>{profile?.user_id || "Not available"}</dd></div>
              <div><dt>Name</dt><dd>{profile?.full_name || "Not available"}</dd></div>
              <div><dt>Email</dt><dd>{profile?.email || "Not available"}</dd></div>
              <div><dt>Phone</dt><dd>{profile?.phone || "Not available"}</dd></div>
              <div><dt>Assigned store</dt><dd>{profile?.store_id || "Not assigned"}</dd></div>
            </dl>
          </section>
        </div>
      )}
      {activePage === "inventory" && <StaffInventory data={data} loading={loading} />}
      {activePage === "sales" && <StaffSales data={data} storeId={profile?.store_id} onSaved={load} />}
      {activePage === "expiry" && <StaffExpiry data={data.expiry} loading={loading} />}
    </StaffLayout>
  );
}
