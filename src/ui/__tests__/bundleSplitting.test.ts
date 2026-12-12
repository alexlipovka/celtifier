import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const PROJECT_ROOT = resolve(import.meta.dir, "../../..");

const THREE_SYMBOLS = [
  "WebGLRenderer",
  "GLTFExporter",
  "OrbitControls",
  "PerspectiveCamera",
  "MeshStandardMaterial",
  "THREE",
] as const;

describe("Production bundle code splitting", () => {
  test("initial 2D entry chunk contains zero Three.js symbols and loads 3D/GLB via separate dynamic chunks", async () => {
    const pkg = (await Bun.file(join(PROJECT_ROOT, "package.json")).json()) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.build).toContain("--splitting");

    const outDir = mkdtempSync(join(tmpdir(), "celtifier-split-check-"));
    try {
      const proc = Bun.spawnSync(
        [
          "bun",
          "build",
          "./src/index.html",
          `--outdir=${outDir}`,
          "--splitting",
          "--sourcemap",
          "--target=browser",
          "--minify",
          "--define",
          'process.env.NODE_ENV="production"',
          "--env=BUN_PUBLIC_*",
        ],
        { cwd: PROJECT_ROOT, stdout: "pipe", stderr: "pipe" },
      );
      if (proc.exitCode !== 0) {
        throw new Error(`bun build failed: ${proc.stderr.toString()}`);
      }

      const html = await Bun.file(join(outDir, "index.html")).text();
      const entryScripts = [...html.matchAll(/<script[^>]*src="\.\/([^"]+\.js)"/g)].map(
        (m) => m[1]!,
      );
      expect(entryScripts).toHaveLength(1);
      const entryChunkName = entryScripts[0]!;
      const entryCode = await Bun.file(join(outDir, entryChunkName)).text();

      for (const sym of THREE_SYMBOLS) {
        expect(entryCode.includes(sym)).toBe(false);
      }

      const jsChunks = [...new Bun.Glob("*.js").scanSync(outDir)];
      const viewportChunk = jsChunks.find((name) => name.startsWith("Viewport3D-"));
      const glbChunk = jsChunks.find((name) => name.startsWith("glbExport-"));
      expect(viewportChunk).toBeDefined();
      expect(glbChunk).toBeDefined();

      // Entry chunk must only reference 3D chunks via dynamic import(), never static import
      const staticImports = [...entryCode.matchAll(/\bimport\s*(?:[^"']*from\s*)?["']\.\/([^"']+\.js)["']/g)].map(
        (m) => m[1]!,
      );
      expect(staticImports).not.toContain(viewportChunk!);
      expect(staticImports).not.toContain(glbChunk!);
      expect(entryCode).toContain(`import("./${viewportChunk!}")`);
      expect(entryCode).toContain(`import("./${glbChunk!}")`);

      // Separate lazy chunks hold Three.js symbols (directly or via shared Three.js chunk)
      const nonEntryText = (
        await Promise.all(
          jsChunks
            .filter((name) => name !== entryChunkName)
            .map((name) => Bun.file(join(outDir, name)).text()),
        )
      ).join("\n");

      expect(nonEntryText).toContain("WebGLRenderer");
      expect(nonEntryText).toContain("OrbitControls");
      expect(nonEntryText).toContain("GLTFExporter");
      expect(nonEntryText).toContain("PerspectiveCamera");

      const viewportCode = await Bun.file(join(outDir, viewportChunk!)).text();
      const glbCode = await Bun.file(join(outDir, glbChunk!)).text();
      expect(viewportCode).toContain("OrbitControls");
      expect(glbCode).toContain("GLTFExporter");

      // Neither lazy 3D chunk is statically imported by any chunk in the entry graph
      for (const staticTarget of staticImports) {
        const chunkText = await Bun.file(join(outDir, staticTarget)).text();
        for (const sym of THREE_SYMBOLS) {
          expect(chunkText.includes(sym)).toBe(false);
        }
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
