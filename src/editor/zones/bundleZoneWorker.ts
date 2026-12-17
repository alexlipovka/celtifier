import { join } from "node:path";

/** Runs while the app is bundled, as a macro. `Bun.build` would wait for that bundling to end, so this is a process. */
export function bundleZoneWorker(): string {
  const entry = join(import.meta.dir, "zoneWorker.ts");
  const { success, stdout, stderr } = Bun.spawnSync([
    process.execPath,
    "build",
    entry,
    "--target=browser",
    "--format=iife",
    "--minify",
  ]);
  if (!success) {
    throw new Error(`Could not bundle the zone worker: ${stderr.toString()}`);
  }
  return stdout.toString();
}
