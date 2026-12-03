import { useEffect, useRef, useState } from "react";
import { Camera, QrCode, Square } from "lucide-react";
import { createSale } from "../../services/api";
import "./StaffSales.css";

export default function StaffSales({ data, storeId, onSaved }) {
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerError, setScannerError] = useState("");
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanIntervalRef = useRef(null);
  const scanBusyRef = useRef(false);

  function stopScanner() {
    if (scanIntervalRef.current) {
      window.clearInterval(scanIntervalRef.current);
      scanIntervalRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setScannerOpen(false);
  }

  useEffect(() => () => {
    if (scanIntervalRef.current) window.clearInterval(scanIntervalRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  function productIdFromQr(value) {
    const text = value.trim();
    try {
      const parsed = JSON.parse(text);
      const id = parsed.product_id ?? parsed.productId ?? parsed.id;
      if (id) return String(id).trim();
    } catch {
      // Plain product IDs are also valid QR payloads.
    }
    try {
      const url = new URL(text);
      const id = url.searchParams.get("product_id") || url.searchParams.get("productId") || url.searchParams.get("id");
      if (id) return id.trim();
    } catch {
      // Treat non-URL values as the product ID itself.
    }
    return text;
  }

  async function startScanner() {
    setScannerError("");
    setMessage("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setScannerError("Camera access is unavailable in this browser or page context.");
      return;
    }
    if (!("BarcodeDetector" in window)) {
      setScannerError("QR scanning is not supported by this browser. Use a recent Chrome or Edge version.");
      return;
    }
    try {
      const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      streamRef.current = stream;
      if (!videoRef.current) {
        stopScanner();
        return;
      }
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
      setScannerOpen(true);
      scanIntervalRef.current = window.setInterval(async () => {
        if (scanBusyRef.current || !videoRef.current) return;
        scanBusyRef.current = true;
        try {
          const codes = await detector.detect(videoRef.current);
          const value = codes[0]?.rawValue;
          if (value) {
            const scannedId = productIdFromQr(value);
            const product = data.products.find((item) => String(item.product_id) === scannedId);
            stopScanner();
            if (product) {
              setProductId(String(product.product_id));
              setMessage(`Selected ${product.product_name} from QR code.`);
            } else {
              setScannerError(`No product matches QR value "${scannedId}".`);
            }
          }
        } catch (scanError) {
          setScannerError(scanError.message || "Unable to scan this QR code.");
          stopScanner();
        } finally {
          scanBusyRef.current = false;
        }
      }, 300);
    } catch (cameraError) {
      setScannerError(cameraError.message || "Could not open the camera. Check browser camera permissions.");
      stopScanner();
    }
  }

  async function submit(event) {
    event.preventDefault();
    setError("");
    setMessage("");
    if (!storeId || !productId || Number(quantity) <= 0) {
      setError("Select a product and enter a valid quantity.");
      return;
    }
    try {
      await createSale({
        store_id: storeId,
        product_id: productId,
        quantity_sold: Number(quantity),
      });
      setQuantity("");
      setMessage("Sale recorded and FEFO stock deducted.");
      await onSaved();
    } catch (requestError) {
      setError(requestError?.response?.data?.detail || "Unable to record the sale.");
    }
  }

  return (
    <div className="staff-page">
      <div className="staff-page-heading"><div><h1>Record sale</h1><p>Stock is deducted using the earliest-expiring eligible batch.</p></div></div>
      <section className="staff-qr-panel">
        <div><h2><QrCode size={19} /> Product QR scanner</h2><p>Scan a product QR code to select it in the sale form. QR contents should be the product ID or JSON containing <code>product_id</code>.</p></div>
        {!scannerOpen
          ? <button type="button" className="staff-scan-button" onClick={startScanner}><Camera size={17} /> Start camera scanner</button>
          : <button type="button" className="staff-scan-button secondary" onClick={stopScanner}><Square size={16} /> Stop scanner</button>}
        <video ref={videoRef} className={`staff-qr-video${scannerOpen ? "" : " staff-qr-video-hidden"}`} autoPlay muted playsInline aria-label="QR scanner camera preview" />
        {scannerError && <p className="staff-form-error" role="alert">{scannerError}</p>}
      </section>
      <form className="staff-sale-form" onSubmit={submit}>
        <label>Product<select required value={productId} onChange={(event) => setProductId(event.target.value)}><option value="">Select product</option>{data.products.map((product) => <option key={product.product_id} value={product.product_id}>{product.product_name}</option>)}</select></label>
        <label>Assigned store<input value={storeId || ""} readOnly /></label>
        <label>Quantity sold<input required type="number" min="1" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} /></label>
        {error && <div className="staff-form-error">{error}</div>}
        {message && <div className="staff-form-success">{message}</div>}
        <button type="submit">Record sale</button>
      </form>
    </div>
  );
}
