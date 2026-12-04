import { useEffect, useRef, useState } from "react";
import { Barcode, Camera, Square } from "lucide-react";
import { DecodeHintType } from "@zxing/library";
import "./BarcodeScanner.css";

export default function BarcodeScanner({ onScan, buttonLabel = "Scan barcode or QR" }) {
  const [scanning, setScanning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const videoRef = useRef(null);
  const controlsRef = useRef(null);
  const readerRef = useRef(null);
  const handledRef = useRef(false);
  const scanIdRef = useRef(0);

  function stopScanner() {
    scanIdRef.current += 1;
    controlsRef.current?.stop();
    controlsRef.current = null;
    readerRef.current?.reset();
    readerRef.current = null;
    setScanning(false);
    setStarting(false);
  }

  useEffect(() => () => {
    scanIdRef.current += 1;
    controlsRef.current?.stop();
    readerRef.current?.reset();
  }, []);

  async function startScanner() {
    const scanId = ++scanIdRef.current;
    setError("");
    setStarting(true);
    handledRef.current = false;
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Camera access requires a secure page and a supported browser.");
      }

      const { BrowserMultiFormatReader } = await import("@zxing/browser");
      const hints = new Map([[DecodeHintType.TRY_HARDER, true]]);
      const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 150 });
      readerRef.current = reader;
      const controls = await reader.decodeFromVideoDevice(
        undefined,
        videoRef.current,
        (result, _decodeError, scanControls) => {
          if (!result || handledRef.current || scanIdRef.current !== scanId) return;
          const rawValue = result.getText();
          if (!rawValue) return;
          handledRef.current = true;
          scanControls.stop();
          controlsRef.current = null;
          readerRef.current?.reset();
          readerRef.current = null;
          setScanning(false);
          setStarting(false);
          try {
            Promise.resolve(onScan(rawValue)).catch((callbackError) => {
              setError(callbackError?.message || "The scanned value could not be processed.");
            });
          } catch (callbackError) {
            setError(callbackError?.message || "The scanned value could not be processed.");
          }
        },
      );

      if (handledRef.current || scanIdRef.current !== scanId) {
        controls.stop();
        reader.reset();
        return;
      }
      controlsRef.current = controls;
      setScanning(true);
      setStarting(false);
    } catch (scanError) {
      if (scanIdRef.current !== scanId) return;
      readerRef.current?.reset();
      readerRef.current = null;
      controlsRef.current = null;
      setScanning(false);
      setStarting(false);
      if (scanError?.name === "NotAllowedError" || scanError?.name === "PermissionDeniedError") {
        setError("Camera permission was denied. Allow camera access in your browser and try again.");
      } else {
        setError(scanError?.message || "Unable to start the camera scanner.");
      }
    }
  }

  return (
    <section className="barcode-scanner">
      <div className="barcode-scanner-copy">
        <h3><Barcode size={18} /> Scan barcode or QR code</h3>
        <p>Scan a product label to fill the barcode and any product details encoded in its QR code.</p>
      </div>
      {scanning || starting
        ? <button type="button" className="barcode-scanner-button stop" onClick={stopScanner}><Square size={15} /> Stop scanner</button>
        : <button type="button" className="barcode-scanner-button" onClick={startScanner}><Camera size={16} /> {buttonLabel}</button>}
      <video
        ref={videoRef}
        className={`barcode-scanner-video${scanning || starting ? "" : " hidden"}`}
        autoPlay
        muted
        playsInline
        aria-label="Barcode and QR camera preview"
      />
      {error && <p className="barcode-scanner-error" role="alert">{error}</p>}
    </section>
  );
}
