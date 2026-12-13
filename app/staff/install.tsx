"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";

type InstallPrompt = Event & {
  prompt: () => Promise<unknown>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export function InstallWarehouse() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [installed, setInstalled] = useState(false);
  const [shellReady, setShellReady] = useState(false);
  useEffect(() => {
    let active = true;
    const display = window.matchMedia("(display-mode: standalone)");
    const updateDisplay = () => setInstalled(display.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
    const offer = (event: Event) => { event.preventDefault(); setPrompt(event as InstallPrompt); };
    const done = () => { setPrompt(null); setInstalled(true); };
    updateDisplay();
    display.addEventListener("change", updateDisplay);
    window.addEventListener("beforeinstallprompt", offer);
    window.addEventListener("appinstalled", done);
    if ("serviceWorker" in navigator && window.isSecureContext) {
      navigator.serviceWorker.register("/seed-staff-sw.js", { scope: "/" }).then(() => navigator.serviceWorker.ready)
        .then(() => { if (active) setShellReady(true); }).catch(() => { /* Browser installation help is still available. */ });
    }
    return () => {
      active = false;
      display.removeEventListener("change", updateDisplay);
      window.removeEventListener("beforeinstallprompt", offer);
      window.removeEventListener("appinstalled", done);
    };
  }, []);
  if (installed) return null;
  return <details className="rounded-lg border bg-card px-3 sm:px-4">
    <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
      <Download className="size-4" aria-hidden="true" /> Install Warehouse
    </summary>
    <div className="grid gap-2 pb-4 text-sm text-muted-foreground">
      {prompt && <Button className="h-11 justify-self-start" onClick={async () => {
        try { await prompt.prompt(); await prompt.userChoice; }
        finally { setPrompt(null); }
      }}>Install app</Button>}
      <p>In Chrome on Android, open the menu and choose Add to Home screen → Install.</p>
      <p>In Safari on iPhone or iPad, use Share → Add to Home Screen. Turn on Open as Web App if shown, then tap Add.</p>
      <p>In Chrome or Edge on a computer, use the Install control in the address bar or browser menu.</p>
      <p>{shellReady ? "Offline screen ready. Warehouse data requires a connection." : "Installation and offline setup require a supported browser and a secure address."}</p>
    </div>
  </details>;
}

