import { useEffect, useRef, useState } from "react";
import { Barcode, Camera, Square } from "lucide-react";
import { DecodeHintType } from "@zxing/library";
import "./BarcodeScanner.css";

export default function BarcodeScanner({ onScan, buttonLabel = "Scan barcode or QR", continuous = false }) {
  const [scanning, setScanning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const videoRef = useRef(null);
  const controlsRef = useRef(null);
  const handledRef = useRef(false);
  const scanIdRef = useRef(0);
  const rearmTimerRef = useRef(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  function clearRearmTimer() {
    if (rearmTimerRef.current) {
      window.clearTimeout(rearmTimerRef.current);
      rearmTimerRef.current = null;
    }
  }

  function stopScanner() {
    scanIdRef.current += 1;
    clearRearmTimer();
    controlsRef.current?.stop();
    controlsRef.current = null;
    setScanning(false);
    setStarting(false);
  }

  useEffect(() => () => {
    scanIdRef.current += 1;
    clearRearmTimer();
    controlsRef.current?.stop();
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
      const controls = await reader.decodeFromVideoDevice(
        undefined,
        videoRef.current,
        (result, _decodeError, scanControls) => {
          if (scanIdRef.current !== scanId) return;
          if (continuous) {
            if (result) {
              clearRearmTimer();
              if (handledRef.current) return;
              const rawValue = result.getText();
              if (!rawValue) return;
              handledRef.current = true;
              try {
                Promise.resolve(onScanRef.current(rawValue)).catch((callbackError) => {
                  setError(callbackError?.message || "The scanned value could not be processed.");
                });
              } catch (callbackError) {
                setError(callbackError?.message || "The scanned value could not be processed.");
              }
              return;
            }
            if (handledRef.current && !rearmTimerRef.current) {
              rearmTimerRef.current = window.setTimeout(() => {
                if (scanIdRef.current === scanId) handledRef.current = false;
                rearmTimerRef.current = null;
              }, 700);
            }
            return;
          }
          if (!result || handledRef.current) return;
          const rawValue = result.getText();
          if (!rawValue) return;
          handledRef.current = true;
          scanControls.stop();
          controlsRef.current = null;
          setScanning(false);
          setStarting(false);
          try {
            Promise.resolve(onScanRef.current(rawValue)).catch((callbackError) => {
              setError(callbackError?.message || "The scanned value could not be processed.");
            });
          } catch (callbackError) {
            setError(callbackError?.message || "The scanned value could not be processed.");
          }
        },
      );

      if ((!continuous && handledRef.current) || scanIdRef.current !== scanId) {
        controls.stop();
        return;
      }
      controlsRef.current = controls;
      setScanning(true);
      setStarting(false);
    } catch (scanError) {
      if (scanIdRef.current !== scanId) return;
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
        <p>{continuous
          ? "Keep scanning to add products to this bill. Move each barcode out of view before scanning it again."
          : "Scan a product label to fill the barcode and any product details encoded in its QR code."}</p>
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
