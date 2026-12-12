import { startOfflineWorker } from "./offlineWorker.ts";
import type { Release, WorkerScope } from "./offlineWorker.ts";

/** Filled in by `scripts/buildOffline.ts`. */
declare const RELEASE: Release;

startOfflineWorker(self as unknown as WorkerScope, RELEASE);
