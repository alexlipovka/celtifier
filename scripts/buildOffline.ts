/** Add what `bun build` leaves out: the manifest's icons, the help pages, the third-party licenses and the offline worker. */
import { join } from "node:path";
import type { Release } from "../src/pwa/offlineWorker.ts";
import { renderHelp } from "./help/renderHelp.ts";
import { thirdPartyNotices } from "./thirdPartyNotices.ts";

const dist = process.argv[2];
if (dist === undefined) {
  throw new Error("Usage: bun scripts/buildOffline.ts <build folder>");
}
const src = join(import.meta.dir, "../src");

// Bun does not rewrite paths inside the manifest, so its icons keep their source names.
const manifest = JSON.parse(await Bun.file(join(src, "manifest.webmanifest")).text()) as { icons: { src: string }[] };
for (const icon of manifest.icons) {
  await Bun.write(join(dist, icon.src), Bun.file(join(src, icon.src)));
}

await Bun.write(join(dist, "licenses.txt"), await thirdPartyNotices(join(import.meta.dir, "..")));

for (const [path, content] of await renderHelp()) {
  await Bun.write(join(dist, "help", path), content);
}

const files = [...new Bun.Glob("**/*").scanSync(dist)].filter((f) => f !== "sw.js").sort();
const hash = new Bun.CryptoHasher("sha256");
// A changed worker gets its own cache too, so that a failed install cannot damage the one in use.
hash.update(await Bun.file(join(src, "pwa/offlineWorker.ts")).arrayBuffer());
for (const file of files) {
  hash.update(file);
  hash.update(await Bun.file(join(dist, file)).arrayBuffer());
}
const release: Release = { version: hash.digest("hex").slice(0, 12), files };

const result = await Bun.build({
  entrypoints: [join(src, "pwa/sw.ts")],
  outdir: dist,
  target: "browser",
  format: "iife",
  minify: true,
  define: { RELEASE: JSON.stringify(release) },
});
if (!result.success) {
  throw new AggregateError(result.logs, "Could not build the offline worker");
}
console.log(`Offline worker: ${files.length} files, version ${release.version}`);
