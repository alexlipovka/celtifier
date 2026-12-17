/** Builds zones in worker threads, and remembers them by everything that decides them. */
import type { ZoneJob, ZoneMesh } from "./flow.ts";

const WORKERS = Math.max(1, navigator.hardwareConcurrency);
const REMEMBERED = 600;

/** Bun's workers can also be told whether they keep the process running. */
type PoolWorker = Worker & { ref(): void; unref(): void };

const idle: PoolWorker[] = [];
const known = new Map<string, ZoneMesh>();

function remember(key: string, mesh: ZoneMesh): void {
  known.delete(key);
  known.set(key, mesh);
  if (known.size > REMEMBERED) known.delete(known.keys().next().value!);
}

function run(worker: PoolWorker, job: ZoneJob, signal?: AbortSignal): Promise<ZoneMesh> {
  return new Promise((resolve, reject) => {
    const finish = (act: () => void, reusable: boolean): void => {
      signal?.removeEventListener("abort", stop);
      worker.onmessage = worker.onerror = null;
      // An idle worker must not keep a script from ending.
      worker.unref();
      if (reusable) idle.push(worker);
      else worker.terminate();
      act();
    };
    // A worker cannot be told to stop halfway through a zone, so it is replaced.
    const stop = (): void => finish(() => reject(signal!.reason), false);
    signal?.addEventListener("abort", stop);
    worker.onmessage = ({ data }: MessageEvent<{ mesh?: ZoneMesh; error?: string }>) =>
      finish(() => (data.mesh ? resolve(data.mesh) : reject(new Error(data.error))), true);
    worker.onerror = (e) => finish(() => reject(new Error(e.message)), false);
    worker.ref();
    worker.postMessage(job);
  });
}

/** Meshes in the order of `jobs`. Big zones go first, as the last one to finish decides how long it takes. */
export async function fillZones(jobs: readonly ZoneJob[], signal?: AbortSignal): Promise<ZoneMesh[]> {
  signal?.throwIfAborted();
  const keys = jobs.map((job) => JSON.stringify(job));
  const out = keys.map((key) => known.get(key));
  const outline = ({ loops, size }: ZoneJob): number => loops.reduce((sum, l) => sum + l.length, 0) / size;
  const todo = jobs.map((_, i) => i).filter((i) => !out[i]).sort((a, b) => outline(jobs[b]!) - outline(jobs[a]!));
  await Promise.all(Array.from({ length: Math.min(WORKERS, todo.length) }, async () => {
    for (let i = todo.shift(); i !== undefined; i = todo.shift()) {
      signal?.throwIfAborted();
      out[i] = await run(idle.pop() ?? (new Worker(new URL("./flowWorker.ts", import.meta.url).href) as PoolWorker), jobs[i]!, signal);
    }
  }));
  keys.forEach((key, i) => remember(key, out[i]!));
  return out as ZoneMesh[];
}
