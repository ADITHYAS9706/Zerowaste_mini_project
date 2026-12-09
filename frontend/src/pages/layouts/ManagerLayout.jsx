import { useState } from "react";
import {
  LayoutDashboard,
  Package,
  Warehouse,
  Layers3,
  ShoppingCart,
  CalendarClock,
  BrainCircuit,
  ArrowLeftRight,
  Store,
  Users,
  Settings,
  RefreshCw,
  Boxes,
  Menu,
  X,
} from "lucide-react";

const managerNavigation = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "inventory", label: "Inventory", icon: Warehouse },
  { id: "products", label: "Products", icon: Package },
  { id: "batches", label: "Batches", icon: Layers3 },
  { id: "sales", label: "Sales", icon: ShoppingCart },
  { id: "expiry", label: "Expiry Management", icon: CalendarClock },
  { id: "forecast", label: "AI Forecast", icon: BrainCircuit },
  { id: "redistribution", label: "Redistribution", icon: ArrowLeftRight },
  { id: "community", label: "Store Community", icon: Store },
  { id: "staff", label: "Staff Management", icon: Users },
  { id: "settings", label: "Settings", icon: Settings },
];

export default function ManagerLayout({
  activePage = "dashboard",
  onNavigate = () => {},
  onRefresh = () => {},
  children,
}) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profile] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("zerowastenet_profile") || "null") || {};
    } catch {
      return {};
    }
  });
  const accountName = String(profile.full_name || "Store Manager").trim();
  const accountInitials = accountName.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  const activeLabel =
    managerNavigation.find((item) => item.id === activePage)?.label || "Dashboard";

  function handleNavigate(page) {
    onNavigate(page);
    setMobileMenuOpen(false);
  }

  return (
    <div className="app-shell manager-shell">
      {mobileMenuOpen && (
        <button
          className="mobile-sidebar-backdrop"
          aria-label="Close navigation menu"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      <aside
        className={`sidebar manager-sidebar ${mobileMenuOpen ? "mobile-open" : ""}`}
        aria-label="Manager navigation"
      >
        <div className="brand">
          <div className="brand-icon"><Boxes size={23} /></div>
          <div className="brand-copy">
            <h2>ZeroWasteNet</h2>
            <span>Manager workspace</span>
          </div>
          <button
            className="mobile-close-button"
            type="button"
            aria-label="Close menu"
            onClick={() => setMobileMenuOpen(false)}
          >
            <X size={20} />
          </button>
        </div>

        <div className="nav-heading">MANAGEMENT</div>
        <nav className="navigation">
          {managerNavigation.map((item) => {
            const Icon = item.icon;
            const isActive = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`nav-item ${isActive ? "active" : ""}`}
                onClick={() => handleNavigate(item.id)}
                aria-current={isActive ? "page" : undefined}
              >
                <Icon size={19} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <section className="sidebar-account" aria-label="Manager account">
          <div className="sidebar-account-avatar" aria-hidden="true">{accountInitials || "MG"}</div>
          <div className="sidebar-account-copy">
            <strong>{accountName}</strong>
            <span>{profile.email || "Manager account"}</span>
            <small>{profile.store_name || profile.store_id || "Store account"}</small>
          </div>
        </section>

        <div className="sidebar-footer">
          <div className="status-dot" />
          <span className="footer-label">Manager access</span>
          <span>v1.0</span>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar manager-topbar">
          <div className="topbar-title">
            <button
              className="mobile-menu-button"
              type="button"
              aria-label="Open navigation"
              onClick={() => setMobileMenuOpen(true)}
            >
              <Menu size={21} />
            </button>
            <div>
              <div className="breadcrumb">Manager Workspace / {activeLabel}</div>
              <h1>{activeLabel}</h1>
            </div>
          </div>

          <div className="top-actions">
            <button
              className="icon-button"
              type="button"
              onClick={onRefresh}
              title="Refresh data"
              aria-label="Refresh data"
            >
              <RefreshCw size={18} />
            </button>
          </div>
        </header>

        <section className="content manager-content">{children}</section>
      </main>
    </div>
  );
}
