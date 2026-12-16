import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const PROJECT_ROOT = resolve(import.meta.dir, "../../..");

interface Manifest {
  readonly start_url: string;
  readonly scope: string;
  readonly display: string;
  readonly icons: readonly { readonly src: string; readonly sizes: string; readonly purpose?: string }[];
}

/** Width and height from the PNG header. */
async function pngSize(path: string): Promise<string> {
  const header = new DataView(await Bun.file(path).arrayBuffer());
  return `${header.getUint32(16)}x${header.getUint32(20)}`;
}

describe("offline build", () => {
  let dist = "";
  let worker = "";
  let html = "";

  const addOffline = async (): Promise<string> => {
    const proc = Bun.spawnSync(["bun", "scripts/buildOffline.ts", dist], { cwd: PROJECT_ROOT, stderr: "pipe" });
    if (proc.exitCode !== 0) {
      throw new Error(proc.stderr.toString());
    }
    return Bun.file(join(dist, "sw.js")).text();
  };

  beforeAll(async () => {
    dist = mkdtempSync(join(tmpdir(), "celtifier-offline-"));
    const pkg = (await Bun.file(join(PROJECT_ROOT, "package.json")).json()) as { scripts: { build: string } };
    const command = pkg.scripts.build.replace(/\bdist\b/g, dist);
    const env = { ...process.env, NODE_ENV: undefined };
    const proc = Bun.spawnSync(["bun", "exec", command], { cwd: PROJECT_ROOT, env, stdout: "pipe", stderr: "pipe" });
    if (proc.exitCode !== 0) {
      throw new Error(proc.stderr.toString());
    }
    worker = await Bun.file(join(dist, "sw.js")).text();
    html = await Bun.file(join(dist, "index.html")).text();
  });

  afterAll(() => rmSync(dist, { recursive: true, force: true }));

  test("the page is a production build, the only kind that registers the worker", async () => {
    const entry = html.match(/<script[^>]*src="\.\/([^"]+\.js)"/)?.[1];
    const code = await Bun.file(join(dist, entry!)).text();
    expect(code.includes("Offline use is unavailable")).toBe(true);
    expect(code.includes("Download the React DevTools")).toBe(false);
  });

  test("the worker lists the page and every chunk, but not itself", async () => {
    const files = [...new Bun.Glob("**/*").scanSync(dist)];
    const needed = files.filter((f) => f !== "sw.js");
    expect(needed).toContain("index.html");
    expect(needed.filter((f) => f.startsWith("help"))).toEqual([]);
    expect(needed.some((f) => f.startsWith("Viewport3D-"))).toBe(true);
    for (const file of needed) {
      expect(worker).toContain(`"${file}"`);
    }
    expect(worker).not.toContain('"sw.js"');
  });

  test("the build publishes no source maps", () => {
    expect([...new Bun.Glob("**/*.map").scanSync(dist)]).toEqual([]);
  });

  test("the licenses of direct and indirect dependencies ship with the app", async () => {
    const notices = await Bun.file(join(dist, "licenses.txt")).text();
    for (const name of ["react", "react-dom", "scheduler", "three", "zundo", "zustand", "clipper2-ts", "delaunator"]) {
      expect(notices).toMatch(new RegExp(`^${name} \\d`, "m"));
    }
    expect(notices).toContain("Boost Software License");
    expect(notices).toContain("Copyright © 2010-");
  });

  test("the worker changes only when the app does", async () => {
    expect(await addOffline()).toBe(worker);
    await Bun.write(join(dist, "index.html"), `${html}<!-- changed -->`);
    expect(await addOffline()).not.toBe(worker);
    await Bun.write(join(dist, "index.html"), html);
  });

  test("the page links a manifest that installs from any folder, with icons of the stated size", async () => {
    const href = html.match(/<link rel="manifest" href="\.\/([^"]+)"/)?.[1];
    const manifest = (await Bun.file(join(dist, href!)).json()) as Manifest;
    expect(manifest).toMatchObject({ start_url: "./", scope: "./", display: "standalone" });
    expect(manifest.icons.map((i) => i.purpose ?? "any")).toContain("maskable");
    for (const icon of manifest.icons) {
      expect(await pngSize(join(dist, icon.src))).toBe(icon.sizes);
    }
  });
});
