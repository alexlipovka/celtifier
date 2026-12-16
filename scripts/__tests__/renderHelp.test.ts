import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UI_PREFS_STORAGE_KEY } from "../../src/editor/persistence.ts";
import { HELP_PAGES, renderHelp } from "../help/renderHelp.ts";

describe("help pages", () => {
  let docs = "";

  afterEach(() => rmSync(docs, { recursive: true, force: true }));

  /** Render the real docs with `markdown` added to the glossary. */
  const renderWith = (markdown: string): Promise<unknown> => {
    docs = mkdtempSync(join(tmpdir(), "celtifier-help-"));
    cpSync(join(import.meta.dir, "../../docs"), docs, { recursive: true });
    const path = join(docs, "GLOSSARY.md");
    return Bun.file(path)
      .text()
      .then((text) => Bun.write(path, `${text}\n\n${markdown}\n`))
      .then(() => renderHelp(docs));
  };

  test("every local address on every page leads to a file of the site", async () => {
    const files = await renderHelp();
    for (const { folder } of HELP_PAGES) {
      const html = files.get(`${folder}index.html`) as string;
      const base = `https://example.test/help/${folder}`;
      for (const [, address] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
        const url = new URL(address!, base);
        if (url.host !== "example.test" || url.pathname === "/") continue;
        const path = url.pathname.replace("/help/", "").replace(/(^|\/)$/, "$1index.html");
        expect([...files.keys()]).toContain(path);
        if (url.hash !== "") {
          expect(files.get(path) as string).toContain(`id="${decodeURIComponent(url.hash.slice(1))}"`);
        }
      }
    }
  });

  test("a link out of the help pages, a missing heading or a missing image fails the build", async () => {
    await expect(renderWith("[x](../README.md)")).rejects.toThrow("not a help page");
    await expect(renderWith("[x](./USER_GUIDE.md#nowhere)")).rejects.toThrow("no such heading");
    await expect(renderWith("![x](./images/nowhere.webp)")).rejects.toThrow("Missing help image");
  });

  test("the pages read the theme from where the studio keeps it", async () => {
    const script = (await renderHelp()).get("help.js") as Blob;
    expect(await script.text()).toContain(`"${UI_PREFS_STORAGE_KEY}"`);
  });
});
