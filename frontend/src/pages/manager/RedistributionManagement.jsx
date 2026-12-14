import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Bell,
  Package,
  RefreshCw,
  Search,
  Store,
} from "lucide-react";
import {
  confirmCommunityAgreement,
  decideCommunityRequest,
  getCommunityMessages,
  getCommunityNotifications,
  getCommunityRequest,
  getCommunityRequests,
  getStoreRoute,
  getTransferRequests,
  markCommunityNotificationRead,
  sendCommunityMessage,
  updateTransferStatus,
} from "../../services/api";
import StoreMap from "../../components/StoreMap";
import "./ManagerModules.css";

const number = (value) => (Number(value) || 0).toLocaleString("en-IN");
const currency = (value) => `₹${(Number(value) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const dateLabel = (value) => {
  if (!value) return "—";
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
};
const dateTimeLabel = (value) => value
  ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })
  : "—";
const errorText = (error) => error?.response?.data?.detail || error?.message || "The request could not be completed.";

function StatusBadge({ children, tone = "" }) {
  return <span className={`mm-status ${tone}`}>{children}</span>;
}

function simpleStatus(request, currentStoreId) {
  if (request.status === "rejected" || request.status === "cancelled" || request.transfer_status === "cancelled") {
    return ["rejected", "cancelled"].includes(request.status) ? "Rejected" : "Cancelled";
  }
  if (request.status === "completed" || ["received", "completed"].includes(request.transfer_status)) {
    return "Completed";
  }
  if (request.transfer_status === "in_transit") return "Dispatched";
  if (request.agreement_status === "confirmed") return "Ready for Dispatch";
  if (request.status === "accepted") {
    const isSource = String(request.offering_store_id) === currentStoreId;
    if (request.source_confirmed && request.destination_confirmed) return "Ready for Dispatch";
    if (isSource && request.source_confirmed) return "Waiting for Other Store";
    if (!isSource && request.destination_confirmed) return "Waiting for Other Store";
    return "Waiting for Your Confirmation";
  }
  return "Pending";
}

function Progress({ request }) {
  const status = request.transfer_status;
  const complete = status === "completed" || status === "received";
  const dispatched = status === "in_transit" || complete;
  const agreed = request.agreement_status === "confirmed";
  const accepted = ["accepted", "completed"].includes(request.status) || Boolean(request.transfer_id);
  const steps = [
    ["Request Accepted", accepted],
    ["Terms Confirmed", agreed],
    ["Ready for Dispatch", agreed && Boolean(request.transfer_id)],
    ["Dispatched", dispatched],
  ];
  return <ol className="mm-transfer-steps" aria-label="Transfer progress">
    {steps.map(([label, isComplete]) => <li className={isComplete ? "complete" : ""} key={label}>{label}</li>)}
  </ol>;
}

export default function RedistributionManagement({ stores = [], requestId = "", onNavigate = () => {} }) {
  const currentStoreId = String(stores[0]?.store_id || "");
  const [requests, setRequests] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState("");
  const [notice, setNotice] = useState({ message: "", error: "" });
  const [activeTab, setActiveTab] = useState("overview");
  const [historySearch, setHistorySearch] = useState("");
  const [historyStatus, setHistoryStatus] = useState("all");
  const [selected, setSelected] = useState(null);
  const [agreement, setAgreement] = useState(null);
  const [agreementValues, setAgreementValues] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messageDraft, setMessageDraft] = useState("");
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [route, setRoute] = useState(null);
  const [routeError, setRouteError] = useState("");
  const [routeLoading, setRouteLoading] = useState(false);
  const routeController = useRef(null);

  async function load() {
    setLoading(true);
    setNotice({ message: "", error: "" });
    const results = await Promise.allSettled([
      getCommunityRequests(),
      getTransferRequests(),
      getCommunityNotifications(),
    ]);
    if (results[0].status === "fulfilled" && Array.isArray(results[0].value.data)) setRequests(results[0].value.data);
    else if (results[0].status === "rejected") setNotice({ message: "", error: errorText(results[0].reason) });
    if (results[1].status === "fulfilled" && Array.isArray(results[1].value.data)) setTransfers(results[1].value.data);
    else if (results[1].status === "rejected") setNotice({ message: "", error: errorText(results[1].reason) });
    if (results[2].status === "fulfilled" && Array.isArray(results[2].value.data)) setNotifications(results[2].value.data);
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  useEffect(() => {
    if (!requestId) return;
    getCommunityRequest(requestId)
      .then((response) => {
        setSelected(response.data);
        setActiveTab("requests");
      })
      .catch((error) => setNotice({ message: "", error: errorText(error) }));
  }, [requestId]);

  useEffect(() => {
    if (!selected?.request_id) {
      setMessages([]);
      return;
    }
    if (!["accepted", "completed"].includes(selected.status)) return;
    setMessagesLoading(true);
    getCommunityMessages(selected.request_id)
      .then((response) => setMessages(Array.isArray(response.data) ? response.data : []))
      .catch((error) => setNotice({ message: "", error: errorText(error) }))
      .finally(() => setMessagesLoading(false));
  }, [selected?.request_id, selected?.status]);

  useEffect(() => {
    routeController.current?.abort();
    if (!selected || selected.status !== "accepted" && selected.status !== "completed") {
      setRoute(null);
      setRouteError("");
      setRouteLoading(false);
      return undefined;
    }
    const source = {
      latitude: selected.offering_store_latitude ?? selected.from_store_latitude,
      longitude: selected.offering_store_longitude ?? selected.from_store_longitude,
    };
    const destination = {
      latitude: selected.requesting_store_latitude ?? selected.to_store_latitude,
      longitude: selected.requesting_store_longitude ?? selected.to_store_longitude,
    };
    if (source.latitude == null || source.longitude == null || destination.latitude == null || destination.longitude == null) {
      setRoute(null);
      setRouteError("Route unavailable: one or both stores have no saved coordinates.");
      return undefined;
    }
    const controller = new AbortController();
    routeController.current = controller;
    setRouteLoading(true);
    setRouteError("");
    getStoreRoute(source, destination, { signal: controller.signal })
      .then((response) => { if (!controller.signal.aborted) setRoute(response.data); })
      .catch((error) => { if (!controller.signal.aborted) setRouteError(error?.response?.data?.detail || "Road route is unavailable."); })
      .finally(() => { if (!controller.signal.aborted) setRouteLoading(false); });
    return () => controller.abort();
  }, [selected]);

  const incoming = useMemo(() => requests.filter((row) =>
    String(row.offering_store_id) === currentStoreId && ["pending", "accepted"].includes(row.status)
  ), [requests, currentStoreId]);
  const sent = useMemo(() => requests.filter((row) =>
    String(row.requesting_store_id) === currentStoreId
  ), [requests, currentStoreId]);
  const active = useMemo(() => requests.filter((row) =>
    row.transfer_id && ["accepted", "preparing", "in_transit"].includes(row.transfer_status)
  ), [requests]);
  const directActive = useMemo(() => transfers.filter((row) =>
    !row.request_id && ["accepted", "preparing", "in_transit"].includes(row.status)
  ), [transfers]);
  const history = useMemo(() => requests.filter((row) =>
    ["rejected", "cancelled", "completed"].includes(row.status)
    || ["rejected", "cancelled", "received", "completed"].includes(row.transfer_status)
  ), [requests]);
  const directHistory = useMemo(() => transfers.filter((row) =>
    !row.request_id && ["rejected", "cancelled", "received", "completed"].includes(row.status)
  ), [transfers]);
  const pendingActions = useMemo(() => {
    const actions = [];
    incoming.forEach((row) => {
      if (row.status === "pending") actions.push({ row, action: "Accept or Reject", label: "Review Request" });
      else if (row.agreement_status !== "confirmed") actions.push({ row, action: "Confirm Transfer Details", label: "Confirm Agreement" });
      else if (row.transfer_status === "accepted") actions.push({ row, action: "Mark as Dispatched", label: "Dispatch" });
    });
    sent.forEach((row) => {
      if (row.status === "accepted" && row.agreement_status !== "confirmed") {
        actions.push({ row, action: "Confirm Transfer Details", label: "Confirm Agreement" });
      }
      if (row.transfer_status === "in_transit") actions.push({ row, action: "Confirm Product Received", label: "Confirm Receipt" });
    });
    directActive.forEach((row) => {
      const source = String(row.from_store) === currentStoreId;
      actions.push({
        row,
        action: source ? (row.status === "preparing" ? "Mark as Dispatched" : "Prepare Transfer") : (row.status === "in_transit" ? "Confirm Product Received" : "Waiting for Source Store"),
        label: "View Details",
      });
    });
    return actions;
  }, [incoming, sent, active, directActive, currentStoreId]);

  function openRequest(row) {
    setSelected(row);
  }

  function openAgreement(row) {
    setAgreement(row);
    setAgreementValues({
      agreed_quantity: String(row.agreed_quantity || row.quantity_requested),
      agreed_unit_price: String(row.transfer_type === "free" ? 0 : row.agreed_unit_price ?? row.unit_price ?? 0),
      agreed_fulfillment: row.agreed_fulfillment || row.preferred_fulfillment
        || (row.fulfillment_option === "either" ? "pickup" : row.fulfillment_option || "pickup"),
      agreed_dispatch_date: row.agreed_dispatch_date || "",
      agreed_dispatch_time: String(row.agreed_dispatch_time || "").slice(0, 5),
      agreement_instructions: row.agreement_instructions || "",
    });
  }

  async function submitAgreement(event) {
    event.preventDefault();
    if (!agreement || !agreementValues) return;
    setSaving(`agreement-${agreement.request_id}`);
    try {
      await confirmCommunityAgreement(agreement.request_id, {
        agreed_quantity: Number(agreementValues.agreed_quantity),
        agreed_unit_price: Number(agreementValues.agreed_unit_price),
        agreed_fulfillment: agreementValues.agreed_fulfillment,
        agreed_dispatch_date: agreementValues.agreed_dispatch_date,
        agreed_dispatch_time: agreementValues.agreed_dispatch_time,
        agreement_instructions: agreementValues.agreement_instructions.trim() || null,
      });
      setAgreement(null);
      await load();
      setNotice({ message: "Transfer terms saved.", error: "" });
    } catch (error) {
      setNotice({ message: "", error: errorText(error) });
    } finally {
      setSaving("");
    }
  }

  async function decideRequest(row, status) {
    if (status === "rejected" && !window.confirm("Reject this redistribution request?")) return;
    setSaving(`request-${row.request_id}`);
    try {
      await decideCommunityRequest(row.request_id, status);
      await load();
      setNotice({ message: status === "accepted" ? "Request accepted. Confirm transfer details next." : "Request rejected.", error: "" });
      if (status === "accepted") openAgreement(row);
    } catch (error) {
      setNotice({ message: "", error: errorText(error) });
    } finally {
      setSaving("");
    }
  }

  async function updateTransfer(row, status) {
    const confirming = status === "in_transit" || status === "received";
    if (confirming && !window.confirm(status === "in_transit"
      ? "Mark this product as dispatched? Source inventory will be deducted once."
      : "Confirm receipt? Destination inventory will be increased once.")) return;
    setSaving(`transfer-${row.transfer_id}`);
    try {
      await updateTransferStatus(row.transfer_id, status);
      await load();
      setNotice({
        message: status === "in_transit" ? "Product marked as dispatched."
          : status === "received" ? "Product receipt confirmed."
            : "Transfer cancelled.",
        error: "",
      });
    } catch (error) {
      setNotice({ message: "", error: errorText(error) });
    } finally {
      setSaving("");
    }
  }

  async function sendMessage(event) {
    event.preventDefault();
    if (!selected?.request_id || !messageDraft.trim()) return;
    setSaving(`message-${selected.request_id}`);
    try {
      await sendCommunityMessage(selected.request_id, messageDraft.trim());
      setMessageDraft("");
      const response = await getCommunityMessages(selected.request_id);
      setMessages(Array.isArray(response.data) ? response.data : []);
    } catch (error) {
      setNotice({ message: "", error: errorText(error) });
    } finally {
      setSaving("");
    }
  }

  async function openNotification(notification) {
    if (!notification.interest_id) return;
    try {
      const response = await getCommunityRequest(notification.interest_id);
      if (!notification.is_read) await markCommunityNotificationRead(notification.notification_id);
      await load();
      setSelected(response.data);
      setActiveTab("requests");
    } catch (error) {
      setNotice({ message: "", error: errorText(error) });
    }
  }

  const visibleHistory = history.filter((row) => {
    const query = historySearch.trim().toLowerCase();
    const matchesSearch = !query || [row.product_name, row.offering_store_name, row.requesting_store_name, row.batch_code]
      .some((value) => String(value || "").toLowerCase().includes(query));
    const status = simpleStatus(row, currentStoreId).toLowerCase();
    return matchesSearch && (historyStatus === "all" || status === historyStatus);
  });

  return <div className="mm-page">
    <header className="mm-heading">
      <span className="mm-heading-icon"><ArrowLeftRight size={21} /></span>
      <div className="mm-heading-copy">
        <span className="mm-eyebrow">REDISTRIBUTION</span>
        <h2>Redistribution Centre</h2>
        <p>Follow one clear next action from request to completed transfer.</p>
      </div>
      <div className="mm-heading-actions">
        <button type="button" className="mm-button light" onClick={load} disabled={loading}><RefreshCw size={15} /> Refresh</button>
      </div>
    </header>

    {notice.message && <div className="mm-notice is-success" role="status"><span>{notice.message}</span><button type="button" onClick={() => setNotice({ message: "", error: "" })}>×</button></div>}
    {notice.error && <div className="mm-notice is-error" role="alert"><span>{notice.error}</span><button type="button" onClick={() => setNotice({ message: "", error: "" })}>×</button></div>}

    <section className="mm-stat-grid">
      <article className="mm-stat-card"><span className="mm-stat-icon"><Bell size={18} /></span><div><small>Incoming Requests</small><strong>{loading ? "—" : number(incoming.length)}</strong><span>Requests waiting for review</span></div></article>
      <article className="mm-stat-card"><span className="mm-stat-icon orange"><Package size={18} /></span><div><small>Awaiting My Action</small><strong>{loading ? "—" : number(pendingActions.length)}</strong><span>Your next required action</span></div></article>
      <article className="mm-stat-card"><span className="mm-stat-icon blue"><ArrowLeftRight size={18} /></span><div><small>Active Transfers</small><strong>{loading ? "—" : number(active.length + directActive.length)}</strong><span>Transfers not yet received</span></div></article>
      <article className="mm-stat-card"><span className="mm-stat-icon"><Store size={18} /></span><div><small>Completed Transfers</small><strong>{loading ? "—" : number(history.filter((row) => row.status === "completed" || ["received", "completed"].includes(row.transfer_status)).length + directHistory.filter((row) => ["received", "completed"].includes(row.status)).length)}</strong><span>Successfully received</span></div></article>
    </section>

    <nav className="mm-community-tabs" aria-label="Redistribution sections">
      {[["overview", "Overview"], ["requests", "Requests"], ["active", "Active Transfers"], ["history", "History"]].map(([id, label]) =>
        <button type="button" key={id} className={activeTab === id ? "active" : ""} onClick={() => setActiveTab(id)}>{label}</button>
      )}
    </nav>

    {activeTab === "overview" && <section className="mm-panel">
      <div className="mm-panel-heading"><div><h3>My Pending Actions</h3><p>Only requests or transfers that need your store’s action.</p></div></div>
      {loading ? <div className="mm-loading"><span className="mm-spinner" /> Loading actions…</div>
        : pendingActions.length ? <div className="mm-request-list">{pendingActions.map(({ row, action, label }) => {
          const other = String(row.offering_store_id) === currentStoreId ? row.requesting_store_name : row.offering_store_name;
          return <article className="mm-request-card" key={row.request_id || row.transfer_id}>
            <div className="mm-request-card-heading"><div><strong>{row.product_name || "Product"}</strong><span>{other || "Other store"}</span></div><StatusBadge tone="waiting-for-confirmation">{simpleStatus(row, currentStoreId)}</StatusBadge></div>
            <p>{number(row.transfer_quantity || row.agreed_quantity || row.quantity_requested)} units · Required action: {action}</p>
            <div className="mm-row-actions"><button type="button" className="mm-button small light" onClick={() => openRequest(row)}>{label}</button></div>
          </article>;
        })}</div> : <div className="mm-empty"><strong>No pending actions</strong><span>Your store is up to date.</span></div>}
    </section>}

    {activeTab === "requests" && <section className="mm-panel">
      <div className="mm-request-list">
        <div className="mm-panel-subsection"><div><h4>Incoming Requests</h4><p>Requests received from other stores.</p></div></div>
        {incoming.length ? incoming.map((row) => <article className="mm-request-card" key={row.request_id}>
          <div className="mm-request-card-heading"><div><strong>{row.product_name}</strong><span>{row.requesting_store_name} · {row.requesting_store_city || "Location unavailable"}</span></div><StatusBadge>{simpleStatus(row, currentStoreId)}</StatusBadge></div>
          <p>{number(row.quantity_requested)} units requested · {number(row.quantity_available)} available · {row.batch_code || "Batch unavailable"} · Expires {dateLabel(row.expiry_date)} · Requested {dateTimeLabel(row.created_at)}</p>
          <div className="mm-row-actions">
            <button type="button" className="mm-button small light" onClick={() => openRequest(row)}>View Details</button>
            {row.status === "pending" && <>
              <button type="button" className="mm-button small primary" disabled={Boolean(saving)} onClick={() => decideRequest(row, "accepted")}>Accept Request</button>
              <button type="button" className="mm-button small danger" disabled={Boolean(saving)} onClick={() => decideRequest(row, "rejected")}>Reject</button>
            </>}
            {row.status === "accepted" && row.agreement_status !== "confirmed" && <button type="button" className="mm-button small primary" onClick={() => openAgreement(row)}>Agree on Transfer Details</button>}
          </div>
        </article>) : <div className="mm-empty"><strong>No incoming requests</strong></div>}
        <div className="mm-panel-subsection"><div><h4>Sent Requests</h4><p>Requests submitted to other stores.</p></div></div>
        {sent.length ? sent.map((row) => <article className="mm-request-card" key={row.request_id}>
          <div className="mm-request-card-heading"><div><strong>{row.product_name}</strong><span>{row.offering_store_name}</span></div><StatusBadge>{simpleStatus(row, currentStoreId)}</StatusBadge></div>
          <p>{number(row.quantity_requested)} units · Requested {dateTimeLabel(row.created_at)}</p>
          <div className="mm-row-actions">
            <button type="button" className="mm-button small light" onClick={() => openRequest(row)}>View Details</button>
            {row.status === "accepted" && row.agreement_status !== "confirmed" && <button type="button" className="mm-button small primary" onClick={() => openAgreement(row)}>Agree on Transfer Details</button>}
          </div>
        </article>) : <div className="mm-empty"><strong>No sent requests</strong></div>}
      </div>
    </section>}

    {activeTab === "active" && <section className="mm-panel">
      {active.length || directActive.length ? <div className="mm-request-list">
        {active.map((row) => {
          const source = String(row.offering_store_id) === currentStoreId;
          return <article className="mm-request-card" key={row.transfer_id}>
            <div className="mm-request-card-heading"><div><strong>{row.product_name}</strong><span>{row.offering_store_name} → {row.requesting_store_name}</span></div><StatusBadge>{simpleStatus(row, currentStoreId)}</StatusBadge></div>
            <p>{number(row.transfer_quantity || row.agreed_quantity)} units · Batch {row.batch_code || "Unavailable"}</p>
            <Progress request={row} />
            <div className="mm-row-actions">
              <button type="button" className="mm-button small light" onClick={() => openRequest(row)}>View Details</button>
              {source && row.transfer_status === "accepted" && <button type="button" className="mm-button small primary" disabled={Boolean(saving)} onClick={() => updateTransfer(row, "in_transit")}>Mark as Dispatched</button>}
              {!source && row.transfer_status === "in_transit" && <button type="button" className="mm-button small primary" disabled={Boolean(saving)} onClick={() => updateTransfer(row, "received")}>Confirm Received</button>}
            </div>
          </article>;
        })}
        {directActive.map((row) => {
          const source = String(row.from_store) === currentStoreId;
          return <article className="mm-request-card" key={row.transfer_id}>
            <div className="mm-request-card-heading"><div><strong>{row.product_name}</strong><span>{row.from_store_name} → {row.to_store_name}</span></div><StatusBadge>{row.status}</StatusBadge></div>
            <p>{number(row.transfer_quantity)} units</p>
            <div className="mm-row-actions">
              {source && row.status === "preparing" && <button type="button" className="mm-button small primary" onClick={() => updateTransfer(row, "in_transit")}>Mark as Dispatched</button>}
              {!source && row.status === "in_transit" && <button type="button" className="mm-button small primary" onClick={() => updateTransfer(row, "received")}>Confirm Received</button>}
              {!source && row.status === "accepted" && <span className="mm-muted">Waiting for source store to prepare dispatch</span>}
            </div>
          </article>;
        })}
      </div> : <div className="mm-empty"><strong>No active transfers</strong><span>Accepted transfers appear here.</span></div>}
    </section>}

    {activeTab === "history" && <section className="mm-panel">
      <div className="mm-panel-heading">
        <div><h3>Transfer History</h3><p>Completed, rejected and cancelled requests.</p></div>
        <div className="mm-panel-tools">
          <label className="mm-search"><Search size={16} /><input value={historySearch} onChange={(event) => setHistorySearch(event.target.value)} placeholder="Search product or store" /></label>
          <label className="mm-select-field mm-compact-select">Status
            <select value={historyStatus} onChange={(event) => setHistoryStatus(event.target.value)}>
              <option value="all">All</option><option value="completed">Completed</option><option value="rejected">Rejected</option><option value="cancelled">Cancelled</option>
            </select>
          </label>
        </div>
      </div>
      {visibleHistory.length ? <div className="mm-request-list">{visibleHistory.map((row) => <article className="mm-request-card" key={row.request_id}>
        <div className="mm-request-card-heading"><div><strong>{row.product_name}</strong><span>{row.offering_store_name} → {row.requesting_store_name}</span></div><StatusBadge tone={["rejected", "cancelled"].includes(row.status) ? "cancelled" : "completed"}>{simpleStatus(row, currentStoreId)}</StatusBadge></div>
        <p>{number(row.transfer_quantity || row.agreed_quantity || row.quantity_requested)} units · {dateTimeLabel(row.created_at)}</p>
        <button type="button" className="mm-button small light" onClick={() => openRequest(row)}>View Details</button>
      </article>)}</div> : <div className="mm-empty"><strong>No matching history</strong></div>}
    </section>}

    {selected && <section className="mm-panel mm-selected-community-request">
      <div className="mm-panel-heading">
        <div><h3>{selected.status === "completed" ? "Redistribution Completed" : simpleStatus(selected, currentStoreId)}</h3><p>Request #{selected.request_id || "Direct"} · {selected.product_name}</p></div>
        <button type="button" className="mm-close" aria-label="Close details" onClick={() => setSelected(null)}>×</button>
      </div>
      <div className="mm-selected-request-layout">
        <div className="mm-selected-request-details">
          <div className="mm-agreement-summary">
            <div><span>Product</span><strong>{selected.product_name || "Product"}</strong></div>
            <div><span>Batch</span><strong>{selected.batch_code || "Unavailable"}</strong></div>
            <div><span>Quantity</span><strong>{number(selected.transfer_quantity || selected.agreed_quantity || selected.quantity_requested)} units</strong></div>
            <div><span>Source store</span><strong>{selected.offering_store_name || selected.from_store_name}</strong></div>
            <div><span>Receiving store</span><strong>{selected.requesting_store_name || selected.to_store_name}</strong></div>
            <div><span>Unit price</span><strong>{currency(selected.transfer_agreed_unit_price ?? selected.agreed_unit_price ?? selected.unit_price)}</strong></div>
            <div><span>Total product cost</span><strong>{currency(Number(selected.transfer_quantity || selected.agreed_quantity || selected.quantity_requested) * Number(selected.transfer_agreed_unit_price ?? selected.agreed_unit_price ?? selected.unit_price ?? 0))}</strong></div>
            <div><span>Dispatch</span><strong>{dateTimeLabel(selected.dispatched_at)}</strong></div>
            <div><span>Receipt</span><strong>{dateTimeLabel(selected.received_at)}</strong></div>
          </div>
          <Progress request={selected} />
        </div>
        {selected.status === "accepted" || selected.status === "completed" ? <div className="mm-selected-request-map">
          <div className="mm-panel-subsection"><div><h4>Store route</h4><p>Source to receiving store</p></div></div>
          {routeLoading ? <p className="mm-route-fallback">Loading route…</p>
            : selected.offering_store_latitude != null && selected.requesting_store_latitude != null ? <>
              <StoreMap
                source={{ store_id: selected.offering_store_id, store_name: selected.offering_store_name, address: selected.offering_store_address, latitude: selected.offering_store_latitude, longitude: selected.offering_store_longitude }}
                stores={[{ store_id: selected.requesting_store_id, store_name: selected.requesting_store_name, address: selected.requesting_store_address, latitude: selected.requesting_store_latitude, longitude: selected.requesting_store_longitude }]}
                routeGeometry={route?.geometry}
                height={360}
              />
              {route && <p className="mm-selected-route-summary">Distance: <strong>{route.distance_km} km</strong> · Estimated time: <strong>{number(route.duration_minutes)} min</strong></p>}
              {routeError && <p className="mm-route-fallback">{routeError}</p>}
            </> : <p className="mm-route-fallback">{routeError || "Route unavailable: one or both stores have no saved coordinates."}</p>}
        </div> : null}
      </div>
      {selected.request_id && ["accepted", "completed"].includes(selected.status) && <div className="mm-private-chat">
        <h4>Private messages</h4>
        <div className="mm-chat-log">
          {messagesLoading ? <span>Loading messages…</span> : messages.length ? messages.map((message) => <article className={String(message.sender_store_id) === currentStoreId ? "own" : ""} key={message.message_id}>
            <strong>{String(message.sender_store_id) === currentStoreId ? "Your store" : "Other store"}</strong><p>{message.message_text}</p><small>{dateTimeLabel(message.created_at)}</small>
          </article>) : <span>No messages yet.</span>}
        </div>
        {selected.status === "accepted" && <form className="mm-chat-compose" onSubmit={sendMessage}>
          <textarea rows="2" maxLength="2000" value={messageDraft} onChange={(event) => setMessageDraft(event.target.value)} placeholder="Write a message to the other store" />
          <button type="submit" className="mm-button primary" disabled={!messageDraft.trim() || Boolean(saving)}>Send</button>
        </form>}
      </div>}
    </section>}

    {agreement && agreementValues && <div className="mm-sharing-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setAgreement(null)}>
      <section className="mm-sharing-dialog" role="dialog" aria-modal="true" aria-labelledby="redistribution-agreement-title">
        <div className="mm-panel-heading"><div><h3 id="redistribution-agreement-title">Agree on Transfer Details</h3><p>Both stores must confirm the same terms.</p></div><button type="button" className="mm-close" aria-label="Close" onClick={() => setAgreement(null)}>×</button></div>
        <div className="mm-agreement-summary">
          <div><span>Product</span><strong>{agreement.product_name}</strong></div>
          <div><span>Source store</span><strong>{agreement.offering_store_name}</strong></div>
          <div><span>Receiving store</span><strong>{agreement.requesting_store_name}</strong></div>
        </div>
        <form className="mm-form-grid" onSubmit={submitAgreement}>
          <label>Quantity<input type="number" required min="1" max={agreement.quantity_requested} value={agreementValues.agreed_quantity} onChange={(event) => setAgreementValues((value) => ({ ...value, agreed_quantity: event.target.value }))} /></label>
          <label>Unit price (₹)<input type="number" required min="0" step="0.01" value={agreementValues.agreed_unit_price} onChange={(event) => setAgreementValues((value) => ({ ...value, agreed_unit_price: event.target.value }))} /></label>
          <label>Pickup or delivery<select value={agreementValues.agreed_fulfillment} onChange={(event) => setAgreementValues((value) => ({ ...value, agreed_fulfillment: event.target.value }))}><option value="pickup">Pickup</option><option value="delivery">Delivery</option><option value="either">Either</option></select></label>
          <label>Transfer date<input type="date" required value={agreementValues.agreed_dispatch_date} onChange={(event) => setAgreementValues((value) => ({ ...value, agreed_dispatch_date: event.target.value }))} /></label>
          <label>Transfer time<input type="time" required value={agreementValues.agreed_dispatch_time} onChange={(event) => setAgreementValues((value) => ({ ...value, agreed_dispatch_time: event.target.value }))} /></label>
          <label className="wide">Instructions<textarea rows="2" maxLength="1000" value={agreementValues.agreement_instructions} onChange={(event) => setAgreementValues((value) => ({ ...value, agreement_instructions: event.target.value }))} /></label>
          <div className="mm-form-actions"><button type="button" className="mm-button light" onClick={() => setAgreement(null)}>Cancel</button><button type="submit" className="mm-button primary" disabled={Boolean(saving)}>Confirm These Terms</button></div>
        </form>
      </section>
    </div>}
  </div>;
}
