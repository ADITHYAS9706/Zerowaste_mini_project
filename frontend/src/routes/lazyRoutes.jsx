import { lazy } from "react";

export const ManagerApp = lazy(() => import("../App"));
export const RegisterPage = lazy(() => import("../pages/Register"));
export const StaffDashboardPage = lazy(() => import("../pages/staff/StaffDashboard"));
