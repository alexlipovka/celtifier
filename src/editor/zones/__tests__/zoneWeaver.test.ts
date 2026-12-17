import { describe, expect, test } from "bun:test";
import { generateZoneMesh, meshToProjectData, rgbaToImageRaster } from "../../../core/index.ts";
import type { ImageRaster } from "../../../core/index.ts";
import { runZoneTask } from "../zoneTasks.ts";
import type { ZoneTask, ZoneTaskReply } from "../zoneTasks.ts";
import { createZoneTaskPool } from "../zoneTaskPool.ts";
import type { TaskWorker, ZoneTaskPool } from "../zoneTaskPool.ts";
import { createZoneWeaver } from "../zoneWeaver.ts";

const WORLD = { width: 400, height: 300 };

/** Two woven areas side by side, with paper beside them. */
function twoAreas(leftTone = 20): ImageRaster {
  const [width, height] = [96, 72];
  const rgba = Array.from({ length: width * height }, (_, i) => {
    const x = i % width;
    const v = x < 40 ? leftTone : x < 80 ? 110 : 255;
    return [v, v, v, 255];
  }).flat();
  return rgbaToImageRaster(rgba, width, height);
}

const image = twoAreas();
const OPTIONS = { detail: 16 };

/** Workers that answer only when told to. */
function setupPool(size = 2) {
  const workers: { readonly worker: TaskWorker; task: ZoneTask | null; isTerminated: boolean }[] = [];
  const pool = createZoneTaskPool({
    size,
    createWorker: async () => {
      const entry = { worker: null as unknown as TaskWorker, task: null as ZoneTask | null, isTerminated: false };
      const worker: TaskWorker = {
        onmessage: null,
        onerror: null,
        postMessage: (task) => void (entry.task = task),
        terminate: () => void (entry.isTerminated = true),
      };
      workers.push(Object.assign(entry, { worker }));
      return worker;
    },
  });
  const reply = (index: number, data?: ZoneTaskReply): void => {
    const entry = workers[index]!;
    const task = entry.task!;
    entry.task = null;
    entry.worker.onmessage!({ data: data ?? { result: runZoneTask(task) } } as MessageEvent<ZoneTaskReply>);
  };
  return { pool, workers, reply, settle: () => Bun.sleep(1) };
}

const prepare = (detail: number): ZoneTask => ({ kind: "prepare", image, detail });

describe("zone task pool", () => {
  test("runs tasks side by side up to its size and reuses workers", async () => {
    const { pool, workers, reply, settle } = setupPool(2);
    const results = [8, 9, 10].map((detail) => pool.run(prepare(detail)));
    await settle();
    expect(workers).toHaveLength(2);
    reply(0);
    await settle();
    expect(workers).toHaveLength(2);
    expect(workers[0]!.task).toEqual(prepare(10));
    reply(0);
    reply(1);
    expect((await Promise.all(results)).map((r) => (r as { detail: number }).detail)).toEqual([8, 9, 10]);
  });

  test("aborting drops the busy worker and the tasks still waiting", async () => {
    const { pool, workers, reply, settle } = setupPool(1);
    const controller = new AbortController();
    const aborted = [8, 9].map((detail) => pool.run(prepare(detail), controller.signal).catch((err: Error) => err.name));
    await settle();
    controller.abort();
    expect(await Promise.all(aborted)).toEqual(["AbortError", "AbortError"]);
    expect(workers.map((w) => w.isTerminated)).toEqual([true]);

    const next = pool.run(prepare(10));
    await settle();
    reply(1);
    expect(await next).toMatchObject({ detail: 10 });
  });

  test("passes on an error of the task itself and keeps the worker", async () => {
    const { pool, workers, reply, settle } = setupPool(1);
    const failed = pool.run(prepare(8));
    await settle();
    reply(0, { error: "no such luck" });
    await expect(failed).rejects.toThrow("no such luck");
    void pool.run(prepare(9));
    await settle();
    expect(workers).toHaveLength(1);
  });

  test("works on the main thread where workers cannot start", async () => {
    const refused = createZoneTaskPool({ createWorker: () => Promise.reject(new Error("blocked")) });
    expect(await refused.run(prepare(8))).toMatchObject({ detail: 8 });

    const { pool, workers, settle } = setupPool(1);
    const result = pool.run(prepare(8));
    await settle();
    workers[0]!.worker.onerror!({} as ErrorEvent);
    expect(await result).toMatchObject({ detail: 8 });
    expect(await pool.run(prepare(9))).toMatchObject({ detail: 9 });
    expect(workers).toHaveLength(1);
  });
});

describe("zone weaver", () => {
  function setupWeaver() {
    const kinds: string[] = [];
    const pool: ZoneTaskPool = {
      run: async (task) => {
        kinds.push(task.kind);
        return runZoneTask(task);
      },
    };
    return { weaver: createZoneWeaver(pool), kinds: () => kinds.splice(0).sort() };
  }

  test("gives the same mesh as weaving in one go", async () => {
    const { weaver } = setupWeaver();
    const options = { ...OPTIONS, widthVariability: 0.5 };
    const woven = await weaver.weave(image, options);
    expect(meshToProjectData(woven.assemble(WORLD).mesh)).toEqual(
      meshToProjectData(generateZoneMesh(image, { ...options, ...WORLD })),
    );
  });

  test("prepares a picture once for callers that ask at the same time", async () => {
    const { weaver, kinds } = setupWeaver();
    await Promise.all([weaver.plan(image, OPTIONS), weaver.plan(image, OPTIONS)]);
    expect(kinds()).toEqual(["plan", "plan", "prepare"]);
  });

  test("works out again only what a change touches", async () => {
    const { weaver, kinds } = setupWeaver();
    await weaver.weave(image, OPTIONS);
    expect(kinds()).toEqual(["plan", "prepare", "weave", "weave"]);
    await weaver.weave(image, { ...OPTIONS, widthVariability: 1 });
    expect(kinds()).toEqual(["plan"]);
    await weaver.weave(image, { ...OPTIONS, fills: { dark: "loops", middle: "plain", light: "plain" } });
    expect(kinds()).toEqual(["plan"]);
    await weaver.weave(image, { ...OPTIONS, edits: [{ kind: "hide", at: { x: 0.1, y: 0.5 } }] });
    expect(kinds()).toEqual(["plan"]);
    await weaver.weave(twoAreas(40), OPTIONS);
    expect(kinds()).toContain("prepare");
  });

  test("the bundled worker runs and answers like the main thread", async () => {
    const options = { ...OPTIONS, ...WORLD };
    const woven = await createZoneWeaver(createZoneTaskPool({ size: 2 })).weave(image, options);
    expect(meshToProjectData(woven.assemble(WORLD).mesh)).toEqual(meshToProjectData(generateZoneMesh(image, options)));
  });
});
