const signal = "seed:warehouse-context";
export const stationJournalKey = "seed-mobile-workflow:pending";

export function clearWarehouseBrowserState() {
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith("seed-workflow:") || key?.startsWith("seed-mobile-workflow:")) sessionStorage.removeItem(key);
    }
  } catch { /* Storage can be disabled by the browser. */ }
}

export function notifyWarehouseContextChange() {
  clearWarehouseBrowserState();
  window.dispatchEvent(new Event(signal));
  try {
    localStorage.setItem(signal, String(performance.timeOrigin) + ":" + performance.now());
    localStorage.removeItem(signal);
  } catch { /* Polling still detects session and business changes. */ }
}

export function watchWarehouseContextChange(change: () => void) {
  function onOtherTab(event: StorageEvent) {
    if (event.key === signal && event.newValue) {
      clearWarehouseBrowserState();
      change();
    }
  }
  window.addEventListener(signal, change);
  window.addEventListener("storage", onOtherTab);
  return () => {
    window.removeEventListener(signal, change);
    window.removeEventListener("storage", onOtherTab);
  };
}

