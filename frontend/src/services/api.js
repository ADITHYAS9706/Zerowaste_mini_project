import axios from "axios";

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000",
  headers: { "Content-Type": "application/json" },
  timeout: 20000,
});

let refreshPromise = null;

async function refreshAccessToken() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    const refreshToken = localStorage.getItem("zerowastenet_refresh_token");
    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.replace(/\/$/, "");
    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
    if (!refreshToken || !supabaseUrl || !anonKey) return null;
    try {
      const response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": anonKey,
        },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (!response.ok) return null;
      const session = await response.json();
      if (!session?.access_token) return null;
      localStorage.setItem("zerowastenet_access_token", session.access_token);
      if (session.refresh_token) {
        localStorage.setItem("zerowastenet_refresh_token", session.refresh_token);
      }
      return session.access_token;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

api.interceptors.request.use(async (config) => {
  let accessToken = localStorage.getItem("zerowastenet_access_token");
  if (config.__refreshOn401 && !accessToken) {
    accessToken = await refreshAccessToken();
  }
  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error?.config;
    const status = error?.response?.status;
    if (status === 401 && config && !config.__authRetry) {
      config.__authRetry = true;
      const accessToken = await refreshAccessToken();
      if (accessToken) {
        config.headers = config.headers || {};
        config.headers.Authorization = `Bearer ${accessToken}`;
        return api.request(config);
      }
      localStorage.removeItem("zerowastenet_access_token");
      localStorage.removeItem("zerowastenet_refresh_token");
      let loginPath = "/login";
      try {
        const profile = JSON.parse(localStorage.getItem("zerowastenet_profile") || "null");
        if (profile?.role === "manager") loginPath = "/manager/login";
        if (profile?.role === "staff") loginPath = "/staff/login";
      } catch {
        // Use the general login page when the cached profile is unreadable.
      }
      localStorage.removeItem("zerowastenet_profile");
      sessionStorage.setItem("zerowastenet_auth_error", "Invalid or expired session. Please log in again.");
      window.location.assign(loginPath);
    }
    return Promise.reject(error);
  },
);

export const getNearbyStores = (latitude, longitude, radius = 10) =>
  api.get("/stores/nearby", { params: { latitude, longitude, radius_km: radius } });

export const getProducts = () => api.get("/products/");
export const getInventory = () => api.get("/inventory/");
export const getBatches = () => api.get("/batches/");
export const getStores = () => api.get("/stores/");
export const discoverStores = () => api.get("/stores/discover");
export const geocodeStoreAddress = (address) => api.post("/stores/geocode", { address });
export const reverseGeocodeStoreLocation = (latitude, longitude) =>
  api.get("/stores/geospatial/reverse", { params: { latitude, longitude } });
export const getStoreRoute = (source, destination, config = {}) => api.get("/stores/geospatial/route", {
  ...config,
  params: {
    source_latitude: source.latitude,
    source_longitude: source.longitude,
    destination_latitude: destination.latitude,
    destination_longitude: destination.longitude,
  },
});
export const getSales = (limit = 250) => api.get("/sales/", { params: { limit } });
export const getExpiry = () => api.get("/expiry/");
export const getForecast = (storeId) => api.get("/forecast/", { params: storeId ? { store_id: storeId } : {} });
export const getRedistributionRecommendations = () => api.get("/redistribution/recommendations");
export const getTransferRequests = () => api.get("/redistribution/transfers");
export const getCommunityOffers = (config = {}) => api.get("/community/offers", config);
export const getCommunityRequests = (config = {}) => api.get("/community/requests", config);
export const getCommunityRequest = (requestId, config = {}) => api.get(`/community/requests/${requestId}`, config);
export const getCommunityFeed = (params = {}, config = {}) =>
  api.get("/community/offers", { ...config, params });
export const getCommunityNotifications = (config = {}) => api.get("/community/notifications", config);
export const markCommunityNotificationRead = (notificationId) => api.patch(`/community/notifications/${notificationId}/read`);
export const getCommunityRecommendations = (offerId) => api.get(`/community/offers/${offerId}/recommendations`);
export const getCommunityMessages = (requestId) => api.get(`/community/requests/${requestId}/messages`);
export const sendCommunityMessage = (requestId, messageText) =>
  api.post(`/community/requests/${requestId}/messages`, { message_text: messageText });
export const getCommunityUnreadMessageCount = () => api.get("/community/messages/unread-count");
export const updateCommunityOffer = (offerId, data) => api.patch(`/community/offers/${offerId}`, data);
export const getStaff = () => api.get("/staff/");

export const createProduct = (data) => api.post("/products/", data);
export const updateProduct = (productId, data) => api.put(`/products/${encodeURIComponent(productId)}`, data);
export const deleteProduct = (productId) => api.delete(`/products/${encodeURIComponent(productId)}`);
export const createBatch = (data) => api.post("/batches/", data);
export const createStore = (data) => api.post("/stores/", data);
export const registerStore = (storeData) => api.post("/stores/register", storeData);
export const updateStore = (storeId, data) => api.put(`/stores/${encodeURIComponent(storeId)}`, data);
export const createSale = (data) => api.post("/sales/", data);
export const createBulkSale = (data) => api.post("/sales/bulk", data);
export const createTransferRequest = (data) => api.post("/redistribution/transfers", data);
export const updateTransferStatus = (transferId, status) => api.patch(`/redistribution/transfers/${transferId}`, { status });
export const publishCommunityOffer = (data) => api.post("/community/offers", data);
export const requestCommunityOffer = (offerId, data) => api.post(`/community/offers/${offerId}/requests`, data);
export const decideCommunityRequest = (requestId, status) => api.patch(`/community/requests/${requestId}`, { status });
export const cancelCommunityRequest = (requestId) => api.post(`/community/requests/${requestId}/cancel`);
export const confirmCommunityAgreement = (requestId, data) =>
  api.post(`/community/requests/${requestId}/agreement/confirm`, data);
export const createStaff = (data) => api.post("/staff/", data);
export const updateStaffStatus = (userId, isActive) => api.patch(`/staff/${encodeURIComponent(userId)}`, { is_active: isActive });

export default api;

// Offering store selects one requesting store as the recipient.
export const selectCommunityRecipient = (offerId, requestId) =>
  api.post(`/community/offers/${offerId}/select-recipient`, {
    request_id: requestId
  });

// Selected receiving store accepts or declines the invitation.
export const respondToCommunitySelection = (requestId, accepted) =>
  api.post(`/community/requests/${requestId}/selection-response`, {
    accepted: Boolean(accepted)
  });
