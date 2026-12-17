import { DEFAULT_ZONE_DETAIL, assembleZones, assertZoneCells, assertZoneDetail } from "../../core/index.ts";
import type {
  ImageRaster,
  PictureZones,
  WorldSize,
  ZoneAssembly,
  ZoneCells,
  ZoneJob,
  ZoneMeshOptions,
  ZonePicture,
} from "../../core/index.ts";
import { createZoneTaskPool } from "./zoneTaskPool.ts";
import type { ZoneTaskPool } from "./zoneTaskPool.ts";
import type { ZonePlan } from "./zoneTasks.ts";

/** A woven picture, not yet given a size. */
export interface WovenZones {
  readonly zones: PictureZones;
  /** Throws when no zone has room for a strand. */
  assemble(world: WorldSize): ZoneAssembly;
}

export interface ZoneWeaver {
  /** Scale `image` for `detail`. The last picture is kept, as every other setting starts from it. */
  prepare(image: ImageRaster, detail: number): Promise<ZonePicture>;
  /** Split `image` into zones without weaving them, which is quick enough to follow a slider. */
  plan(image: ImageRaster, options: ZoneMeshOptions, signal?: AbortSignal): Promise<ZonePlan>;
  weave(image: ImageRaster, options: ZoneMeshOptions, signal?: AbortSignal): Promise<WovenZones>;
  /** The cells of each of `jobs`, in the same order. */
  weaveJobs(jobs: readonly ZoneJob[], signal?: AbortSignal): Promise<readonly ZoneCells[]>;
}

const REMEMBERED_ZONES = 200;

/** A longer outline in cells means more work. */
function estimateWork({ loops, size }: ZoneJob): number {
  return loops.reduce((sum, loop) => sum + loop.length, 0) / size;
}

/** Create a weaver that builds zones side by side and reuses the ones that did not change. */
export function createZoneWeaver(pool: ZoneTaskPool = createZoneTaskPool()): ZoneWeaver {
  let prepared: { readonly image: ImageRaster; readonly detail: number; readonly picture: Promise<ZonePicture> } | null = null;
  const woven = new Map<string, ZoneCells>();

  const remember = (key: string, cells: ZoneCells): void => {
    woven.delete(key);
    woven.set(key, cells);
    if (woven.size > REMEMBERED_ZONES) {
      woven.delete(woven.keys().next().value!);
    }
  };

  /** Not cancellable, as several callers can wait for the same picture. */
  const prepare: ZoneWeaver["prepare"] = (image, detail) => {
    if (prepared?.image !== image || prepared.detail !== detail) {
      const own = { image, detail, picture: pool.run({ kind: "prepare", image, detail }) };
      prepared = own;
      own.picture.catch(() => {
        if (prepared === own) {
          prepared = null;
        }
      });
    }
    return prepared.picture;
  };

  const plan: ZoneWeaver["plan"] = async (image, options, signal) => {
    const detail = assertZoneDetail(options.detail ?? DEFAULT_ZONE_DETAIL);
    const picture = await prepare(image, detail);
    return pool.run({ kind: "plan", image, picture, options }, signal);
  };

  const weaveJobs: ZoneWeaver["weaveJobs"] = async (jobs, signal) => {
    const keys = jobs.map((job) => JSON.stringify(job));
    const cells = new Array<ZoneCells>(jobs.length);
    // Big zones go first, as the last one to finish decides how long it takes.
    const order = jobs.map((job, i) => ({ job, i, work: estimateWork(job) })).sort((a, b) => b.work - a.work);
    await Promise.all(
      order.map(async ({ job, i }) => {
        const key = keys[i]!;
        cells[i] = woven.get(key) ?? (await pool.run({ kind: "weave", job }, signal));
        remember(key, cells[i]);
      }),
    );
    return cells;
  };

  const weave: ZoneWeaver["weave"] = async (image, options, signal) => {
    const { zones, jobs } = await plan(image, options, signal);
    assertZoneCells(jobs, options.detail ?? DEFAULT_ZONE_DETAIL);
    const cells = await weaveJobs(jobs, signal);
    return {
      zones,
      assemble: (world) => assembleZones(zones, cells, world, options),
    };
  };

  return { prepare, plan, weave, weaveJobs };
}
