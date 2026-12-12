import { SKIP_WAITING_MESSAGE } from "./offlineWorker.ts";

export interface AppUpdate {
  /** Switch to the new version by reloading the page. */
  apply(): void;
}

export interface OfflineClientOptions {
  readonly container: ServiceWorkerContainer;
  readonly document: Document;
  readonly reload: () => void;
  /** Called when a new version is downloaded and waiting for this page's say. */
  readonly onUpdateReady: (update: AppUpdate) => void;
}

/** Register the offline worker and report new versions, which never replace a running one by themselves. */
export async function registerOfflineWorker(options: OfflineClientOptions): Promise<void> {
  const { container, reload, onUpdateReady } = options;
  const registration = await container.register("./sw.js");

  const apply = (): void => {
    if (registration.waiting === null) {
      reload();
      return;
    }
    container.addEventListener("controllerchange", reload, { once: true });
    registration.waiting.postMessage(SKIP_WAITING_MESSAGE);
  };

  const announceWaiting = (): void => {
    const isFirstInstall = registration.active === null;
    if (registration.waiting !== null && !isFirstInstall) {
      onUpdateReady({ apply });
    }
  };

  announceWaiting();
  registration.addEventListener("updatefound", () => {
    const worker = registration.installing;
    worker?.addEventListener("statechange", () => {
      if (worker.state === "installed") {
        announceWaiting();
      }
    });
  });

  // An installed app is resumed rather than reopened, so the browser's own check on navigation rarely runs.
  options.document.addEventListener("visibilitychange", () => {
    if (options.document.visibilityState === "visible") {
      registration.update().catch(() => {});
    }
  });
}
