import { bundleZoneWorker } from "./bundleZoneWorker.ts" with { type: "macro" };

/** `zoneWorker.ts` as one script. `bun build` leaves `new Worker(new URL(…))` alone, so it ships as text instead. */
export const ZONE_WORKER_CODE: string = bundleZoneWorker();
