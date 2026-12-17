import { runZoneTask } from "./zoneTasks.ts";
import type { ZoneTask, ZoneTaskReply, ZoneTaskResult } from "./zoneTasks.ts";

/** The part of `Worker` in use. */
export interface TaskWorker {
  onmessage: ((event: MessageEvent<ZoneTaskReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(task: ZoneTask): void;
  terminate(): void;
}

export interface ZoneTaskPool {
  /** Run `task` off the main thread where possible. Rejects with the signal's reason once it is aborted. */
  run<T extends ZoneTask>(task: T, signal?: AbortSignal): Promise<ZoneTaskResult<T>>;
}

export interface ZoneTaskPoolOptions {
  readonly size?: number;
  readonly createWorker?: () => Promise<TaskWorker>;
}

const MOST_WORKERS = 8;

/** One thread is left for the page itself. */
function defaultPoolSize(): number {
  return Math.min(MOST_WORKERS, Math.max(1, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1));
}

let workerUrl: Promise<string> | null = null;

async function createBrowserWorker(): Promise<TaskWorker> {
  workerUrl ??= import("./zoneWorkerCode.ts").then(({ ZONE_WORKER_CODE }) =>
    URL.createObjectURL(new Blob([ZONE_WORKER_CODE], { type: "text/javascript" })),
  );
  return new Worker(await workerUrl);
}

interface QueuedTask {
  readonly task: ZoneTask;
  readonly signal: AbortSignal | undefined;
  resolve(result: unknown): void;
  reject(reason: unknown): void;
}

/** Lets the page respond to input before work that blocks it. */
const nextTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

/** Create a pool that starts workers as they are needed, and works on the main thread where they cannot start. */
export function createZoneTaskPool(options: ZoneTaskPoolOptions = {}): ZoneTaskPool {
  const { size = defaultPoolSize(), createWorker = createBrowserWorker } = options;
  const queue: QueuedTask[] = [];
  const idle: TaskWorker[] = [];
  let running = 0;
  let canUseWorkers = true;

  const runHere = async ({ task, signal }: QueuedTask): Promise<unknown> => {
    await nextTurn();
    signal?.throwIfAborted();
    return runZoneTask(task);
  };

  const runInWorker = (worker: TaskWorker, { task, signal }: QueuedTask): Promise<ZoneTaskReply> =>
    new Promise((resolve, reject) => {
      const finish = (settle: () => void, isReusable: boolean): void => {
        signal?.removeEventListener("abort", stop);
        worker.onmessage = null;
        worker.onerror = null;
        if (isReusable) {
          idle.push(worker);
        } else {
          worker.terminate();
        }
        settle();
      };
      // A worker cannot be told to stop halfway through a task, so it is dropped.
      const stop = (): void => finish(() => reject(signal!.reason), false);
      signal?.addEventListener("abort", stop);
      worker.onmessage = ({ data }) => finish(() => resolve(data), true);
      worker.onerror = () => finish(() => reject(new Error("The worker failed")), false);
      worker.postMessage(task);
    });

  const runQueued = async (queued: QueuedTask): Promise<unknown> => {
    const { signal } = queued;
    signal?.throwIfAborted();
    if (!canUseWorkers) {
      return runHere(queued);
    }
    let reply: ZoneTaskReply;
    try {
      const worker = idle.pop() ?? (await createWorker());
      if (signal?.aborted) {
        idle.push(worker);
        throw signal.reason;
      }
      reply = await runInWorker(worker, queued);
    } catch {
      signal?.throwIfAborted();
      // Workers report errors of the task itself, so this is one that cannot start or has crashed.
      canUseWorkers = false;
      return runHere(queued);
    }
    if ("error" in reply) {
      throw new Error(reply.error);
    }
    return reply.result;
  };

  const startNext = (): void => {
    while (running < (canUseWorkers ? size : 1) && queue.length > 0) {
      const queued = queue.shift()!;
      running++;
      void runQueued(queued)
        .then(queued.resolve, queued.reject)
        .finally(() => {
          running--;
          startNext();
        });
    }
  };

  return {
    run: <T extends ZoneTask>(task: T, signal?: AbortSignal) =>
      new Promise<ZoneTaskResult<T>>((resolve, reject) => {
        queue.push({ task, signal, resolve: resolve as (result: unknown) => void, reject });
        startNext();
      }),
  };
}
