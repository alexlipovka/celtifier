import { fillZone } from "./flow.ts";
import type { ZoneJob } from "./flow.ts";

declare const self: Worker;

self.onmessage = ({ data }: MessageEvent<ZoneJob>) => {
  try {
    self.postMessage({ mesh: fillZone(data) });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
