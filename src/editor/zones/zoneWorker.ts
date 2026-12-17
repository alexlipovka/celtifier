import { runZoneTask } from "./zoneTasks.ts";
import type { ZoneTask, ZoneTaskReply } from "./zoneTasks.ts";

/** The part of `DedicatedWorkerGlobalScope` in use; its own lib clashes with the DOM one the app needs. */
declare const self: {
  onmessage: (event: { readonly data: ZoneTask }) => void;
  postMessage(reply: ZoneTaskReply): void;
};

self.onmessage = ({ data }) => {
  try {
    self.postMessage({ result: runZoneTask(data) });
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};
