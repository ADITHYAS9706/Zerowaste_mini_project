import { useEffect, useMemo, useRef, useState } from "react";
import { Bell, MessageSquare, RefreshCw, Search, Store, Sparkles } from "lucide-react";
import {
  cancelCommunityRequest,
  confirmCommunityAgreement,
  getCommunityFeed,
  getCommunityMessages,
  getCommunityNotifications,
  getCommunityRecommendations,
  selectCommunityRecipient,
  getCommunityRequest,
  getCommunityRequests,
  markCommunityNotificationRead,
  requestCommunityOffer,
  sendCommunityMessage,
  updateCommunityOffer,
  getStoreRoute,
} from "../../services/api";
import StoreMap from "../../components/StoreMap";
import "./ManagerModules.css";

const currency = (value) => `₹${(Number(value) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const dateLabel = (value) => {
  if (!value) return "—";
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};
const dateTimeLabel = (value) => value
  ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })
  : "—";
const statusLabel = (request) => {
  if (request.transfer_status === "cancelled" || request.status === "cancelled") return "Cancelled";
  if (["received", "completed"].includes(request.transfer_status) || request.status === "completed") return "Received";
  if (request.transfer_status === "in_transit") return "Dispatched";
  if (request.agreement_status === "proposed") return "Waiting for confirmation";
  if (request.status === "under_review") return "Invitation sent";
  if (request.status === "accepted") return "Accepted";
  if (request.status === "rejected") return "Declined";
  return "Pending";
};
const listingStatusLabel = (status) => ({
  available: "Available",
  requests_received: "Requests received",
  accepted_processing: "Accepted / processing",
  partially_fulfilled: "Partially fulfilled",
  partially_reserved: "Partially reserved",
  fully_reserved: "Transfer in progress",
  completed: "Completed",
  cancelled: "Cancelled",
  closed: "Closed",
  expired: "Expired",
  unavailable: "Unavailable",
}[status] || "Available");
const selectedOfferCanBeRequested = (offer, currentStoreId) =>
  String(offer.store_id) !== String(currentStoreId)
  && Number(offer.quantity_unreserved ?? offer.quantity_available ?? 0) > 0;

function StatusBadge({ children, tone = "" }) {
  return <span className={`mm-status ${tone || String(children).toLowerCase().replace(/\s+/g, "-")}`}>{children}</span>;
}

function Notice({ message, error, onDismiss }) {
  if (!message && !error) return null;
  return <div className={`mm-notice ${error ? "is-error" : "is-success"}`} role={error ? "alert" : "status"}>
    <span>{error || message}</span>
    <button type="button" aria-label="Dismiss message" onClick={onDismiss}>×</button>
  </div>;
}

function OfferCard({
  offer, ownListing, activeRequest, onRequest, onClose, onEdit, onViewRequests,
  incomingCount = 0, hasActiveRequests = false, manageListing = false, canRequest = true, saving,
}) {
  const quantity = Number(offer.quantity_unreserved ?? offer.quantity_available ?? 0);
  const days = Number(offer.days_to_expiry);
  return <article className="mm-community-card">
    <div className="mm-community-card-head">
      <div>
        <strong>{offer.store_name || "Registered store"}</strong>
        <span>{offer.city || "City unavailable"}</span>
      </div>
      <div className="mm-community-statuses">
        <StatusBadge>{offer.transfer_type === "free" ? "Free" : "For Sale"}</StatusBadge>
        {offer.near_expiry && <StatusBadge tone="near">Near expiry</StatusBadge>}
        {manageListing && <StatusBadge tone={String(offer.lifecycle_status || "").replace(/_/g, "-")}>{listingStatusLabel(offer.lifecycle_status)}</StatusBadge>}
      </div>
    </div>
    <div className="mm-community-card-body">
      <h3>{offer.product_name || "Product"}</h3>
      <dl>
        <div><dt>Available</dt><dd>{quantity} {offer.unit || "units"}</dd></div>
        <div><dt>Expiry</dt><dd>{dateLabel(offer.expiry_date)}{Number.isFinite(days) ? ` · ${days === 0 ? "Today" : `${days} days left`}` : ""}</dd></div>
        <div><dt>Offer</dt><dd>{offer.transfer_type === "free" ? "Free" : `${currency(offer.unit_price)} / ${offer.unit || "unit"}`}</dd></div>
        <div><dt>Batch</dt><dd>{offer.batch_code || offer.batch_id}</dd></div>
        <div><dt>Published</dt><dd>{dateTimeLabel(offer.created_at)}</dd></div>
        {manageListing && <>
          <div><dt>Originally shared</dt><dd>{offer.quantity_published ?? offer.quantity_available} {offer.unit || "units"}</dd></div>
          <div><dt>Requests</dt><dd>{incomingCount}</dd></div>
        </>}
      </dl>
      {offer.description && <p>{offer.description}</p>}
    </div>
    <div className="mm-community-card-actions">
      {manageListing ? <>
        <button type="button" className="mm-button light small" onClick={() => onViewRequests(offer)}>{incomingCount ? `View requests (${incomingCount})` : "View requests"}</button>
        {offer.lifecycle_status === "available" && incomingCount === 0
          && <button type="button" className="mm-button light small" disabled={saving} onClick={() => onEdit(offer)}>Edit listing</button>}
        {["available", "requests_received", "partially_fulfilled"].includes(offer.lifecycle_status)
          && <button type="button" className="mm-button danger small" disabled={saving || hasActiveRequests} title={hasActiveRequests ? "Resolve pending or accepted requests before cancelling." : undefined} onClick={() => onClose(offer)}>Cancel listing</button>}
      </> : ownListing ? <StatusBadge>Your listing</StatusBadge>
        : activeRequest ? <StatusBadge>{statusLabel(activeRequest)}</StatusBadge>
          : <button type="button" className="mm-button primary" disabled={!canRequest || quantity <= 0} onClick={() => onRequest(offer)}>
            {quantity <= 0 ? "Unavailable" : canRequest ? "Request stock" : "Unavailable"}
          </button>}
    </div>
  </article>;
}

function TransferProgress({ request, onManage }) {
  const steps = ["Pickup confirmed", "Ready for handover", "Handed over", "Receipt scanned"];
  const progress = ["received", "completed"].includes(request.transfer_status) ? 3
    : request.transfer_status === "in_transit" ? 2
      : request.agreement_status === "confirmed" ? 1
        : request.status === "accepted" || request.status === "completed" ? 0 : -1;
  return <div className="mm-transfer-progress">
    <ol aria-label="Pickup progress">{steps.map((step, index) => <li className={index <= progress ? "complete" : ""} key={step}>
      <span>{index < progress ? "✓" : index + 1}</span>{step}
    </li>)}</ol>
    {request.transfer_id && <div className="mm-transfer-next"><strong>{progress === 3 ? "Pickup completed" : "Continue pickup management"}</strong>
      <button type="button" className="mm-button light small" onClick={() => onManage(request)}>Open in Redistribution</button>
    </div>}
  </div>;
}

function communityErrorMessage(error, fallback) {
  const status = error?.response?.status;
  if (status === 401) return "Your session has expired. Please sign in again.";
  if (status === 403) return "You do not have permission to view this Store Community information.";
  if (status === 503 && /database setup|database permissions/i.test(error?.response?.data?.detail || "")) {
    return error.response.data.detail;
  }
  if (status === 504 || error?.code === "ECONNABORTED") {
    return "Loading offers timed out. Please try again.";
  }
  if (!error?.response || error?.code === "ERR_NETWORK") {
    return "Unable to connect. Check your connection and retry.";
  }
  return error?.response?.data?.detail || error?.message || fallback;
}

function responseOfferRows(response) {
  if (!Array.isArray(response?.data)) {
    throw new Error("The server returned an invalid offer response.");
  }
  return response.data;
}

function isRequestCancelled(error) {
  return error?.code === "ERR_CANCELED" || error?.name === "CanceledError";
}

export default function CommunityManagement({ stores = [], onNavigate = () => {} }) {
  const currentStoreId = stores[0]?.store_id;
  const [todayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [feedOffers, setFeedOffers] = useState([]);
  const [findOffers, setFindOffers] = useState([]);
  const [sharedOffers, setSharedOffers] = useState([]);
  const [feedTotal, setFeedTotal] = useState(0);
  const [findTotal, setFindTotal] = useState(0);
  const [sharedTotal, setSharedTotal] = useState(0);
  const [feedPage, setFeedPage] = useState(1);
  const [findPage, setFindPage] = useState(1);
  const [sharedPage, setSharedPage] = useState(1);
  const [feedLoadingMore, setFeedLoadingMore] = useState(false);
  const [findLoading, setFindLoading] = useState(false);
  const [sharedLoadingMore, setSharedLoadingMore] = useState(false);
  const [requests, setRequests] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [activeTab, setActiveTab] = useState(() =>
    localStorage.getItem("zerowastenet_community_offer_to_open") ? "find" : "feed"
  );
  const [stockFilter, setStockFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState("earliest_expiry");
  const [filters, setFilters] = useState({
    category: "",
    unit: "",
    city: "",
    publishedFrom: "",
    publishedTo: "",
    expiryFrom: "",
    expiryTo: "",
    minPrice: "",
    maxPrice: "",
    minQuantity: "",
    maxQuantity: "",
    maxDistance: "",
  });
  const [loading, setLoading] = useState(true);
  const [requestsLoading, setRequestsLoading] = useState(true);
  const [sharedLoading, setSharedLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState({ message: "", error: "" });
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [requestStatusFilter, setRequestStatusFilter] = useState("all");
  const [expandedOfferId, setExpandedOfferId] = useState("");
  const [editOffer, setEditOffer] = useState(null);
  const [editValues, setEditValues] = useState({ quantity: "", price: "", description: "" });
  const [requestOffer, setRequestOffer] = useState(null);
  const [requestQuantity, setRequestQuantity] = useState("1");
  const [requestMessage, setRequestMessage] = useState("");
  const [requestMaxUnitPrice, setRequestMaxUnitPrice] = useState("");
  const [recommendationsByOffer, setRecommendationsByOffer] = useState({});
  const [recommendationLoading, setRecommendationLoading] = useState("");
  const [agreementRequest, setAgreementRequest] = useState(null);
  const [agreementValues, setAgreementValues] = useState({
    quantity: "1",
    price: "0",
    fulfillment: "pickup",
    dispatchDate: "",
    dispatchTime: "",
    instructions: "",
  });
  const [detailsRequest, setDetailsRequest] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messageDraft, setMessageDraft] = useState("");
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [routeData, setRouteData] = useState(null);
  const [routeError, setRouteError] = useState("");
  const [routeLoading, setRouteLoading] = useState(false);
  const offerControllersRef = useRef({ feed: null, find: null, shared: null });
  const secondaryControllerRef = useRef(null);
  const loadedOfferTabsRef = useRef({ feed: false, find: false, shared: false });

  function offerParamsForTab(tab, page = 1) {
    if (tab === "feed") {
      return { listing_status: "available", sort: "newest", include_all: true, page, limit: 50 };
    }
    if (tab === "find") return offerSearchParams(page);
    if (tab === "shared") {
      return { owner_only: true, include_inactive: true, sort: "newest", page, limit: 50 };
    }
    return null;
  }

  async function fetchOfferPage(tab, params, page = 1, append = false) {
    const previousController = offerControllersRef.current[tab];
    previousController?.abort();
    const controller = new AbortController();
    offerControllersRef.current[tab] = controller;
    if (tab === "feed") {
      setLoading(!feedOffers.length);
      if (append) setFeedLoadingMore(true);
    } else if (tab === "find") {
      setFindLoading(true);
    } else {
      setSharedLoading(!sharedOffers.length);
      if (append) setSharedLoadingMore(true);
    }
    try {
      const response = await getCommunityFeed(params, { signal: controller.signal });
      if (controller.signal.aborted) return false;
      const rows = responseOfferRows(response);
      const total = Number(rows[0]?.total_count ?? rows.length);
      if (tab === "feed") {
        setFeedOffers((current) => append ? [...current, ...rows] : rows);
        if (!append) setFeedTotal(total);
        setFeedPage(page);
      } else if (tab === "find") {
        setFindOffers((current) => append ? [...current, ...rows] : rows);
        if (!append) setFindTotal(total);
        setFindPage(page);
      } else {
        setSharedOffers((current) => append ? [...current, ...rows] : rows);
        if (!append) setSharedTotal(total);
        setSharedPage(page);
      }
      loadedOfferTabsRef.current[tab] = true;
      return true;
    } catch (error) {
      if (!controller.signal.aborted && !isRequestCancelled(error)) {
        setNotice({ message: "", error: communityErrorMessage(error, "Unable to retrieve offers. Please retry.") });
      }
      return false;
    } finally {
      if (offerControllersRef.current[tab] === controller) {
        offerControllersRef.current[tab] = null;
        if (tab === "feed") {
          setLoading(false);
          setFeedLoadingMore(false);
        } else if (tab === "find") {
          setFindLoading(false);
        } else {
          setSharedLoading(false);
          setSharedLoadingMore(false);
        }
      }
    }
  }

  async function load() {
    secondaryControllerRef.current?.abort();
    const controller = new AbortController();
    secondaryControllerRef.current = controller;
    setNotice({ message: "", error: "" });
    const tab = activeTab;
    const params = offerParamsForTab(tab, 1);
    if (tab !== "feed") setLoading(false);
    const offerPromise = params
      ? fetchOfferPage(tab, params)
      : Promise.resolve(true);
    setRequestsLoading(true);
    const requestsPromise = getCommunityRequests({ signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return false;
        if (!Array.isArray(response?.data)) throw new Error("The server returned an invalid request response.");
        setRequests(response.data);
        return true;
      })
      .catch((error) => {
        if (!controller.signal.aborted && !isRequestCancelled(error)) {
          setNotice({ message: "", error: communityErrorMessage(error, "Unable to load requests. Please retry.") });
        }
        return false;
      })
      .finally(() => {
        if (secondaryControllerRef.current === controller) setRequestsLoading(false);
      });
    const notificationsPromise = getCommunityNotifications({ signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return false;
        if (!Array.isArray(response?.data)) throw new Error("The server returned an invalid notification response.");
        setNotifications(response.data);
        return true;
      })
      .catch((error) => {
        if (!controller.signal.aborted && !isRequestCancelled(error)) {
          setNotice({ message: "", error: communityErrorMessage(error, "Unable to load notifications. Please retry.") });
        }
        return false;
      });
    const [offersLoaded, requestsLoaded, notificationsLoaded] = await Promise.all([
      offerPromise,
      requestsPromise,
      notificationsPromise,
    ]);
    return offersLoaded && requestsLoaded && notificationsLoaded;
  }

  const loadRef = useRef(load);

  useEffect(() => () => {
    secondaryControllerRef.current?.abort();
    Object.values(offerControllersRef.current).forEach((controller) => controller?.abort());
  }, []);

  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    void loadRef.current();
  }, []);

  const submittedRequests = requests.filter((request) =>
    String(request.requesting_store_id) === String(currentStoreId)
  );
  const incomingRequests = requests.filter((request) =>
    String(request.offering_store_id) === String(currentStoreId)
  );
  const incomingGroups = useMemo(() => {
    const groups = new Map();
    incomingRequests.forEach((request) => {
      const key = String(request.offer_id);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(request);
    });
    return [...groups.entries()].map(([offerId, rows]) => ({ offerId, rows }));
  }, [incomingRequests]);
  const incomingByOffer = useMemo(
    () => new Map(incomingGroups.map(({ offerId, rows }) => [String(offerId), rows])),
    [incomingGroups]
  );
  const pendingIncomingCount = incomingRequests.filter((request) => request.status === "pending").length;
  const visibleSubmittedRequests = submittedRequests.filter((request) => {
    if (requestStatusFilter === "all") return true;
    if (requestStatusFilter === "declined") return request.status === "rejected";
    if (requestStatusFilter === "invitation") return request.status === "under_review";
    if (requestStatusFilter === "waiting") return request.agreement_status === "proposed";
    if (requestStatusFilter === "dispatched") return request.transfer_status === "in_transit";
    if (requestStatusFilter === "received") return request.status === "completed" || ["received", "completed"].includes(request.transfer_status);
    if (requestStatusFilter === "cancelled") return request.status === "cancelled" || request.transfer_status === "cancelled";
    if (requestStatusFilter === "accepted") return request.status === "accepted" && request.agreement_status !== "proposed";
    return request.status === requestStatusFilter;
  });
  const activeOfferRequests = useMemo(() => new Map(
    requests.filter((request) => ["pending", "under_review", "accepted"].includes(request.status))
      .map((request) => [`${request.offer_id}:${request.requesting_store_id}`, request])
  ), [requests]);

  function offerSearchParams(page = 1, overrides = {}) {
    const nextFilter = { stockFilter, search, sortBy, filters, ...overrides };
    return {
      include_all: true,
      listing_status: "available",
      page,
      limit: 50,
      sort: nextFilter.sortBy,
      search: nextFilter.search.trim() || undefined,
      transfer_type: ["free", "for_sale"].includes(nextFilter.stockFilter) ? nextFilter.stockFilter : undefined,
      expiring_soon: nextFilter.stockFilter === "expiring_soon" ? true : undefined,
      category: nextFilter.filters.category.trim() || undefined,
      unit: nextFilter.filters.unit.trim() || undefined,
      city: nextFilter.filters.city.trim() || undefined,
      published_from: nextFilter.filters.publishedFrom || undefined,
      published_to: nextFilter.filters.publishedTo || undefined,
      expiry_from: nextFilter.filters.expiryFrom || undefined,
      expiry_to: nextFilter.filters.expiryTo || undefined,
      min_price: nextFilter.filters.minPrice || undefined,
      max_price: nextFilter.filters.maxPrice || undefined,
      min_quantity: nextFilter.filters.minQuantity || undefined,
      max_quantity: nextFilter.filters.maxQuantity || undefined,
      max_distance_km: nextFilter.filters.maxDistance || undefined,
    };
  }

  async function searchStock(overrides = {}) {
    setNotice({ message: "", error: "" });
    return fetchOfferPage("find", offerSearchParams(1, overrides));
  }

  async function loadMoreFeed() {
    const nextPage = feedPage + 1;
    return fetchOfferPage("feed", offerParamsForTab("feed", nextPage), nextPage, true);
  }

  async function loadMoreFind() {
    const nextPage = findPage + 1;
    return fetchOfferPage("find", offerSearchParams(nextPage), nextPage, true);
  }

  async function loadMoreShared() {
    const nextPage = sharedPage + 1;
    return fetchOfferPage("shared", offerParamsForTab("shared", nextPage), nextPage, true);
  }

  function selectTab(tab) {
    setActiveTab(tab);
    if (tab === "feed" && !loadedOfferTabsRef.current.feed) {
      fetchOfferPage("feed", offerParamsForTab("feed", 1));
    } else if (tab === "find" && !loadedOfferTabsRef.current.find) {
      searchStock();
    } else if (tab === "shared" && !loadedOfferTabsRef.current.shared) {
      fetchOfferPage("shared", offerParamsForTab("shared", 1));
    }
  }

  useEffect(() => {
    if (activeTab !== "find") return;
    const targetOfferId = localStorage.getItem("zerowastenet_community_offer_to_open");
    if (!targetOfferId) return;
    const target = document.getElementById(`community-offer-${targetOfferId}`);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      localStorage.removeItem("zerowastenet_community_offer_to_open");
      return;
    }
    if (findOffers.some((offer) => String(offer.offer_id) === String(targetOfferId))) return;
    const controller = new AbortController();
    getCommunityFeed({ offer_id: targetOfferId, owner_only: true, include_inactive: true, limit: 1 }, { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        const row = responseOfferRows(response)[0] || null;
        if (row) setFindOffers((current) => [row, ...current.filter((offer) => String(offer.offer_id) !== String(row.offer_id))]);
      })
      .catch((error) => {
        if (!controller.signal.aborted && !isRequestCancelled(error)) {
          setNotice({ message: "", error: communityErrorMessage(error, "Unable to open the published offer.") });
        }
      });
    return () => controller.abort();
  }, [activeTab, findOffers]);

  async function submitRequest(event) {
    event.preventDefault();
    if (!requestOffer) return;
    setSaving(true);
    setNotice({ message: "", error: "" });
    try {
      await requestCommunityOffer(requestOffer.offer_id, {
        quantity_requested: Number(requestQuantity),
        max_unit_price: requestMaxUnitPrice.trim() ? Number(requestMaxUnitPrice) : null,
        preferred_fulfillment: "pickup",
        message: requestMessage.trim() || null,
      });
      setRequestOffer(null);
      setRequestQuantity("1");
      setRequestMessage("");
      setRequestMaxUnitPrice("");
      if (await load()) setNotice({ message: "Request sent to the store.", error: "" });
    } catch (error) {
      setNotice({ message: "", error: error.response?.data?.detail || error.message || "Unable to send request." });
    } finally {
      setSaving(false);
    }
  }


  function openAgreement(request) {
    setAgreementRequest(request);
    setAgreementValues({
      quantity: String(request.agreed_quantity || request.quantity_requested),
      price: String(request.transfer_type === "free" ? 0 : request.agreed_unit_price ?? request.unit_price ?? 0),
      fulfillment: request.agreed_fulfillment || request.preferred_fulfillment
        || (request.fulfillment_option === "either" ? "pickup" : request.fulfillment_option || "pickup"),
      dispatchDate: request.agreed_dispatch_date || "",
      dispatchTime: String(request.agreed_dispatch_time || "").slice(0, 5),
      instructions: request.agreement_instructions || "",
    });
  }
  async function confirmAgreement(event) {
    event.preventDefault();
    if (!agreementRequest) return;
    setSaving(true);
    setNotice({ message: "", error: "" });
    try {
      const response = await confirmCommunityAgreement(agreementRequest.request_id, {
        agreed_quantity: Number(agreementValues.quantity),
        agreed_unit_price: Number(agreementValues.price),
        agreed_fulfillment: agreementValues.fulfillment,
        agreed_dispatch_date: agreementValues.dispatchDate,
        agreed_dispatch_time: agreementValues.dispatchTime,
        agreement_instructions: agreementValues.instructions.trim() || null,
      });
      setAgreementRequest(null);
      const refreshed = await load();
      if (refreshed) setNotice({
        message: response.data?.status === "confirmed"
          ? "Both stores confirmed. The transfer is ready to track."
          : "Your confirmation is saved. The other store needs to confirm.",
        error: "",
      });
    } catch (error) {
      setNotice({ message: "", error: error.response?.data?.detail || error.message || "Unable to confirm transfer." });
    } finally {
      setSaving(false);
    }
  }


  async function loadRecommendations(offerId) {
    setRecommendationLoading(String(offerId));
    setNotice({ message: "", error: "" });
    try {
      const response = await getCommunityRecommendations(offerId);
      setRecommendationsByOffer((current) => ({ ...current, [String(offerId)]: response.data }));
    } catch (error) {
      setNotice({ message: "", error: communityErrorMessage(error, "Unable to calculate store matches.") });
    } finally {
      setRecommendationLoading("");
    }
  }

  async function chooseRecipient(offer, candidate) {
    if (!window.confirm(`Select ${candidate.store_name} as the pickup store for ${offer.product_name}? They must confirm before contact details are shared.`)) return;
    setSaving(true);
    setNotice({ message: "", error: "" });
    try {
      await selectCommunityRecipient(offer.offer_id, candidate.request_id);
      const refreshed = await load();
      if (refreshed) setNotice({ message: `${candidate.store_name} was invited to confirm pickup. Stock has not been deducted.`, error: "" });
      await loadRecommendations(offer.offer_id);
    } catch (error) {
      setNotice({ message: "", error: error.response?.data?.detail || error.message || "Unable to select recipient." });
    } finally {
      setSaving(false);
    }
  }


  async function closeOffer(offer) {
    setSaving(true);
    setNotice({ message: "", error: "" });
    try {
      await updateCommunityOffer(offer.offer_id, { listing_status: "cancelled" });
      if (await load()) setNotice({ message: "Listing cancelled.", error: "" });
    } catch (error) {
      setNotice({ message: "", error: error.response?.data?.detail || error.message || "Unable to cancel listing." });
    } finally {
      setSaving(false);
    }
  }

  function beginEditOffer(offer) {
    setEditOffer(offer);
    setEditValues({
      quantity: String(offer.quantity_available),
      price: String(offer.unit_price ?? 0),
      description: offer.description || "",
    });
  }

  async function saveOfferEdits(event) {
    event.preventDefault();
    if (!editOffer) return;
    setSaving(true);
    setNotice({ message: "", error: "" });
    try {
      await updateCommunityOffer(editOffer.offer_id, {
        quantity_available: Number(editValues.quantity),
        unit_price: editOffer.transfer_type === "free" ? 0 : Number(editValues.price),
        description: editValues.description.trim() || null,
      });
      setEditOffer(null);
      if (await load()) setNotice({ message: "Listing updated.", error: "" });
    } catch (error) {
      setNotice({ message: "", error: error.response?.data?.detail || error.message || "Unable to update listing." });
    } finally {
      setSaving(false);
    }
  }

  async function openDetails(request) {
    setDetailsRequest(request);
    setMessages([]);
    setMessageDraft("");
    if (!["accepted", "completed"].includes(request.status)) return;
    setMessagesLoading(true);
    try {
      const response = await getCommunityMessages(request.request_id);
      setMessages(Array.isArray(response.data) ? response.data : []);
    } catch (error) {
      setNotice({ message: "", error: error.response?.data?.detail || error.message || "Unable to load private messages." });
    } finally {
      setMessagesLoading(false);
    }
  }

  async function sendMessage(event) {
    event.preventDefault();
    if (!detailsRequest || !messageDraft.trim()) return;
    setSaving(true);
    try {
      const response = await sendCommunityMessage(detailsRequest.request_id, messageDraft.trim());
      setMessages((current) => [...current, response.data]);
      setMessageDraft("");
      await load();
    } catch (error) {
      setNotice({ message: "", error: error.response?.data?.detail || error.message || "Unable to send private message." });
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    if (!detailsRequest || !["accepted", "completed"].includes(detailsRequest.status)) {
      setRouteData(null);
      setRouteError("");
      return undefined;
    }
    const source = {
      store_id: detailsRequest.offering_store_id,
      store_name: detailsRequest.offering_store_name,
      address: detailsRequest.offering_store_address,
      latitude: detailsRequest.offering_store_latitude,
      longitude: detailsRequest.offering_store_longitude,
    };
    const destination = {
      store_id: detailsRequest.requesting_store_id,
      store_name: detailsRequest.requesting_store_name,
      address: detailsRequest.requesting_store_address,
      latitude: detailsRequest.requesting_store_latitude,
      longitude: detailsRequest.requesting_store_longitude,
    };
    if (source.latitude == null || source.longitude == null
        || destination.latitude == null || destination.longitude == null) {
      setRouteData(null);
      setRouteError("Route is unavailable because one or both stores have no registered coordinates.");
      return undefined;
    }
    let active = true;
    setRouteLoading(true);
    setRouteData(null);
    setRouteError("");
    getStoreRoute(source, destination)
      .then((response) => { if (active) setRouteData(response.data); })
      .catch((error) => {
        if (active) setRouteError(error.response?.data?.detail || "Road route could not be calculated.");
      })
      .finally(() => { if (active) setRouteLoading(false); });
    return () => { active = false; };
  }, [detailsRequest]);

  async function openNotification(notification) {
    try {
      const response = await getCommunityRequest(notification.interest_id);
      await markCommunityNotificationRead(notification.notification_id);
      await load();
      setNotificationOpen(false);
      onNavigate("redistribution", { requestId: String(response.data.request_id) });
    } catch (error) {
      setNotice({ message: "", error: error.response?.data?.detail || error.message || "Unable to open notification." });
    }
  }

  const unreadCount = notifications.filter((notification) => !notification.is_read).length;
  const requestCard = (request, incoming = false) => (
    <article className="mm-request-card" key={request.request_id}>
      <div className="mm-request-card-heading">
        <div>
          <strong>{request.product_name || "Product"}</strong>
          <span>{incoming
            ? `${request.requesting_store_name || "Store"} · ${request.requesting_store_city || "City unavailable"}`
            : `${request.offering_store_name || "Store"} · ${request.offering_store_city || "City unavailable"}`}</span>
        </div>
        <StatusBadge>{statusLabel(request)}</StatusBadge>
      </div>
      <p>Requested {request.quantity_requested} {request.unit || "units"} · {request.quantity_available} offered · Expires {dateLabel(request.expiry_date)}</p>
      {request.message && <blockquote>{request.message}</blockquote>}
      <div className="mm-request-card-meta">
        <span>Request sent {dateTimeLabel(request.created_at)}</span>
        <div className="mm-row-actions">
          <button type="button" className="mm-button light small" onClick={() => openDetails(request)}>View details</button>
          <button type="button" className="mm-button light small" onClick={() => onNavigate("redistribution", { requestId: String(request.request_id) })}>Open in Redistribution</button>
        </div>
      </div>
      {incoming && request.status === "pending" && <div className="mm-request-actions">
        <span className="mm-muted">Compare the interested stores under My Shared Products and select one recipient.</span>
      </div>}
      {!incoming && request.status === "under_review" && <div className="mm-request-actions">
        <span className="mm-muted">Your store was selected. Confirm or decline the pickup invitation in Redistribution.</span>
        <button type="button" className="mm-button primary" onClick={() => onNavigate("redistribution", { requestId: String(request.request_id) })}>Review invitation</button>
      </div>}
      {incoming && request.status === "under_review" && <div className="mm-request-actions"><span className="mm-muted">Invitation sent. Waiting for the selected store to confirm pickup.</span></div>}
      {incoming && request.status === "accepted" && request.agreement_status !== "confirmed" && <div className="mm-request-actions">
        <button type="button" className="mm-button primary" disabled={saving} onClick={() => openAgreement(request)}>Confirm transfer</button>
      </div>}
      {!incoming && request.status === "accepted" && request.agreement_status !== "confirmed" && <div className="mm-request-actions">
        <button type="button" className="mm-button primary" disabled={saving} onClick={() => openAgreement(request)}>Review and confirm</button>
      </div>}
      {!incoming && ["pending", "accepted"].includes(request.status) && !request.transfer_id && <div className="mm-request-actions">
        <button type="button" className="mm-button light" disabled={saving} onClick={() => cancelRequest(request)}>Cancel request</button>
      </div>}
      {request.transfer_id && <TransferProgress request={request} onManage={(selected) => onNavigate("redistribution", { requestId: String(selected.request_id) })} />}
    </article>
  );

  return <div className="mm-page mm-community-page">
    <header className="mm-heading">
      <span className="mm-heading-icon"><Store size={21} /></span>
      <div className="mm-heading-copy"><span className="mm-eyebrow">STORE SHARING CENTRE</span><h2>Share and find stock</h2><p>Browse active offers, manage requests, and follow confirmed transfers.</p></div>
      <div className="mm-community-actions">
        <div className="mm-notification-wrap">
          <button type="button" className="mm-notification-button" aria-label={`${unreadCount} unread notifications`} onClick={() => setNotificationOpen((open) => !open)}>
            <Bell size={18} />{unreadCount > 0 && <span>{unreadCount}</span>}
          </button>
          {notificationOpen && <div className="mm-notification-panel">
            <div className="mm-notification-heading"><strong>Notifications</strong><span>{unreadCount} unread</span></div>
            {notifications.length ? notifications.map((notification) => <article className={notification.is_read ? "" : "unread"} key={notification.notification_id}>
              <strong>{notification.title}</strong><p>{notification.body}</p><small>{dateTimeLabel(notification.created_at)}</small>
              <button type="button" className="mm-button small primary" onClick={() => openNotification(notification)}>Open request</button>
            </article>) : <div className="mm-empty"><strong>No notifications</strong><span>New requests will appear here.</span></div>}
          </div>}
        </div>
        <button type="button" className="mm-button light" onClick={load} disabled={loading}><RefreshCw size={15} /> Refresh</button>
      </div>
    </header>
    <Notice {...notice} onDismiss={() => setNotice({ message: "", error: "" })} />

    <nav className="mm-community-tabs" aria-label="Store Community sections">
      {[
        ["feed", "Community Feed", feedTotal],
        ["find", "Find Products", findTotal],
        ["requests", "My Requests", submittedRequests.length],
        ["shared", "My Shared Products", sharedTotal],
      ].map(([id, title, count]) =>
        <button type="button" key={id} className={activeTab === id ? "active" : ""} aria-current={activeTab === id ? "page" : undefined} onClick={() => selectTab(id)}>
          {title}<span>{count}</span>
        </button>
      )}
    </nav>

    {activeTab === "feed" && <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>Community Feed</h3><p>Latest active posts from registered stores · newest first.</p></div><button type="button" className="mm-button light" onClick={() => setActiveTab("find")}>Find products</button></div>
      {loading && !feedOffers.length ? <div className="mm-loading"><span className="mm-spinner" /> Loading community posts…</div>
        : feedOffers.length ? <div className="mm-community-feed mm-community-scroll-feed">
          {feedOffers.map((offer) => {
            const ownListing = String(offer.store_id) === String(currentStoreId);
            return <div id={`community-offer-${offer.offer_id}`} key={offer.offer_id}>
              <OfferCard offer={offer} ownListing={ownListing}
                activeRequest={activeOfferRequests.get(`${offer.offer_id}:${currentStoreId}`)}
                onRequest={(selectedOffer) => { setRequestOffer(selectedOffer); setRequestQuantity("1"); setRequestMessage(""); setRequestMaxUnitPrice(""); }}
                canRequest={selectedOfferCanBeRequested(offer, currentStoreId)}
                onClose={closeOffer} saving={saving} />
            </div>;
          })}
        </div> : <div className="mm-empty"><strong>No active product offers are currently available.</strong><span>New stock offers from registered stores will appear here.</span></div>}
      {loading && feedOffers.length > 0 && <p className="mm-muted">Refreshing offers…</p>}
      {feedOffers.length < feedTotal && <div className="mm-pagination">
        <span>Showing {feedOffers.length} of {feedTotal} active posts</span>
        <button type="button" className="mm-button light" disabled={feedLoadingMore} onClick={loadMoreFeed}>{feedLoadingMore ? "Loading…" : "Load more posts"}</button>
      </div>}
    </section>}

    {activeTab === "find" && <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>Find Products</h3><p>Search active posts across registered stores. Results are ordered by nearest expiry.</p></div></div>
      <form className="mm-community-stock-toolbar" onSubmit={(event) => { event.preventDefault(); searchStock(); }}>
        <label className="mm-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search product, store, batch or city" /></label>
        <div className="mm-filter-row" role="group" aria-label="Filter available stock">
          {[["all", "All"], ["free", "Free"], ["for_sale", "For Sale"], ["expiring_soon", "Expiring Soon"]].map(([value, label]) =>
            <button type="button" className={`mm-filter ${stockFilter === value ? "active" : ""}`} key={value} onClick={() => { setStockFilter(value); searchStock({ stockFilter: value }); }}>{label}</button>
          )}
        </div>
        <div className="mm-community-advanced-filters">
          <label>Category<input value={filters.category} onChange={(event) => setFilters((value) => ({ ...value, category: event.target.value }))} placeholder="Any category" /></label>
          <label>Unit<input value={filters.unit} onChange={(event) => setFilters((value) => ({ ...value, unit: event.target.value }))} placeholder="Any unit" /></label>
          <label>City<input value={filters.city} onChange={(event) => setFilters((value) => ({ ...value, city: event.target.value }))} placeholder="Any city" /></label>
          <label>Published from<input type="date" value={filters.publishedFrom} onChange={(event) => setFilters((value) => ({ ...value, publishedFrom: event.target.value }))} /></label>
          <label>Published to<input type="date" value={filters.publishedTo} onChange={(event) => setFilters((value) => ({ ...value, publishedTo: event.target.value }))} /></label>
          <label>Expiry from<input type="date" value={filters.expiryFrom} onChange={(event) => setFilters((value) => ({ ...value, expiryFrom: event.target.value }))} /></label>
          <label>Expiry to<input type="date" value={filters.expiryTo} onChange={(event) => setFilters((value) => ({ ...value, expiryTo: event.target.value }))} /></label>
          <label>Min price<input type="number" min="0" step="0.01" value={filters.minPrice} onChange={(event) => setFilters((value) => ({ ...value, minPrice: event.target.value }))} /></label>
          <label>Max price<input type="number" min="0" step="0.01" value={filters.maxPrice} onChange={(event) => setFilters((value) => ({ ...value, maxPrice: event.target.value }))} /></label>
          <label>Min quantity<input type="number" min="0" value={filters.minQuantity} onChange={(event) => setFilters((value) => ({ ...value, minQuantity: event.target.value }))} /></label>
          <label>Max quantity<input type="number" min="0" value={filters.maxQuantity} onChange={(event) => setFilters((value) => ({ ...value, maxQuantity: event.target.value }))} /></label>
          <label>Distance up to (km)<input type="number" min="0" max="500" value={filters.maxDistance} onChange={(event) => setFilters((value) => ({ ...value, maxDistance: event.target.value }))} /></label>
          <label>Sort<select value={sortBy} onChange={(event) => setSortBy(event.target.value)}><option value="earliest_expiry">Nearest expiry</option><option value="nearest">Closest store</option><option value="lowest_price">Lowest price</option><option value="newest">Recently published</option></select></label>
        </div>
        <div className="mm-form-actions">
          <span>{findTotal} matching posts</span>
          <button type="button" className="mm-button light" onClick={() => {
            setSearch("");
            setStockFilter("all");
            setSortBy("earliest_expiry");
            setFilters({ category: "", unit: "", city: "", publishedFrom: "", publishedTo: "", expiryFrom: "", expiryTo: "", minPrice: "", maxPrice: "", minQuantity: "", maxQuantity: "", maxDistance: "" });
            searchStock({ search: "", stockFilter: "all", sortBy: "earliest_expiry", filters: { category: "", unit: "", city: "", publishedFrom: "", publishedTo: "", expiryFrom: "", expiryTo: "", minPrice: "", maxPrice: "", minQuantity: "", maxQuantity: "", maxDistance: "" } });
          }}>Clear filters</button>
          <button type="submit" className="mm-button primary" disabled={findLoading}>{findLoading ? "Searching…" : "Search products"}</button>
        </div>
      </form>
      {findLoading && !findOffers.length ? <div className="mm-loading"><span className="mm-spinner" /> Searching active offers…</div>
        : findOffers.length ? <div className="mm-community-feed">
          {findOffers.map((offer) => {
            const ownListing = String(offer.store_id) === String(currentStoreId);
            return <div id={`community-offer-${offer.offer_id}`} key={offer.offer_id}>
              <OfferCard offer={offer} ownListing={ownListing}
                activeRequest={activeOfferRequests.get(`${offer.offer_id}:${currentStoreId}`)}
                onRequest={(selectedOffer) => { setRequestOffer(selectedOffer); setRequestQuantity("1"); setRequestMessage(""); setRequestMaxUnitPrice(""); }}
                canRequest={selectedOfferCanBeRequested(offer, currentStoreId)}
                onClose={closeOffer} saving={saving} />
            </div>;
          })}
        </div> : <div className="mm-empty"><strong>No matching offers</strong><span>Try a different search or clear some filters.</span></div>}
      {findLoading && findOffers.length > 0 && <p className="mm-muted">Refreshing search results…</p>}
      {findOffers.length < findTotal && <div className="mm-pagination">
        <span>Showing {findOffers.length} of {findTotal} results</span>
        <button type="button" className="mm-button light" disabled={findLoading} onClick={loadMoreFind}>{findLoading ? "Loading…" : "Load more results"}</button>
      </div>}
    </section>}

    {activeTab === "requests" && <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>My Requests</h3><p>Review every stock request from submission through receipt.</p></div>
        <label className="mm-select-field mm-compact-select">Status
          <select value={requestStatusFilter} onChange={(event) => setRequestStatusFilter(event.target.value)}>
            <option value="all">All requests</option><option value="pending">Pending</option><option value="invitation">Selected invitation</option><option value="accepted">Accepted</option>
            <option value="declined">Declined</option><option value="waiting">Waiting for confirmation</option>
            <option value="dispatched">Dispatched</option><option value="received">Received</option><option value="cancelled">Cancelled</option>
          </select>
        </label>
      </div>
      {requestsLoading ? <div className="mm-loading"><span className="mm-spinner" /> Loading requests…</div>
        : visibleSubmittedRequests.length ? <div className="mm-request-list">{visibleSubmittedRequests.map((request) => requestCard(request))}</div>
          : <div className="mm-empty"><strong>{submittedRequests.length ? "No requests in this status" : "No requests sent"}</strong><span>Requests and their updates will appear here.</span>{!submittedRequests.length && <button type="button" className="mm-button primary" onClick={() => setActiveTab("find")}>Find products</button>}</div>}
    </section>}

    {activeTab === "shared" && <section className="mm-panel">
      <div className="mm-panel-heading">
        <div><h3>My Shared Products</h3><p>Manage your active listings and see every request grouped by offer.</p></div>
        {pendingIncomingCount > 0 && <StatusBadge tone="waiting_for_confirmation">{pendingIncomingCount} new requests</StatusBadge>}
      </div>
      {sharedLoading && !sharedOffers.length ? <div className="mm-loading"><span className="mm-spinner" /> Loading your listings…</div>
        : sharedOffers.length ? <div className="mm-shared-listings">
          {sharedOffers.map((offer) => {
            const rows = incomingByOffer.get(String(offer.offer_id)) || [];
            const expanded = expandedOfferId === String(offer.offer_id);
            return <section className="mm-shared-listing" key={offer.offer_id}>
              <OfferCard
                offer={offer}
                ownListing
                manageListing
                incomingCount={rows.length}
                hasActiveRequests={rows.some((request) => ["pending", "under_review", "accepted"].includes(request.status))}
                onClose={closeOffer}
                onEdit={beginEditOffer}
                onViewRequests={(selectedOffer) => setExpandedOfferId((current) =>
                  current === String(selectedOffer.offer_id) ? "" : String(selectedOffer.offer_id)
                )}
                saving={saving}
              />
              {expanded && <div className="mm-shared-requests">
                <div className="mm-panel-subsection"><div><h4>Requests for {offer.product_name}</h4><p>Compare all requests for this listing together.</p></div>
                  <StatusBadge>{rows.length} {rows.length === 1 ? "request" : "requests"}</StatusBadge>
                </div>
                <div className="mm-recommendation-panel">
                  <div className="mm-panel-subsection"><div><h4><Sparkles size={16} /> Top store matches</h4><p>Compare eligible requests using real road routes when available, requested quantity, price budget, expiry and pickup preference.</p></div>
                    <button type="button" className="mm-button primary small" disabled={recommendationLoading === String(offer.offer_id) || !rows.some((request) => request.status === "pending")} onClick={() => loadRecommendations(offer.offer_id)}>{recommendationLoading === String(offer.offer_id) ? "Calculating…" : "Find best 5 stores"}</button>
                  </div>
                  {recommendationsByOffer[String(offer.offer_id)] && <>
                    <p className="mm-recommendation-note">Transparent weighted matching: route distance, quantity fit, stated price ceiling, expiry urgency and pickup compatibility. Missing route or budget data is not invented.</p>
                    {recommendationsByOffer[String(offer.offer_id)].recommendations?.length ? <div className="mm-recommendation-list">{recommendationsByOffer[String(offer.offer_id)].recommendations.map((candidate) => <article className="mm-recommendation-card" key={candidate.request_id}>
                      <div className="mm-recommendation-rank">#{candidate.rank}</div><div className="mm-recommendation-content"><strong>{candidate.store_name || "Requesting store"}</strong><span>{candidate.city || "City unavailable"} · Requested {candidate.quantity_requested} {offer.unit || "units"}</span><small>{candidate.route_available ? `${candidate.route_distance_km} km road route · about ${Math.round(candidate.route_duration_minutes)} min` : "Road route unavailable"}{candidate.max_unit_price != null ? ` · Budget ${currency(candidate.max_unit_price)}/unit` : " · No budget supplied"}</small><small>{(candidate.reasons || []).slice(0, 3).join(" · ")}</small></div><div className="mm-recommendation-score"><strong>{candidate.match_score}%</strong><span>match</span><button type="button" className="mm-button primary small" disabled={saving || rows.some((request) => request.status === "under_review")} onClick={() => chooseRecipient(offer, candidate)}>Select store</button></div>
                    </article>)}</div> : <div className="mm-empty"><strong>No eligible matches yet</strong><span>Requests that exceed available stock or stated price limits will not be recommended.</span></div>}
                    {rows.some((request) => request.status === "under_review") && <p className="mm-muted">One selected store is already being asked to confirm. Wait for its response before choosing another.</p>}
                  </>}
                </div>
                {rows.length ? <div className="mm-request-list">{rows.map((request) => requestCard(request, true))}</div>
                  : <div className="mm-empty"><strong>No requests for this listing</strong><span>New requests will appear here.</span></div>}
              </div>}
            </section>;
          })}
        </div> : <div className="mm-empty"><strong>You have not shared any products</strong><span>Publish an offer from Expiry Management to see it here.</span></div>}
      {sharedOffers.length < sharedTotal && <div className="mm-pagination">
        <span>Showing {sharedOffers.length} of {sharedTotal} listings</span>
        <button type="button" className="mm-button light" disabled={sharedLoadingMore} onClick={loadMoreShared}>{sharedLoadingMore ? "Loading…" : "Load more listings"}</button>
      </div>}
    </section>}

    {editOffer && <div className="mm-sharing-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !saving && setEditOffer(null)}>
      <section className="mm-sharing-dialog mm-sharing-dialog-compact" role="dialog" aria-modal="true" aria-labelledby="edit-shared-offer-title">
        <div className="mm-panel-heading"><div><h3 id="edit-shared-offer-title">Edit listing</h3><p>{editOffer.product_name} · Batch {editOffer.batch_code || editOffer.batch_id}</p></div><button type="button" className="mm-close" aria-label="Close dialog" onClick={() => setEditOffer(null)}>×</button></div>
        <form className="mm-form-grid" onSubmit={saveOfferEdits}>
          <label>Quantity shared<input type="number" required min="1" step="1" value={editValues.quantity} onChange={(event) => setEditValues((value) => ({ ...value, quantity: event.target.value }))} /></label>
          {editOffer.transfer_type === "for_sale" && <label>Price per unit (₹)<input type="number" required min="0" step="0.01" value={editValues.price} onChange={(event) => setEditValues((value) => ({ ...value, price: event.target.value }))} /></label>}
          <label className="wide">Optional message<textarea rows="3" maxLength="1000" value={editValues.description} onChange={(event) => setEditValues((value) => ({ ...value, description: event.target.value }))} /></label>
          <div className="mm-form-actions"><button type="button" className="mm-button light" onClick={() => setEditOffer(null)} disabled={saving}>Cancel</button><button type="submit" className="mm-button primary" disabled={saving || Number(editValues.quantity) < 1}>{saving ? "Saving…" : "Save changes"}</button></div>
        </form>
      </section>
    </div>}

    {requestOffer && <div className="mm-sharing-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !saving && setRequestOffer(null)}>
      <section className="mm-sharing-dialog mm-sharing-dialog-compact" role="dialog" aria-modal="true" aria-labelledby="request-stock-title">
        <div className="mm-panel-heading"><div><h3 id="request-stock-title">Request stock</h3><p>{requestOffer.product_name} from {requestOffer.store_name} · {requestOffer.city || "City unavailable"}</p></div><button type="button" className="mm-close" aria-label="Close dialog" onClick={() => setRequestOffer(null)}>×</button></div>
        <div className="mm-agreement-summary">
          <div><span>Available</span><strong>{requestOffer.quantity_unreserved ?? requestOffer.quantity_available} {requestOffer.unit || "units"}</strong></div>
          <div><span>Batch / expiry</span><strong>{requestOffer.batch_code || requestOffer.batch_id} · {dateLabel(requestOffer.expiry_date)} ({requestOffer.days_to_expiry === 0 ? "today" : `${requestOffer.days_to_expiry} days`})</strong></div>
          <div><span>Offer</span><strong>{requestOffer.transfer_type === "free" ? "Free" : `${currency(requestOffer.unit_price)} per ${requestOffer.unit || "unit"}`}</strong></div>
          <div><span>Distance</span><strong>{requestOffer.distance_km != null ? `${requestOffer.distance_km} km` : "Unavailable"}</strong></div>
          <div><span>Collection</span><strong>{requestOffer.fulfillment_option || "Pickup"}</strong></div>
        </div>
        <form className="mm-form-grid" onSubmit={submitRequest}>
          <label>Quantity requested<input type="number" required min="1" max={requestOffer.quantity_unreserved ?? requestOffer.quantity_available} value={requestQuantity} onChange={(event) => setRequestQuantity(event.target.value)} /></label>
          {requestOffer.transfer_type === "for_sale" && <label>Maximum unit price you can pay (₹)<input type="number" min="0" step="0.01" value={requestMaxUnitPrice} onChange={(event) => setRequestMaxUnitPrice(event.target.value)} placeholder="Optional budget" /></label>}
          <div className="mm-form-note wide">Collection only: your store owner collects the stock from the offering store using your own vehicle.</div>
          <label className="wide">Optional message<textarea rows="2" maxLength="1000" value={requestMessage} onChange={(event) => setRequestMessage(event.target.value)} placeholder="Add a short note for the store" /></label>
          <div className="mm-form-actions"><button type="button" className="mm-button light" onClick={() => setRequestOffer(null)} disabled={saving}>Cancel</button><button type="submit" className="mm-button primary" disabled={saving || Number(requestQuantity) > Number(requestOffer.quantity_unreserved ?? requestOffer.quantity_available)}>{saving ? "Sending…" : "Submit request"}</button></div>
        </form>
      </section>
    </div>}

    {agreementRequest && <div className="mm-sharing-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !saving && setAgreementRequest(null)}>
      <section className="mm-sharing-dialog mm-sharing-dialog-compact" role="dialog" aria-modal="true" aria-labelledby="agreement-title">
        <div className="mm-panel-heading"><div><h3 id="agreement-title">Confirm transfer details</h3><p>Both stores must confirm these same terms before stock is reserved.</p></div><button type="button" className="mm-close" aria-label="Close dialog" onClick={() => setAgreementRequest(null)}>×</button></div>
        <div className="mm-agreement-summary">
          <div><span>Product / batch</span><strong>{agreementRequest.product_name} · {agreementRequest.batch_code || agreementRequest.batch_id}</strong></div>
          <div><span>From</span><strong>{agreementRequest.offering_store_name}</strong></div>
          <div><span>To</span><strong>{agreementRequest.requesting_store_name}</strong></div>
          <div><span>Offer</span><strong>{agreementRequest.transfer_type === "free" ? "Free" : `${currency(agreementRequest.unit_price)} per ${agreementRequest.unit || "unit"}`}</strong></div>
          <div><span>Expiry</span><strong>{dateLabel(agreementRequest.expiry_date)}</strong></div>
        </div>
        <form className="mm-form-grid" onSubmit={confirmAgreement}>
          <label>Final quantity<input type="number" required min="1" max={agreementRequest.quantity_requested} value={agreementValues.quantity} onChange={(event) => setAgreementValues((value) => ({ ...value, quantity: event.target.value }))} /></label>
          <label>Price per unit (₹)<input type="number" required min="0" step="0.01" disabled={agreementRequest.transfer_type === "free"} value={agreementRequest.transfer_type === "free" ? "0" : agreementValues.price} onChange={(event) => setAgreementValues((value) => ({ ...value, price: event.target.value }))} /></label>
          <label>Collection or delivery<select value={agreementValues.fulfillment} onChange={(event) => setAgreementValues((value) => ({ ...value, fulfillment: event.target.value }))}><option value="pickup" disabled={agreementRequest.fulfillment_option === "delivery"}>Collection</option><option value="delivery" disabled={agreementRequest.fulfillment_option === "pickup"}>Delivery</option><option value="either" disabled={agreementRequest.fulfillment_option !== "either"}>Either</option></select></label>
          <label>Expected dispatch date<input type="date" min={todayDate} required value={agreementValues.dispatchDate} onChange={(event) => setAgreementValues((value) => ({ ...value, dispatchDate: event.target.value }))} /></label>
          <label>Expected dispatch time<input type="time" required value={agreementValues.dispatchTime} onChange={(event) => setAgreementValues((value) => ({ ...value, dispatchTime: event.target.value }))} /></label>
          <label className="wide">Transfer instructions<textarea rows="2" maxLength="1000" value={agreementValues.instructions} onChange={(event) => setAgreementValues((value) => ({ ...value, instructions: event.target.value }))} /></label>
          <div className="mm-form-actions"><button type="button" className="mm-button light" onClick={() => setAgreementRequest(null)} disabled={saving}>Cancel</button><button type="submit" className="mm-button primary" disabled={saving || Number(agreementValues.quantity) > Number(agreementRequest.quantity_requested)}>{saving ? "Saving…" : "Confirm transfer"}</button></div>
        </form>
      </section>
    </div>}

    {detailsRequest && <div className="mm-sharing-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setDetailsRequest(null)}>
      <section className="mm-sharing-dialog mm-sharing-dialog-compact" role="dialog" aria-modal="true" aria-labelledby="request-details-title">
        <div className="mm-panel-heading"><div><h3 id="request-details-title">Request details</h3><p>{detailsRequest.product_name} · {statusLabel(detailsRequest)}</p></div><button type="button" className="mm-close" aria-label="Close details" onClick={() => setDetailsRequest(null)}>×</button></div>
        <div className="mm-agreement-summary">
          <div><span>From</span><strong>{detailsRequest.offering_store_name} · {detailsRequest.offering_store_city || "City unavailable"}</strong></div>
          <div><span>To</span><strong>{detailsRequest.requesting_store_name} · {detailsRequest.requesting_store_city || "City unavailable"}</strong></div>
          <div><span>Requested</span><strong>{detailsRequest.quantity_requested} {detailsRequest.unit || "units"}</strong></div>
          <div><span>Batch / expiry</span><strong>{detailsRequest.batch_code || detailsRequest.batch_id} · {dateLabel(detailsRequest.expiry_date)}</strong></div>
          <div><span>Source / destination</span><strong>{detailsRequest.offering_store_name} → {detailsRequest.requesting_store_name}</strong></div>
          <div><span>Message</span><strong>{detailsRequest.message || "No message"}</strong></div>
          <div><span>Request time</span><strong>{dateTimeLabel(detailsRequest.created_at)}</strong></div>
          {detailsRequest.agreement_status !== "not_started" && <>
            <div><span>Agreed terms</span><strong>{detailsRequest.agreed_quantity} · {detailsRequest.transfer_type === "free" ? "Free" : `${currency(detailsRequest.agreed_unit_price)} per ${detailsRequest.unit || "unit"}`}</strong></div>
            <div><span>Collection / dispatch</span><strong>{detailsRequest.agreed_fulfillment || detailsRequest.fulfillment_option || "Not set"} · {dateLabel(detailsRequest.agreed_dispatch_date)} {String(detailsRequest.agreed_dispatch_time || "").slice(0, 5)}</strong></div>
            <div><span>Instructions</span><strong>{detailsRequest.agreement_instructions || "None"}</strong></div>
          </>}
        </div>
        { ["accepted", "completed"].includes(detailsRequest.status) && <section className="mm-agreement-summary">
          <div><span>Offering store contact</span><strong>{detailsRequest.offering_store_name} · {detailsRequest.offering_store_phone || "Phone unavailable"} · {detailsRequest.offering_store_address || "Address unavailable"}</strong></div>
          <div><span>Receiving store contact</span><strong>{detailsRequest.requesting_store_name} · {detailsRequest.requesting_store_phone || "Phone unavailable"} · {detailsRequest.requesting_store_address || "Address unavailable"}</strong></div>
        </section>}
        {detailsRequest.transfer_id && detailsRequest.offering_store_latitude != null
          && detailsRequest.offering_store_longitude != null
          && detailsRequest.requesting_store_latitude != null
          && detailsRequest.requesting_store_longitude != null && <section className="mm-request-route">
          <div className="mm-panel-subsection"><div><h4>Transfer route</h4><p>Registered store locations and road route from OpenStreetMap.</p></div></div>
          <StoreMap source={{
            store_id: detailsRequest.offering_store_id,
            store_name: detailsRequest.offering_store_name,
            address: detailsRequest.offering_store_address,
            latitude: detailsRequest.offering_store_latitude,
            longitude: detailsRequest.offering_store_longitude,
          }} stores={[{
            store_id: detailsRequest.requesting_store_id,
            store_name: detailsRequest.requesting_store_name,
            address: detailsRequest.requesting_store_address,
            latitude: detailsRequest.requesting_store_latitude,
            longitude: detailsRequest.requesting_store_longitude,
          }]} selectedStore={{ store_id: detailsRequest.requesting_store_id }} routeGeometry={routeData?.geometry} loading={routeLoading} height={260} />
          {routeData ? <p className="mm-route-summary">Road distance: <strong>{routeData.distance_km} km</strong> · Estimated travel: <strong>{Math.round(routeData.duration_minutes)} min</strong></p>
            : <p className="mm-muted">{routeError || "Calculating road route…"}</p>}
        </section>}
        {detailsRequest.transfer_id && (detailsRequest.offering_store_latitude == null
          || detailsRequest.offering_store_longitude == null
          || detailsRequest.requesting_store_latitude == null
          || detailsRequest.requesting_store_longitude == null)
          && <p className="mm-muted">{routeError || "Road route unavailable because a store has no registered coordinates."}</p>}
        {["accepted", "completed"].includes(detailsRequest.status) && <section className="mm-private-chat">
          <div className="mm-panel-subsection"><div><h4><MessageSquare size={16} /> Private messages</h4><p>Only the two stores in this accepted request can read this conversation.</p></div></div>
          <div className="mm-chat-log" role="log" aria-live="polite">
            {messagesLoading ? <span>Loading messages…</span> : messages.length
              ? messages.map((message) => <article key={message.message_id} className={String(message.sender_store_id) === String(currentStoreId) ? "own" : ""}>
                <strong>{String(message.sender_store_id) === String(currentStoreId) ? "Your store" : "Other store"}</strong>
                <p>{message.message_text}</p><small>{dateTimeLabel(message.created_at)}</small>
              </article>)
              : <span>No messages yet. Discuss the agreed transfer details here.</span>}
          </div>
          <form className="mm-chat-compose" onSubmit={sendMessage}>
            <label className="visually-hidden" htmlFor="community-message">Write a private message</label>
            <textarea id="community-message" rows="2" maxLength="2000" value={messageDraft} onChange={(event) => setMessageDraft(event.target.value)} placeholder="Write a message to the other store" />
            <button type="submit" className="mm-button primary" disabled={saving || !messageDraft.trim()}>Send message</button>
          </form>
        </section>}
        {detailsRequest.transfer_id && <TransferProgress request={detailsRequest} onManage={(selected) => onNavigate("redistribution", { requestId: String(selected.request_id) })} />}
      </section>
    </div>}

  </div>;
}
