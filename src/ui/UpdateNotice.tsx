import { useEffect, useState } from "react";
import { registerOfflineWorker } from "../pwa/offlineClient.ts";
import type { AppUpdate } from "../pwa/offlineClient.ts";
import { CloseIcon } from "./Icons.tsx";

/** Sets up offline use in production builds, and offers a reload once a new version is ready. */
export function UpdateNotice() {
  const [update, setUpdate] = useState<AppUpdate | null>(null);

  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) {
      return;
    }
    registerOfflineWorker({
      container: navigator.serviceWorker,
      document,
      reload: () => window.location.reload(),
      onUpdateReady: setUpdate,
    }).catch((err: unknown) => {
      console.warn("Offline use is unavailable:", err);
    });
  }, []);

  if (update === null) {
    return null;
  }

  return (
    <div className="studio-panel studio-update-notice" role="status">
      <span>New version ready</span>
      <button type="button" className="studio-btn studio-btn-primary" onClick={() => update.apply()}>
        Reload
      </button>
      <button
        type="button"
        className="studio-btn studio-icon-btn"
        aria-label="Dismiss update notice"
        title="Later: the new version starts once every Celtifier window is closed"
        onClick={() => setUpdate(null)}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
