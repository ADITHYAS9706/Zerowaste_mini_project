
import { StrictMode, Suspense } from "react";
import "leaflet/dist/leaflet.css";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
} from "react-router-dom";

import "./index.css";
import "./theme.css";
import Login from "./pages/Login";
import RouteLoading from "./components/RouteLoading";
import { ManagerApp, RegisterPage, StaffDashboardPage } from "./routes/lazyRoutes";
import { ThemeProvider } from "./theme/ThemeProvider";
import { useEffect, useState } from "react";
import api from "./services/api";

function ProtectedRoute({ allowedRole, children }) {
  const [state, setState] = useState({ loading: true, profile: null });

  useEffect(() => {
    let active = true;
    async function loadProfile() {
      const token = localStorage.getItem("zerowastenet_access_token");
      if (!token) {
        if (active) setState({ loading: false, profile: null });
        return;
      }
      try {
        const response = await api.get("/auth/me");
        if (active) setState({ loading: false, profile: response.data || null });
      } catch {
        localStorage.removeItem("zerowastenet_access_token");
        localStorage.removeItem("zerowastenet_refresh_token");
        localStorage.removeItem("zerowastenet_profile");
        if (active) setState({ loading: false, profile: null });
      }
    }
    loadProfile();
    return () => { active = false; };
  }, []);

  if (state.loading) return null;
  const loginPath = allowedRole === "staff" ? "/staff/login" : allowedRole === "manager" ? "/manager/login" : "/login";
  if (!state.profile) return <Navigate to={loginPath} replace />;
  if (!state.profile.is_active) return <Navigate to={loginPath} replace />;
  if (!state.profile.store_id) return <Navigate to={loginPath} replace />;
  if (allowedRole && state.profile.role !== allowedRole) {
    return <Navigate to={state.profile.role === "staff" ? "/staff" : "/manager"} replace />;
  }
  return children;
}

function RootApp() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Navigate to="/login" replace />} />
          <Route path="/login" element={<Login />} />
          <Route path="/manager/login" element={<Login expectedRole="manager" />} />
          <Route path="/staff/login" element={<Login expectedRole="staff" />} />
          <Route path="/register" element={<Suspense fallback={<RouteLoading />}><RegisterPage /></Suspense>} />
          <Route path="/manager" element={<ProtectedRoute allowedRole="manager"><Suspense fallback={<RouteLoading />}><ManagerApp /></Suspense></ProtectedRoute>} />
          <Route path="/staff" element={<ProtectedRoute allowedRole="staff"><Suspense fallback={<RouteLoading />}><StaffDashboardPage /></Suspense></ProtectedRoute>} />

          {/* Redirect unknown URLs */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </ThemeProvider>
  );
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <RootApp />
  </StrictMode>
);
