import { findZones, planZones, prepareZonePicture, weaveZone } from "../../core/index.ts";
import type { ImageRaster, PictureZones, ZoneCells, ZoneJob, ZoneMeshOptions, ZonePicture } from "../../core/index.ts";

/** Zones of a picture with the jobs that weave them. */
export interface ZonePlan {
  readonly zones: PictureZones;
  readonly jobs: readonly ZoneJob[];
}

/** A step of weaving a picture, as plain data that can go to a worker. */
export type ZoneTask =
  | { readonly kind: "prepare"; readonly image: ImageRaster; readonly detail: number }
  | { readonly kind: "plan"; readonly image: ImageRaster; readonly picture: ZonePicture; readonly options: ZoneMeshOptions }
  | { readonly kind: "weave"; readonly job: ZoneJob };

interface ZoneTaskResults {
  readonly prepare: ZonePicture;
  readonly plan: ZonePlan;
  readonly weave: ZoneCells;
}

export type ZoneTaskResult<T extends ZoneTask> = ZoneTaskResults[T["kind"]];

export type ZoneTaskReply = { readonly result: ZoneTaskResults[ZoneTask["kind"]] } | { readonly error: string };

export function runZoneTask<T extends ZoneTask>(task: T): ZoneTaskResult<T>;
export function runZoneTask(task: ZoneTask): ZoneTaskResults[ZoneTask["kind"]] {
  switch (task.kind) {
    case "prepare":
      return prepareZonePicture(task.image, task.detail);
    case "plan": {
      const zones = findZones(task.image, task.picture, task.options, task.options);
      return { zones, jobs: planZones(zones, task.options) };
    }
    case "weave":
      return weaveZone(task.job);
  }
}
