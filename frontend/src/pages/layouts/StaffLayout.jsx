import { Boxes, LayoutDashboard, Warehouse, ShoppingCart, CalendarClock, LogOut, Menu, RefreshCw, Settings, X } from "lucide-react";
import { useState } from "react";
import { logout } from "../../services/auth";
import "./StaffLayout.css";

const navigation = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "inventory", label: "Inventory", icon: Warehouse },
  { id: "sales", label: "Record Sale", icon: ShoppingCart },
  { id: "expiry", label: "Expiry Alerts", icon: CalendarClock },
  { id: "settings", label: "Settings", icon: Settings },
];

export default function StaffLayout({ activePage, onNavigate, children, profile, onRefresh = () => {}, refreshing = false }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="staff-shell">
      {open && <button className="staff-backdrop" onClick={() => setOpen(false)} aria-label="Close menu" />}
      <aside className={`staff-sidebar ${open ? "open" : ""}`}>
        <div className="staff-brand">
          <div className="staff-brand-icon"><Boxes size={22} /></div>
          <div><strong>ZeroWasteNet</strong><span>Staff workspace</span></div>
          <button type="button" className="staff-close" onClick={() => setOpen(false)} aria-label="Close menu"><X size={20} /></button>
        </div>
        <nav className="staff-navigation" aria-label="Staff navigation">
          {navigation.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" className={activePage === id ? "active" : ""} onClick={() => { onNavigate(id); setOpen(false); }}>
              <Icon size={18} /> {label}
            </button>
          ))}
        </nav>
        <button type="button" className="staff-logout" onClick={logout}><LogOut size={18} /> Logout</button>
      </aside>
      <main className="staff-main">
        <header className="staff-topbar">
          <button type="button" className="staff-menu" onClick={() => setOpen(true)} aria-label="Open menu"><Menu size={20} /></button>
          <button type="button" className="staff-menu" onClick={onRefresh} disabled={refreshing} aria-label="Refresh store data" title="Refresh store data"><RefreshCw size={18} /></button>
          <div><span>Assigned store</span><strong>{profile?.store_name || profile?.store_id || "Loading..."}</strong></div>
          <div className="staff-profile"><span>{profile?.full_name?.slice(0, 1) || "S"}</span><div><strong>{profile?.full_name || "Staff"}</strong><small>Store staff</small></div></div>
        </header>
        <section className="staff-content">{children}</section>
      </main>
    </div>
  );
}
