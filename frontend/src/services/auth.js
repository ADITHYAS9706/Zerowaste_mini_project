export function logout() {
  localStorage.removeItem("zerowastenet_access_token");
  localStorage.removeItem("zerowastenet_refresh_token");
  localStorage.removeItem("zerowastenet_profile");
  window.location.href = "/login";
}
