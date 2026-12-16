/** Write the help pages to a folder, to be published on their own, apart from the app. */
import { join } from "node:path";
import { renderHelp } from "./renderHelp.ts";

const out = process.argv[2];
if (out === undefined) {
  throw new Error("Usage: bun scripts/help/buildHelp.ts <build folder>");
}
const files = await renderHelp();
for (const [path, content] of files) {
  await Bun.write(join(out, path), content);
}
console.log(`Help: ${files.size} files`);
