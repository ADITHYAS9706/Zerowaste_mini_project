import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight, Bell, CheckCircle2, Clock3, MapPin, MessageSquare,
  Package, Phone, RefreshCw, ScanLine, Store, Truck, X,
} from "lucide-react";
import {
  getCommunityMessages, getCommunityNotifications, getCommunityRequest,
  getCommunityRequests, getStoreRoute, markCommunityNotificationRead,
  respondToCommunitySelection, sendCommunityMessage, updateTransferStatus,
} from "../../services/api";
import BarcodeScanner from "../../components/BarcodeScanner";
import StoreMap from "../../components/StoreMap";
import "./ManagerModules.css";
import "./RedistributionManagement.css";

const fmtNumber = (value) => (Number(value) || 0).toLocaleString("en-IN");
const currency = (value) => `₹${(Number(value) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const dateTime = (value) => value ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—";
const dateOnly = (value) => value ? new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
const errorText = (error) => error?.response?.data?.detail || error?.message || "The action could not be completed.";

function stateOf(row) {
  if (row.status === "completed" || ["received", "completed"].includes(row.transfer_status)) return "Completed";
  if (row.status === "rejected") return "Declined";
  if (row.status === "cancelled" || row.transfer_status === "cancelled") return "Cancelled";
  if (row.status === "under_review") return "Waiting for your confirmation";
  if (row.transfer_status === "in_transit") return "Collected by receiving store";
  if (row.status === "accepted") return "Ready for pickup";
  return "Request received";
}

function Badge({ children, tone = "neutral" }) {
  return <span className={`zw-redis-badge ${tone}`}>{children}</span>;
}

function SummaryCard({ label, value, detail, icon: Icon, tone = "green" }) {
  return <article className="zw-redis-summary-card">
    <span className={`zw-redis-summary-icon ${tone}`}><Icon size={19} /></span>
    <div><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>
  </article>;
}

function StoreContact({ title, name, address, phone }) {
  return <section className="zw-redis-contact">
    <h4>{title}</h4>
    <strong>{name || "Registered store"}</strong>
    <p><MapPin size={14} />{address || "Address not available"}</p>
    <p><Phone size={14} />{phone || "Phone number not available"}</p>
  </section>;
}

export default function RedistributionManagement({ stores = [], requestId = "", onNavigate = () => {} }) {
  const currentStoreId = String(stores[0]?.store_id || "");
  const [requests, setRequests] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState("");
  const [notice, setNotice] = useState({ message: "", error: "" });
  const [tab, setTab] = useState("overview");
  const [selected, setSelected] = useState(null);
  const [scannerRequest, setScannerRequest] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messageDraft, setMessageDraft] = useState("");
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [route, setRoute] = useState(null);
  const [routeError, setRouteError] = useState("");
  const [routeLoading, setRouteLoading] = useState(false);
  const [historySearch, setHistorySearch] = useState("");
  const [historyFilter, setHistoryFilter] = useState("all");
  const routeAbort = useRef(null);

  const load = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true); else setLoading(true);
    setNotice({ message: "", error: "" });
    try {
      const [requestResponse, notificationResponse] = await Promise.all([
        getCommunityRequests(), getCommunityNotifications(),
      ]);
      setRequests(Array.isArray(requestResponse.data) ? requestResponse.data : []);
      setNotifications(Array.isArray(notificationResponse.data) ? notificationResponse.data : []);
    } catch (error) {
      setNotice({ message: "", error: errorText(error) });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const incoming = useMemo(() => requests.filter((row) => String(row.offering_store_id) === currentStoreId), [requests, currentStoreId]);
  const sent = useMemo(() => requests.filter((row) => String(row.requesting_store_id) === currentStoreId), [requests, currentStoreId]);
  const sentInvitations = sent.filter((row) => row.status === "under_review");
  const active = requests.filter((row) => row.transfer_id && ["accepted", "preparing", "in_transit"].includes(row.transfer_status));
  const senderHandover = active.filter((row) => String(row.offering_store_id) === currentStoreId && ["accepted", "preparing"].includes(row.transfer_status));
  const receiverPickup = active.filter((row) => String(row.requesting_store_id) === currentStoreId && row.transfer_status === "in_transit");
  const history = requests.filter((row) => ["rejected", "cancelled", "completed"].includes(row.status) || ["cancelled", "received", "completed"].includes(row.transfer_status));
  const pendingActions = [
    ...incoming.filter((row) => row.status === "pending").map((row) => ({ row, type: "review" })),
    ...sentInvitations.map((row) => ({ row, type: "invitation" })),
    ...senderHandover.map((row) => ({ row, type: "handover" })),
    ...receiverPickup.map((row) => ({ row, type: "receipt" })),
  ];
  const unread = notifications.filter((item) => !item.is_read).length;

  async function refreshSelected(request) {
    if (!request?.request_id) return request;
    const response = await getCommunityRequest(request.request_id);
    setSelected(response.data);
    return response.data;
  }

  async function openDetails(row) {
    try {
      const response = await getCommunityRequest(row.request_id);
      setSelected(response.data);
      setMessageDraft("");
      setMessages([]);
      setTab("requests");
    } catch (error) {
      setNotice({ message: "", error: errorText(error) });
    }
  }

  useEffect(() => {
    if (!selected?.request_id || !["accepted", "completed"].includes(selected.status)) {
      setMessages([]);
      return;
    }
    setMessagesLoading(true);
    getCommunityMessages(selected.request_id)
      .then((response) => setMessages(Array.isArray(response.data) ? response.data : []))
      .catch((error) => setNotice({ message: "", error: errorText(error) }))
      .finally(() => setMessagesLoading(false));
  }, [selected?.request_id, selected?.status]);

  useEffect(() => {
    routeAbort.current?.abort();
    setRoute(null);
    setRouteError("");
    if (!selected || !["accepted", "completed"].includes(selected.status)) return undefined;
    const from = { latitude: selected.offering_store_latitude, longitude: selected.offering_store_longitude };
    const to = { latitude: selected.requesting_store_latitude, longitude: selected.requesting_store_longitude };
    if (from.latitude == null || from.longitude == null || to.latitude == null || to.longitude == null) {
      setRouteError("Road route is unavailable because one or both stores have no saved coordinates.");
      return undefined;
    }
    const controller = new AbortController();
    routeAbort.current = controller;
    setRouteLoading(true);
    getStoreRoute(from, to, { signal: controller.signal })
      .then((response) => { if (!controller.signal.aborted) setRoute(response.data); })
      .catch((error) => { if (!controller.signal.aborted) setRouteError(errorText(error)); })
      .finally(() => { if (!controller.signal.aborted) setRouteLoading(false); });
    return () => controller.abort();
  }, [selected]);

  useEffect(() => {
    if (!requestId) return;
    getCommunityRequest(requestId)
      .then((response) => { setSelected(response.data); setTab("requests"); })
      .catch((error) => setNotice({ message: "", error: errorText(error) }));
  }, [requestId]);

  async function respondToInvitation(row, accepted) {
    setSaving(`invite-${row.request_id}`);
    setNotice({ message: "", error: "" });
    try {
      await respondToCommunitySelection(row.request_id, accepted);
      await load(true);
      if (accepted) {
        await openDetails({ request_id: row.request_id });
        setNotice({ message: "Pickup confirmed. Both stores can now view each other's contact details.", error: "" });
      } else {
        setNotice({ message: "Pickup invitation declined. The offering store can select another interested store.", error: "" });
      }
    } catch (error) {
      setNotice({ message: "", error: errorText(error) });
    } finally {
      setSaving("");
    }
  }

  async function confirmHandover(row) {
    if (!window.confirm("Confirm that the receiving store has physically collected this stock? The source batch quantity will be deducted once.")) return;
    setSaving(`handover-${row.transfer_id}`);
    setNotice({ message: "", error: "" });
    try {
      await updateTransferStatus(row.transfer_id, "in_transit");
      await load(true);
      if (selected?.request_id === row.request_id) await refreshSelected(row);
      setNotice({ message: "Handover recorded. Source inventory was updated by the backend.", error: "" });
    } catch (error) {
      setNotice({ message: "", error: errorText(error) });
    } finally {
      setSaving("");
    }
  }

  async function confirmReceipt(row, rawCode) {
    const code = String(rawCode || "").trim();
    if (!code) throw new Error("Scan the product or batch barcode/QR code to confirm receipt.");
    setSaving(`receipt-${row.transfer_id}`);
    try {
      await updateTransferStatus(row.transfer_id, "received", { scan_code: code });
      await load(true);
      setScannerRequest(null);
      if (selected?.request_id === row.request_id) await refreshSelected(row);
      setNotice({ message: "Receipt verified. The scanned batch has been added to your store inventory.", error: "" });
      return { populatedFields: ["transfer", "product", "batch", "received quantity"] };
    } catch (error) {
      const message = errorText(error);
      setNotice({ message: "", error: message });
      throw new Error(message);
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
      const response = await getCommunityMessages(selected.request_id);
      setMessages(Array.isArray(response.data) ? response.data : []);
      setMessageDraft("");
    } catch (error) {
      setNotice({ message: "", error: errorText(error) });
    } finally {
      setSaving("");
    }
  }

  async function openNotification(item) {
    try {
      if (item.interest_id) {
        const response = await getCommunityRequest(item.interest_id);
        setSelected(response.data);
        setTab("requests");
      }
      if (!item.is_read) await markCommunityNotificationRead(item.notification_id);
      await load(true);
    } catch (error) {
      setNotice({ message: "", error: errorText(error) });
    }
  }

  const filteredHistory = history.filter((row) => {
    const q = historySearch.trim().toLowerCase();
    const matches = !q || [row.product_name, row.offering_store_name, row.requesting_store_name, row.batch_code]
      .some((value) => String(value || "").toLowerCase().includes(q));
    const status = row.status === "completed" || row.transfer_status === "received" ? "completed"
      : row.status === "rejected" ? "rejected" : "cancelled";
    return matches && (historyFilter === "all" || status === historyFilter);
  });

  const RequestRow = ({ row, role }) => <article className="zw-redis-row">
    <div className="zw-redis-row-main">
      <div className="zw-redis-product-icon"><Package size={19} /></div>
      <div className="zw-redis-row-copy">
        <div className="zw-redis-row-title"><strong>{row.product_name || "Product"}</strong><Badge tone={row.status === "under_review" ? "amber" : row.status === "accepted" ? "green" : "neutral"}>{stateOf(row)}</Badge></div>
        <p>{role === "incoming" ? `Requested by ${row.requesting_store_name || "Another store"}` : `Offered by ${row.offering_store_name || "Another store"}`}</p>
        <small>{fmtNumber(row.quantity_requested)} {row.unit || "units"} · Batch {row.batch_code || row.batch_id || "—"} · Expires {dateOnly(row.expiry_date)}</small>
        {row.message && <small className="zw-redis-message">“{row.message}”</small>}
      </div>
    </div>
    <div className="zw-redis-row-actions">
      {role === "incoming" && row.status === "pending" && <button type="button" className="mm-button light small" onClick={() => onNavigate("community")}>Review in Store Community</button>}
      {role === "sent" && row.status === "under_review" && <>
        <button type="button" className="mm-button primary small" disabled={Boolean(saving)} onClick={() => respondToInvitation(row, true)}>{saving === `invite-${row.request_id}` ? "Confirming…" : "Confirm pickup"}</button>
        <button type="button" className="mm-button danger small" disabled={Boolean(saving)} onClick={() => respondToInvitation(row, false)}>Decline</button>
      </>}
      <button type="button" className="mm-button light small" onClick={() => openDetails(row)}>Details</button>
    </div>
  </article>;

  return <div className="mm-page zw-redis-page">
    <header className="mm-heading">
      <span className="mm-heading-icon"><ArrowLeftRight size={21} /></span>
      <div className="mm-heading-copy"><span className="mm-eyebrow">STORE-TO-STORE PICKUP</span><h2>Redistribution</h2><p>Choose a recipient, confirm pickup and update stock with a verified handover.</p></div>
      <div className="mm-heading-actions">
        <div className="zw-redis-notifications">
          <button type="button" className="mm-button light" title="Notifications" onClick={() => setTab("requests")}><Bell size={16} />{unread > 0 && <span>{unread}</span>}</button>
          <button type="button" className="mm-button light" disabled={loading || refreshing} onClick={() => load(true)}><RefreshCw size={15} />{refreshing ? "Refreshing…" : "Refresh"}</button>
        </div>
      </div>
    </header>

    {notice.message && <div className="mm-notice is-success" role="status"><span>{notice.message}</span><button type="button" onClick={() => setNotice({ message: "", error: "" })}>×</button></div>}
    {notice.error && <div className="mm-notice is-error" role="alert"><span>{notice.error}</span><button type="button" onClick={() => setNotice({ message: "", error: "" })}>×</button></div>}

    <section className="zw-redis-stats">
      <SummaryCard label="Requests received" value={loading ? "—" : fmtNumber(incoming.filter((row) => row.status === "pending").length)} detail="Stores interested in your stock" icon={Store} tone="blue" />
      <SummaryCard label="Invitations to confirm" value={loading ? "—" : fmtNumber(sentInvitations.length)} detail="Your store was selected" icon={Bell} tone="amber" />
      <SummaryCard label="Handover to confirm" value={loading ? "—" : fmtNumber(senderHandover.length)} detail="You must confirm collection" icon={Truck} tone="green" />
      <SummaryCard label="Receipt to scan" value={loading ? "—" : fmtNumber(receiverPickup.length)} detail="Scan stock received by your store" icon={ScanLine} tone="purple" />
    </section>

    <nav className="zw-redis-tabs" aria-label="Redistribution sections">
      {["overview", "requests", "pickup", "history"].map((key) => <button key={key} type="button" className={tab === key ? "active" : ""} onClick={() => setTab(key)}>{({ overview: "Overview", requests: "Requests", pickup: "Active Pickups", history: "History" })[key]}</button>)}
    </nav>

    {tab === "overview" && <>
      <section className="mm-panel zw-redis-pending">
        <div className="mm-panel-heading"><div><span className="mm-eyebrow">YOUR STORE WORKFLOW</span><h3>My Pending Actions</h3><p>Only actions your signed-in store can perform are shown here.</p></div><Badge tone="amber">{pendingActions.length} pending</Badge></div>
        {loading ? <div className="mm-loading">Loading your actions…</div> : pendingActions.length ? <div className="zw-redis-action-list">
          {pendingActions.map(({ row, type }) => <article className="zw-redis-action" key={`${type}-${row.request_id}`}>
            <div><strong>{row.product_name || "Product"}</strong><p>{type === "review" ? `${row.requesting_store_name} requested ${row.quantity_requested} ${row.unit || "units"}` : type === "invitation" ? `Your store was selected by ${row.offering_store_name}.` : type === "handover" ? `${row.requesting_store_name} is ready to collect the stock.` : `${row.offering_store_name} has marked the stock as handed over.`}</p>
              <small>{type === "review" ? "Next: compare the interested stores and select one in Store Community." : type === "invitation" ? "Next: confirm or decline the pickup invitation." : type === "handover" ? "Next: manually confirm the physical handover." : "Next: scan the received product or batch barcode/QR."}</small></div>
            <div className="zw-redis-action-buttons">
              {type === "review" && <button type="button" className="mm-button light small" onClick={() => onNavigate("community")}>Open Community</button>}
              {type === "invitation" && <><button type="button" className="mm-button primary small" disabled={Boolean(saving)} onClick={() => respondToInvitation(row, true)}>Confirm pickup</button><button type="button" className="mm-button danger small" disabled={Boolean(saving)} onClick={() => respondToInvitation(row, false)}>Decline</button></>}
              {type === "handover" && <button type="button" className="mm-button primary small" disabled={Boolean(saving)} onClick={() => confirmHandover(row)}>Confirm handover</button>}
              {type === "receipt" && <button type="button" className="mm-button primary small" disabled={Boolean(saving)} onClick={() => setScannerRequest(row)}><ScanLine size={14} /> Scan receipt</button>}
              <button type="button" className="mm-button light small" onClick={() => openDetails(row)}>Details</button>
            </div>
          </article>)}
        </div> : <div className="zw-redis-empty"><CheckCircle2 size={22} /><strong>No pending actions</strong><span>There is nothing your store needs to do right now.</span></div>}
      </section>
      <section className="mm-panel zw-redis-how"><h3>How stock pickup works</h3><div className="zw-redis-how-grid"><span>1. Request received</span><span>2. Store selected</span><span>3. Recipient confirms</span><span>4. Owner confirms handover</span><span>5. Receiver scans batch</span><span>6. Both inventories updated</span></div><p>Stock is not changed when an offer is published or a request is sent. Inventory changes only after sender handover and receiver scan.</p></section>
    </>}

    {tab === "requests" && <div className="zw-redis-two-col">
      <section className="mm-panel"><div className="mm-panel-heading"><div><h3>Requests for your stock</h3><p>Compare requests and choose the recipient in Store Community.</p></div><Badge>{incoming.filter((row) => row.status === "pending").length} new</Badge></div>
        {loading ? <div className="mm-loading">Loading requests…</div> : incoming.filter((row) => ["pending", "under_review", "accepted"].includes(row.status)).length ? <div className="zw-redis-list">{incoming.filter((row) => ["pending", "under_review", "accepted"].includes(row.status)).map((row) => <RequestRow key={row.request_id} row={row} role="incoming" />)}</div> : <div className="zw-redis-empty"><strong>No incoming requests</strong><span>Requests from other stores appear here.</span></div>}
      </section>
      <section className="mm-panel"><div className="mm-panel-heading"><div><h3>Requests from your store</h3><p>Track your submitted requests and confirm a pickup invitation when selected.</p></div><Badge tone="amber">{sent.filter((row) => ["pending", "under_review"].includes(row.status)).length} open</Badge></div>
        {loading ? <div className="mm-loading">Loading your requests…</div> : sent.filter((row) => ["pending", "under_review"].includes(row.status)).length ? <div className="zw-redis-list">{sent.filter((row) => ["pending", "under_review"].includes(row.status)).map((row) => <RequestRow key={row.request_id} row={row} role="sent" />)}</div> : <div className="zw-redis-empty"><strong>No open requests</strong><span>Your submitted requests will appear here. New offers are available in Store Community.</span></div>}
      </section>
    </div>}

    {tab === "pickup" && <section className="mm-panel"><div className="mm-panel-heading"><div><h3>Active Pickups</h3><p>Accepted pickups that still need a handover or receipt scan.</p></div><Badge>{active.length} active</Badge></div>
      {active.length ? <div className="zw-redis-list">{active.map((row) => {
        const source = String(row.offering_store_id) === currentStoreId;
        const needsHandover = source && ["accepted", "preparing"].includes(row.transfer_status);
        const needsReceipt = !source && row.transfer_status === "in_transit";
        return <article className="zw-redis-row" key={row.request_id}><div className="zw-redis-row-main"><div className="zw-redis-product-icon"><Truck size={19} /></div><div className="zw-redis-row-copy"><div className="zw-redis-row-title"><strong>{row.product_name}</strong><Badge tone={needsHandover || needsReceipt ? "amber" : "green"}>{stateOf(row)}</Badge></div><p>{row.offering_store_name} → {row.requesting_store_name}</p><small>{fmtNumber(row.agreed_quantity || row.quantity_requested)} {row.unit || "units"} · {row.batch_code || row.batch_id || "Batch"}</small></div></div><div className="zw-redis-row-actions">{needsHandover && <button type="button" className="mm-button primary small" disabled={Boolean(saving)} onClick={() => confirmHandover(row)}>Confirm handover</button>}{needsReceipt && <button type="button" className="mm-button primary small" disabled={Boolean(saving)} onClick={() => setScannerRequest(row)}><ScanLine size={14} /> Scan received batch</button>}<button type="button" className="mm-button light small" onClick={() => openDetails(row)}>Details</button></div></article>;
      })}</div> : <div className="zw-redis-empty"><strong>No active pickups</strong><span>Accepted pickups will appear here.</span></div>}
    </section>}

    {tab === "history" && <section className="mm-panel"><div className="mm-panel-heading"><div><h3>Pickup history</h3><p>Completed, declined and cancelled requests.</p></div><div className="zw-redis-history-tools"><input value={historySearch} onChange={(event) => setHistorySearch(event.target.value)} placeholder="Search product or store" /><select value={historyFilter} onChange={(event) => setHistoryFilter(event.target.value)}><option value="all">All statuses</option><option value="completed">Completed</option><option value="rejected">Declined</option><option value="cancelled">Cancelled</option></select></div></div>
      {filteredHistory.length ? <div className="zw-redis-list">{filteredHistory.map((row) => <RequestRow key={row.request_id} row={row} role={String(row.offering_store_id) === currentStoreId ? "incoming" : "sent"} />)}</div> : <div className="zw-redis-empty"><strong>No pickup history found</strong><span>Completed and closed requests will be retained here.</span></div>}
    </section>}

    {notifications.length > 0 && <section className="zw-redis-notification-list" aria-label="Recent notifications"><div className="zw-redis-notification-heading"><strong>Recent updates</strong><span>{unread} unread</span></div>{notifications.slice(0, 4).map((item) => <button type="button" key={item.notification_id} className={!item.is_read ? "unread" : ""} onClick={() => openNotification(item)}><span>{item.title}</span><small>{item.body}</small></button>)}</section>}

    {selected && <div className="mm-sharing-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setSelected(null)}>
      <section className="mm-sharing-dialog zw-redis-details" role="dialog" aria-modal="true" aria-labelledby="redis-details-title">
        <div className="mm-panel-heading"><div><span className="mm-eyebrow">PICKUP DETAILS</span><h3 id="redis-details-title">{selected.product_name || "Stock transfer"}</h3><p>Request #{selected.request_id} · {stateOf(selected)}</p></div><button type="button" className="mm-close" aria-label="Close details" onClick={() => setSelected(null)}><X size={17} /></button></div>
        <div className="zw-redis-detail-grid"><div><span>Quantity</span><strong>{fmtNumber(selected.agreed_quantity || selected.quantity_requested)} {selected.unit || "units"}</strong></div><div><span>Batch</span><strong>{selected.batch_code || selected.batch_id || "—"}</strong></div><div><span>Unit price</span><strong>{selected.transfer_type === "free" ? "Free" : currency(selected.agreed_unit_price ?? selected.unit_price)}</strong></div><div><span>Expiry</span><strong>{dateOnly(selected.expiry_date)}</strong></div><div><span>Total product cost</span><strong>{currency(Number(selected.agreed_quantity || selected.quantity_requested) * Number(selected.agreed_unit_price ?? selected.unit_price ?? 0))}</strong></div><div><span>Pickup date</span><strong>{dateOnly(selected.agreed_dispatch_date)}</strong></div></div>
        {selected.status === "accepted" || selected.status === "completed" ? <div className="zw-redis-contacts"><StoreContact title="Offering store" name={selected.offering_store_name} address={selected.offering_store_address} phone={selected.offering_store_phone} /><StoreContact title="Receiving store" name={selected.requesting_store_name} address={selected.requesting_store_address} phone={selected.requesting_store_phone} /></div> : <p className="zw-redis-contact-locked">Store phone numbers and addresses become visible after the selected recipient confirms the pickup.</p>}
        {selected.status === "accepted" || selected.status === "completed" ? <>
          <section className="zw-redis-route"><div className="mm-panel-subsection"><div><h4>Pickup location and route</h4><p>The receiving store collects stock from the offering store using its own vehicle.</p></div></div>{routeLoading ? <p>Loading road route…</p> : selected.offering_store_latitude != null && selected.offering_store_longitude != null && selected.requesting_store_latitude != null && selected.requesting_store_longitude != null ? <><StoreMap source={{ store_id: selected.offering_store_id, store_name: selected.offering_store_name, address: selected.offering_store_address, latitude: selected.offering_store_latitude, longitude: selected.offering_store_longitude }} stores={[{ store_id: selected.requesting_store_id, store_name: selected.requesting_store_name, address: selected.requesting_store_address, latitude: selected.requesting_store_latitude, longitude: selected.requesting_store_longitude }]} selectedStore={{ store_id: selected.requesting_store_id }} routeGeometry={route?.geometry} height={240} />{route && <p className="zw-redis-route-summary">Road distance: {route.distance_km} km · Estimated drive: {Math.round(route.duration_minutes)} min</p>}{routeError && <p className="mm-muted">{routeError}</p>}</> : <p className="mm-muted">{routeError || "Road route unavailable: saved coordinates are missing."}</p>}</section>
          <section className="mm-private-chat"><div className="mm-panel-subsection"><div><h4><MessageSquare size={16} /> Private store messages</h4><p>Visible only to the two stores involved in this pickup.</p></div></div><div className="mm-chat-log">{messagesLoading ? "Loading messages…" : messages.length ? messages.map((message) => <article className={String(message.sender_store_id) === currentStoreId ? "own" : ""} key={message.message_id}><strong>{String(message.sender_store_id) === currentStoreId ? "Your store" : "Other store"}</strong><p>{message.message_text}</p><small>{dateTime(message.created_at)}</small></article>) : <span>No messages yet.</span>}</div><form className="mm-chat-compose" onSubmit={sendMessage}><textarea rows="2" maxLength="2000" value={messageDraft} onChange={(event) => setMessageDraft(event.target.value)} placeholder="Contact the other store" /><button type="submit" className="mm-button primary" disabled={!messageDraft.trim() || Boolean(saving)}>Send</button></form></section>
        </> : null}
        <div className="mm-form-actions"><button type="button" className="mm-button light" onClick={() => setSelected(null)}>Close</button>{String(selected.offering_store_id) === currentStoreId && selected.transfer_id && ["accepted", "preparing"].includes(selected.transfer_status) && <button type="button" className="mm-button primary" disabled={Boolean(saving)} onClick={() => confirmHandover(selected)}>Confirm handover</button>}{String(selected.requesting_store_id) === currentStoreId && selected.transfer_status === "in_transit" && <button type="button" className="mm-button primary" onClick={() => { setScannerRequest(selected); setSelected(null); }}><ScanLine size={14} /> Scan receipt</button>}</div>
      </section>
    </div>}

    {scannerRequest && <div className="mm-sharing-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setScannerRequest(null)}><section className="mm-sharing-dialog zw-redis-scanner" role="dialog" aria-modal="true" aria-labelledby="redis-scan-title"><div className="mm-panel-heading"><div><h3 id="redis-scan-title">Confirm received stock</h3><p>{scannerRequest.product_name} · Batch {scannerRequest.batch_code || scannerRequest.batch_id}</p></div><button type="button" className="mm-close" onClick={() => setScannerRequest(null)} aria-label="Close scanner"><X size={17} /></button></div><p>Scan the QR or barcode on the received product or batch. The backend will verify it belongs to this pickup before increasing your inventory.</p><BarcodeScanner onScan={(raw) => confirmReceipt(scannerRequest, raw)} buttonLabel="Start camera scanner" /></section></div>}
  </div>;
}
