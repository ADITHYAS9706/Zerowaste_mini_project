import { useEffect, useState } from "react";
import { Package, Warehouse, ShoppingCart, CalendarClock, LogOut } from "lucide-react";
import StaffLayout from "../layouts/StaffLayout";
import { getInventory, getProducts, getExpiry } from "../../services/api";
import { logout } from "../../services/auth";
import ThemePreferenceControl from "../../components/ThemePreferenceControl";
import "./StaffDashboard.css";
import StaffInventory from "./StaffInventory";
import StaffSales from "./StaffSales";
import StaffExpiry from "./StaffExpiry";

export default function StaffDashboard() {
  const [activePage, setActivePage] = useState("dashboard");
  const [profile, setProfile] = useState(null);
  const [data, setData] = useState({ inventory: [], products: [], expiry: [] });
  const [collectionLoading, setCollectionLoading] = useState({ inventory: true, products: true, expiry: true });

  async function load() {
    setCollectionLoading({ inventory: true, products: true, expiry: true });
    try {
      const storedProfile = JSON.parse(localStorage.getItem("zerowastenet_profile") || "null");
      setProfile(storedProfile);
    } catch {
      setProfile(null);
    }

    const requests = [
      ["inventory", getInventory],
      ["products", getProducts],
      ["expiry", getExpiry],
    ];
    await Promise.all(requests.map(async ([key, request]) => {
      try {
        const result = await request();
        setData((current) => ({
          ...current,
          [key]: Array.isArray(result.data) ? result.data : [],
        }));
      } catch {
        setData((current) => ({ ...current, [key]: [] }));
      } finally {
        setCollectionLoading((current) => ({ ...current, [key]: false }));
      }
    }));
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
            <article><Warehouse /><div><span>Inventory rows</span><strong>{collectionLoading.inventory ? "—" : data.inventory.length}</strong></div></article>
            <article><Package /><div><span>Products</span><strong>{collectionLoading.products ? "—" : data.products.length}</strong></div></article>
            <article><ShoppingCart /><div><span>Low stock</span><strong>{collectionLoading.inventory ? "—" : lowStock}</strong></div></article>
            <article><CalendarClock /><div><span>Expiry alerts</span><strong>{collectionLoading.expiry ? "—" : nearExpiry}</strong></div></article>
          </section>
          <section className="staff-panel"><h2>Quick actions</h2><div className="staff-actions"><button onClick={() => setActivePage("inventory")}>View inventory</button><button onClick={() => setActivePage("sales")}>Record sale</button><button onClick={() => setActivePage("expiry")}>Check expiry</button></div></section>
          <section className="staff-panel staff-account-panel">
            <h2>My staff account</h2>
            <dl>
              <div><dt>Staff ID</dt><dd>{profile?.user_id || "Not available"}</dd></div>
              <div><dt>Name</dt><dd>{profile?.full_name || "Not available"}</dd></div>
              <div><dt>Email</dt><dd>{profile?.email || "Not available"}</dd></div>
              <div><dt>Phone</dt><dd>{profile?.phone || "Not available"}</dd></div>
              <div><dt>Assigned store</dt><dd>{profile?.store_name || profile?.store_id || "Not assigned"}</dd></div>
            </dl>
          </section>
        </div>
      )}
      {activePage === "inventory" && <StaffInventory data={data} loading={collectionLoading.inventory || collectionLoading.products} />}
      {activePage === "sales" && <StaffSales data={data} storeId={profile?.store_id} onSaved={load} />}
      {activePage === "expiry" && <StaffExpiry data={data.expiry} loading={collectionLoading.expiry} />}
      {activePage === "settings" && (
        <div className="staff-dashboard-page">
          <section className="staff-panel">
            <h2>Appearance</h2>
            <p>Choose the theme for this browser. Your preference remains saved after sign-out.</p>
            <ThemePreferenceControl />
          </section>
          <section className="staff-panel">
            <h2>Account settings</h2>
            <p>Manage your staff session for {profile?.store_id || "your assigned store"}.</p>
            <div className="staff-actions">
              <button type="button" onClick={logout}><LogOut size={17} /> Log out</button>
            </div>
          </section>
        </div>
      )}
    </StaffLayout>
  );
}
