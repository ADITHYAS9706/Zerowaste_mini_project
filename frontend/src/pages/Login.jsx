
import { useState } from "react";
import { Store, Mail, Lock, Eye, EyeOff, Users } from "lucide-react";
import api from "../services/api";
import "./Login.css";

export default function Login({ expectedRole = null }) {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(() => {
    const message = sessionStorage.getItem("zerowastenet_auth_error") || "";
    sessionStorage.removeItem("zerowastenet_auth_error");
    return message;
  });

  const handleLogin = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError("");

    try {
      const { data } = await api.post("/auth/login", {
        ...(expectedRole === "staff"
          ? { staff_id: identifier.trim() }
          : { email: identifier.trim() }),
        password,
        expected_role: expectedRole,
      });
      const profile = data.profile;

      if (profile.role !== expectedRole) {
        throw new Error("This account cannot sign in through this login page.");
      }
      localStorage.setItem("zerowastenet_access_token", data.access_token);
      if (data.refresh_token) {
        localStorage.setItem("zerowastenet_refresh_token", data.refresh_token);
      }
      localStorage.setItem("zerowastenet_profile", JSON.stringify(profile));

      if (!profile.is_active) {
        throw new Error("Your account is inactive.");
      }

      if (!profile.store_id) {
        throw new Error("Your account is not assigned to a store.");
      }

      if (profile.role === "manager") {
        window.location.href = "/manager";
      } else if (profile.role === "staff") {
        window.location.href = "/staff";
      } else {
        throw new Error("Invalid account role.");
      }

    } catch (err) {
      setError(err.response?.data?.detail || err.message || "Unable to login. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  if (!expectedRole) {
    return (
      <main className="login-page">
        <section className="login-card">
          <div className="login-logo"><Store size={32} /></div>
          <h1>ZeroWasteNet</h1>
          <p className="login-tagline">Smart Grocery Inventory Management</p>
          <div className="login-heading"><h2>Choose your sign in</h2><p>Select the account type to continue.</p></div>
          <a className="login-submit login-role-link" href="/manager/login"><Store size={19} /> Store Manager Login</a>
          <a className="login-submit login-role-link login-staff-link" href="/staff/login"><Users size={19} /> Store Staff Login</a>
          <p className="register-prompt">New grocery store?<a href="/register"> Register for free</a></p>
          <p className="login-footer">ZeroWasteNet © 2026</p>
        </section>
      </main>
    );
  }
  const roleTitle = expectedRole === "manager" ? "Store Manager Login" : "Store Staff Login";

  return (
    <main className="login-page">
      <section className="login-card">

        <div className="login-logo">
          <Store size={32} />
        </div>

        <h1>ZeroWasteNet</h1>
        <p className="login-tagline">
          Smart Grocery Inventory Management
        </p>

        <div className="login-heading">
          <h2>{roleTitle}</h2>
          <p>{expectedRole === "staff" ? "Sign in with the staff account created by your store manager." : "Sign in to manage your store."}</p>
        </div>
        {expectedRole === "staff" && (
          <div className="login-role-note">
            Your assigned store is set by your manager. Your staff ID and account details will be available after sign-in.
          </div>
        )}

        <form onSubmit={handleLogin}>

          <label>{expectedRole === "staff" ? "Staff ID" : "Email Address"}</label>
          <div className="login-input">
            {expectedRole === "staff" ? <Users size={19} /> : <Mail size={19} />}
            <input
              type={expectedRole === "staff" ? "text" : "email"}
              placeholder={expectedRole === "staff" ? "Enter the Staff ID provided by your manager" : "Enter your email"}
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              autoComplete={expectedRole === "staff" ? "username" : "email"}
              required
            />
          </div>

          <label>Password</label>
          <div className="login-input">
            <Lock size={19} />
            <input
              type={showPassword ? "text" : "password"}
              placeholder="Enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />

            <button
              type="button"
              className="password-toggle"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
            </button>
          </div>

          {error && (
            <div className="login-error" role="alert">
              {error}
            </div>
          )}

          <button
            className="login-submit"
            type="submit"
            disabled={loading}
          >
            {loading ? "Signing in..." : "Login"}
          </button>
        </form>

        {expectedRole === "manager" && <p className="register-prompt">New grocery store?<a href="/register"> Register for free</a></p>}
        <p className="register-prompt"><a href={expectedRole === "manager" ? "/staff/login" : "/manager/login"}>Switch to {expectedRole === "manager" ? "staff" : "manager"} login</a></p>

        <p className="login-footer">
          ZeroWasteNet © 2026
        </p>

      </section>
    </main>
  );
}
