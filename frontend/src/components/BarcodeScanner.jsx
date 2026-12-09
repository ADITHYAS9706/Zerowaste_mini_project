import { useEffect, useRef, useState } from "react";
import { Barcode, Camera, Keyboard, Square } from "lucide-react";
import { BarcodeFormat, DecodeHintType } from "@zxing/library";
import { parseProductScan } from "../productScan";
import "./BarcodeScanner.css";

function hasVideoFrames(video) {
  return video
    && !video.paused
    && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    && video.videoWidth > 0
    && video.videoHeight > 0;
}

function waitForVideoFrames(video, timeout = 10000) {
  if (hasVideoFrames(video)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      ["loadedmetadata", "canplay", "playing", "timeupdate"].forEach((event) => {
        video.removeEventListener(event, checkFrames);
      });
    };
    const checkFrames = () => {
      if (!hasVideoFrames(video)) return;
      cleanup();
      resolve();
    };
    ["loadedmetadata", "canplay", "playing", "timeupdate"].forEach((event) => {
      video.addEventListener(event, checkFrames);
    });
    timer = setTimeout(() => {
      cleanup();
      reject(new Error("Camera is connected, but no video frames are available. Check camera access or select another camera."));
    }, timeout);
    checkFrames();
  });
}

export default function BarcodeScanner({ onScan, buttonLabel = "Scan barcode or QR", continuous = false }) {
  const [scanning, setScanning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [cameraStatus, setCameraStatus] = useState("Camera stopped.");
  const [cameras, setCameras] = useState([]);
  const [cameraId, setCameraId] = useState("");
  const [activeCameraId, setActiveCameraId] = useState("");
  const [scannerInput, setScannerInput] = useState("");
  const [scanResult, setScanResult] = useState(null);
  const [decodeIssue, setDecodeIssue] = useState("");
  const [videoStats, setVideoStats] = useState({ width: 0, height: 0, readyState: 0, playing: false, streamAttached: false });
  const videoRef = useRef(null);
  const controlsRef = useRef(null);
  const readerRef = useRef(null);
  const streamRef = useRef(null);
  const handledRef = useRef(false);
  const scanIdRef = useRef(0);
  const absenceTimerRef = useRef(null);

  function releaseCamera(controls = controlsRef.current) {
    const stream = streamRef.current;
    if (controls) {
      controls.stop();
    } else {
      stream?.getTracks().forEach((track) => track.stop());
    }
    controlsRef.current = null;
    readerRef.current = null;
    streamRef.current = null;
    if (stream && videoRef.current?.srcObject === stream) {
      videoRef.current.srcObject = null;
    }
  }

  function stopScanner(status = "Camera stopped.") {
    scanIdRef.current += 1;
    clearTimeout(absenceTimerRef.current);
    absenceTimerRef.current = null;
    releaseCamera();
    setVideoStats({ width: 0, height: 0, readyState: 0, playing: false, streamAttached: false });
    setScanning(false);
    setStarting(false);
    setCameraStatus(status);
    setActiveCameraId("");
  }

  async function refreshCameras() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoDevices = devices.filter((device) => device.kind === "videoinput");
      setCameras(videoDevices);
      setCameraId((current) => (
        videoDevices.some((device) => device.deviceId === current)
          ? current
          : videoDevices[0]?.deviceId || ""
      ));
    } catch (cameraError) {
      if (import.meta.env.DEV) console.warn("Unable to enumerate cameras.", cameraError);
      setCameras([]);
    }
  }

  useEffect(() => {
    void refreshCameras();
    navigator.mediaDevices?.addEventListener?.("devicechange", refreshCameras);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", refreshCameras);
      clearTimeout(absenceTimerRef.current);
      scanIdRef.current += 1;
      releaseCamera();
    };
  }, []);

  async function handleProcessedScan(rawValue, format) {
    try {
      const outcome = await Promise.resolve(onScan(rawValue));
      setScanResult({
        rawValue,
        format,
        parsed: parseProductScan(rawValue),
        populatedFields: outcome?.populatedFields || [],
      });
      setSuccess("Scan decoded. Review the detected details and complete any missing fields.");
      return true;
    } catch (callbackError) {
      setError(callbackError?.message || "The decoded value could not be processed.");
      return false;
    }
  }

  async function processExternalValue(rawValue) {
    const value = String(rawValue ?? "").trim();
    if (!value) return;
    setError("");
    setSuccess("");
    try {
      const outcome = await Promise.resolve(onScan(value));
      setScanResult({
        rawValue: value,
        format: "External USB scanner / pasted value",
        parsed: parseProductScan(value),
        populatedFields: outcome?.populatedFields || [],
      });
      setScannerInput("");
      setSuccess("Scan decoded. Review the detected details and complete any missing fields.");
    } catch (callbackError) {
      setError(callbackError?.message || "The scanned value could not be processed.");
    }
  }

  function handleExternalKeyDown(event) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void processExternalValue(scannerInput);
  }

  function handleExternalPaste(event) {
    event.preventDefault();
    const value = event.clipboardData?.getData("text") || "";
    setScannerInput(value);
    void processExternalValue(value);
  }

  async function startScanner(selectedDeviceId = cameraId) {
    stopScanner("Initialising camera...");
    const scanId = scanIdRef.current;
    setError("");
    setSuccess("");
    setScanResult(null);
    setDecodeIssue("");
    setStarting(true);
    handledRef.current = false;
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Camera access requires a secure page and a supported browser.");
      }
      const video = videoRef.current;
      if (!video) throw new Error("Camera preview is not ready. Close and reopen the scanner.");

      const mediaConstraints = {
        video: selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : true,
        audio: false,
      };
      const stream = await navigator.mediaDevices.getUserMedia(mediaConstraints);
      if (scanIdRef.current !== scanId) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      stream.getVideoTracks().forEach((track) => {
        track.addEventListener("ended", () => {
          if (scanIdRef.current !== scanId) return;
          stopScanner("Camera unavailable.");
          setError("The camera disconnected while scanning.");
        }, { once: true });
      });
      const actualDeviceId = stream.getVideoTracks()[0]?.getSettings?.().deviceId || selectedDeviceId;
      setActiveCameraId(actualDeviceId || "");
      await refreshCameras();
      setCameraStatus("Waiting for video frames...");

      const { BrowserMultiFormatReader } = await import("@zxing/browser");
      const hints = new Map([
        [DecodeHintType.TRY_HARDER, true],
        [DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.QR_CODE,
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A,
          BarcodeFormat.UPC_E,
          BarcodeFormat.CODE_128,
          BarcodeFormat.CODE_39,
          BarcodeFormat.ITF,
          BarcodeFormat.DATA_MATRIX,
          BarcodeFormat.PDF_417,
        ]],
      ]);
      const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 150 });
      readerRef.current = reader;
      const controls = await reader.decodeFromStream(stream, video, (result, decodeError, scanControls) => {
        if (decodeError && !["NotFoundException", "ChecksumException", "FormatException"].includes(decodeError.name)) {
          if (import.meta.env.DEV) setDecodeIssue(`${decodeError.name}: ${decodeError.message}`);
          setError(`ZXing could not decode the current camera frame: ${decodeError.message || decodeError.name}.`);
        }
        if (scanIdRef.current !== scanId) return;
        if (!result) {
          if (continuous && handledRef.current && !absenceTimerRef.current) {
            absenceTimerRef.current = setTimeout(() => {
              absenceTimerRef.current = null;
              handledRef.current = false;
              setSuccess("Ready for the next product. Position another code in view.");
            }, 900);
          }
          return;
        }
        clearTimeout(absenceTimerRef.current);
        absenceTimerRef.current = null;
        if (handledRef.current) return;
        const rawValue = result.getText();
        if (!rawValue) {
          setDecodeIssue("ZXing detected a code but returned an empty payload.");
          setError("ZXing detected a code but returned an empty payload.");
          return;
        }
        handledRef.current = true;
        const format = result.getBarcodeFormat()?.toString() || "Unknown";
        if (continuous) {
          void handleProcessedScan(rawValue, format).then((processed) => {
            if (processed && scanIdRef.current === scanId) {
              setSuccess("Product added to the bill. Move the code out of view to scan another.");
            }
          });
          return;
        }
        scanIdRef.current += 1;
        setVideoStats({
          width: video.videoWidth,
          height: video.videoHeight,
          readyState: video.readyState,
          playing: !video.paused,
          streamAttached: video.srcObject === stream,
        });
        releaseCamera(scanControls);
        setScanning(false);
        setStarting(false);
        setCameraStatus("Camera stopped.");
        setActiveCameraId("");
        setScanResult({
          rawValue,
          format,
          parsed: parseProductScan(rawValue),
          populatedFields: [],
        });
        void handleProcessedScan(rawValue, format);
      });
      if (scanIdRef.current !== scanId) {
        if (!handledRef.current) releaseCamera(controls);
        return;
      }
      controlsRef.current = controls;
      if (video.srcObject !== stream) {
        throw new Error("The camera stream was not attached to the preview element.");
      }
      await waitForVideoFrames(video);
      if (scanIdRef.current !== scanId) return;
      setVideoStats({
        width: video.videoWidth,
        height: video.videoHeight,
        readyState: video.readyState,
        playing: !video.paused,
        streamAttached: video.srcObject === stream,
      });
      setScanning(true);
      setStarting(false);
      setCameraStatus("Camera ready. Position the QR code inside the camera view.");
    } catch (scanError) {
      if (scanIdRef.current !== scanId) return;
      releaseCamera();
      setScanning(false);
      setStarting(false);
      setActiveCameraId("");
      if (scanError?.name === "NotAllowedError" || scanError?.name === "PermissionDeniedError") {
        setCameraStatus("Camera permission denied.");
        setError("Camera permission was denied. Allow camera access in your browser and try again.");
      } else {
        setCameraStatus("Camera unavailable.");
        if (scanError?.name === "NotFoundError" || scanError?.name === "DevicesNotFoundError") {
          setError("No camera is connected or available.");
        } else if (scanError?.name === "NotReadableError" || scanError?.name === "TrackStartError") {
          setError("The camera is already in use or could not be started.");
        } else if (scanError?.name === "OverconstrainedError") {
          setError("The selected camera is unavailable. Choose another camera.");
        } else {
          setError(scanError?.message || "Unable to start the camera scanner.");
        }
      }
    }
  }

  async function switchCamera(event) {
    const nextId = event.target.value;
    setCameraId(nextId);
    if (!scanning && !starting) return;
    stopScanner("Initialising camera...");
    await startScanner(nextId);
  }

  const parsedDetails = scanResult
    ? Object.entries(scanResult.parsed).filter(([, value]) => value !== "" && value !== undefined)
    : [];

  return (
    <section className="barcode-scanner">
      <div className="barcode-scanner-copy">
        <h3><Barcode size={18} /> Scan barcode or QR code</h3>
        <p>Scan a product label to fill the barcode and any product details encoded in its QR code.</p>
      </div>
      <div className="barcode-scanner-actions">
        {cameras.length > 0 && (
          <label className="barcode-camera-select">
            <span>Camera</span>
            <select value={cameraId} onChange={switchCamera} disabled={starting}>
              {cameras.map((camera, index) => (
                <option key={camera.deviceId} value={camera.deviceId}>
                  {camera.label || `Camera ${index + 1}`}
                </option>
              ))}
            </select>
          </label>
        )}
        {scanning || starting
          ? <button type="button" className="barcode-scanner-button stop" onClick={() => stopScanner()}><Square size={15} /> Stop Scanner</button>
          : <button type="button" className="barcode-scanner-button" onClick={() => void startScanner()}><Camera size={16} /> {buttonLabel}</button>}
      </div>
      <video
        ref={videoRef}
        className={`barcode-scanner-video${scanning || starting ? "" : " hidden"}`}
        autoPlay
        muted
        playsInline
        aria-label="Barcode and QR camera preview"
      />
      <p className="barcode-camera-status" role="status">{cameraStatus}</p>
      {activeCameraId && <p className="barcode-camera-device">Camera device: {activeCameraId}</p>}
      <label className="barcode-external-input">
        <span><Keyboard size={14} /> Scan using external USB barcode / QR scanner</span>
        <input
          type="text"
          value={scannerInput}
          onChange={(event) => setScannerInput(event.target.value)}
          onKeyDown={handleExternalKeyDown}
          onPaste={handleExternalPaste}
          placeholder="Focus here, scan, or paste a code"
          autoComplete="off"
        />
      </label>
      {success && <p className="barcode-scanner-success" role="status">{success}</p>}
      {error && <p className="barcode-scanner-error" role="alert">{error}</p>}
      {import.meta.env.DEV && (
        <details className="barcode-scan-diagnostics" open={Boolean(scanResult || decodeIssue)}>
          <summary>Development scan diagnostics</summary>
          <p>Selected camera ID: {activeCameraId || cameraId || "not selected"}</p>
          <p>Video dimensions: {videoStats.width} × {videoStats.height}; readyState: {videoStats.readyState}; playing: {String(videoStats.playing)}; stream attached: {String(videoStats.streamAttached)}</p>
          {decodeIssue && <p role="alert">Decoder diagnostic: {decodeIssue}</p>}
          {scanResult && <>
            <p>Detected format: {scanResult.format}</p>
            <p>Raw decoded payload:</p>
            <pre>{scanResult.rawValue}</pre>
            <p>Parsed fields:</p>
            <pre>{parsedDetails.length ? JSON.stringify(Object.fromEntries(parsedDetails), null, 2) : "No supported fields parsed."}</pre>
            <p>Fields populated: {scanResult.populatedFields.length ? scanResult.populatedFields.join(", ") : "No form fields reported."}</p>
          </>}
        </details>
      )}
    </section>
  );
}
