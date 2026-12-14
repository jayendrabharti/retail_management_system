"use client";

import { Camera, ScanLine } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { scanText } from "@/lib/staff-warehouse/contracts";

type Detector = { detect: (image: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
type DetectorClass = { new (options: { formats: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> };
const preferred = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code", "data_matrix"];
const browserDetector = () => (window as Window & { BarcodeDetector?: DetectorClass }).BarcodeDetector;

export function BarcodeInput({ onCode, label = "Barcode or exact SKU", disabled = false }: {
  onCode: (value: string) => void; label?: string; disabled?: boolean;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [supported, setSupported] = useState<boolean | null>(null);
  const [camera, setCamera] = useState<"idle" | "starting" | "active">("idle");
  const video = useRef<HTMLVideoElement>(null);
  const tracks = useRef<MediaStream | null>(null);
  const generation = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const callback = useRef(onCode);
  useEffect(() => { callback.current = onCode; }, [onCode]);

  const release = useCallback(() => {
    generation.current++;
    window.clearTimeout(timer.current);
    tracks.current?.getTracks().forEach((track) => track.stop());
    tracks.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  const stop = useCallback(() => {
    release();
    setCamera("idle");
  }, [release]);

  useEffect(() => {
    setSupported(!!window.isSecureContext && !!browserDetector() && !!navigator.mediaDevices?.getUserMedia);
    const hidden = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", stop);
      release();
    };
  }, [release, stop]);

  useEffect(() => { if (disabled) stop(); }, [disabled, stop]);

  function applyCode() {
    const code = scanText.safeParse(value);
    if (!code.success) { setError(code.error.issues[0].message); return; }
    setError("");
    setValue("");
    stop();
    callback.current(code.data);
  }

  async function startCamera() {
    stop();
    setError("");
    setCamera("starting");
    const version = generation.current;
    try {
      const Factory = browserDetector();
      if (!Factory || !navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
      const formats = Factory.getSupportedFormats ? await Factory.getSupportedFormats() : preferred;
      const allowed = preferred.filter((format) => formats.includes(format));
      if (!allowed.length) throw new Error("unsupported");
      const detector = new Factory({ formats: allowed });
      if (version !== generation.current) return;
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" },
        width: { ideal: 960 }, height: { ideal: 720 } }, audio: false });
      const element = video.current;
      if (version !== generation.current || !element) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      tracks.current = stream;
      element.srcObject = stream;
      await element.play();
      if (version !== generation.current) return;
      setCamera("active");
      const check = async () => {
        if (version !== generation.current) return;
        try {
          const found = await detector.detect(element);
          if (version !== generation.current) return;
          const code = found.map(({ rawValue }) => scanText.safeParse(rawValue)).find((result) => result.success);
          if (code?.success) {
            stop();
            setValue("");
            callback.current(code.data);
            return;
          }
          timer.current = window.setTimeout(check, 300);
        } catch {
          if (version === generation.current) {
            stop();
            setError("Camera scanning stopped. Enter the code or use a keyboard scanner.");
          }
        }
      };
      void check();
    } catch (failure) {
      if (version !== generation.current) return;
      stop();
      setError(failure instanceof Error && failure.name === "NotAllowedError"
        ? "Camera permission was denied. Enter the code or use a keyboard scanner."
        : "Camera scanning is unavailable. Enter the code or use a keyboard scanner.");
    }
  }

  return <div className="grid gap-2">
    <form className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2" onSubmit={(event) => {
      event.preventDefault();
      applyCode();
    }}>
      <label className="grid min-w-0 gap-1 text-sm font-medium">{label}
        <Input className="h-11 text-base" value={value} onChange={(event) => setValue(event.target.value)} maxLength={100}
          autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="search" disabled={disabled} onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              applyCode();
            }
          }} />
      </label>
      <Button type="submit" className="h-11" variant="outline" disabled={disabled}><ScanLine aria-hidden="true" /> Use code</Button>
    </form>
    <div className="flex flex-wrap items-center gap-2">
      {supported && (camera === "idle"
        ? <Button className="h-11" type="button" variant="outline" onClick={() => void startCamera()} disabled={disabled}>
          <Camera aria-hidden="true" /> Scan with camera
        </Button>
        : <Button className="h-11" type="button" variant="outline" onClick={stop}>Stop camera</Button>)}
      {supported === false && <p className="text-xs text-muted-foreground">Camera scanning is unavailable. Enter a code or use a keyboard scanner.</p>}
    </div>
    <video ref={video} playsInline muted autoPlay hidden={camera !== "active"} className="aspect-video max-h-64 w-full rounded-md bg-black object-contain" />
    {camera === "starting" && <p role="status" className="text-sm">Waiting for camera…</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>;
}

