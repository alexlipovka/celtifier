/** Compares `settlePositions` on the CPU and the GPU in a browser: `bun gpuBench.ts`, then open the address it prints. */
if (typeof document === "undefined") {
  const { outputs, success, logs } = await Bun.build({ entrypoints: [import.meta.path], target: "browser", external: ["node:*"] });
  if (!success) throw new AggregateError(logs);
  const script = await outputs[0]!.text();
  const page = `<!doctype html><html lang="en"><meta charset="utf-8"><title>CPU and GPU</title><style>:root{color-scheme:light dark}body{font:16px system-ui;margin:32px}td,th{padding:4px 18px 4px 0;text-align:right}</style><h1>Settling a lattice</h1><p>Measuring…</p><table></table><script type="module" src="/bench.js"></script></html>`;
  const server = Bun.serve({
    hostname: "localhost",
    port: Number(process.env.PORT ?? 4322),
    routes: {
      "/": new Response(page, { headers: { "content-type": "text/html" } }),
      "/bench.js": new Response(script, { headers: { "content-type": "text/javascript" } }),
    },
  });
  console.log(`CPU and GPU: ${server.url}`);
} else {
  const { packLinks, settlePositions } = await import("./flow.ts");
  const { GpuSolver } = await import("./gpuFlow.ts");
  const SWEEPS = 30;

  /** A square patch of nodes whose wished direction turns from side to side, like in a zone. */
  const createPatch = (side: number): import("./flow.ts").Level => {
    const n = side * side;
    const level = { x: new Float64Array(n), y: new Float64Array(n), c: new Float64Array(n), s: new Float64Array(n), size: new Float64Array(n).fill(3), edge: new Uint8Array(n), px: new Float64Array(n), py: new Float64Array(n) };
    const links = Array.from({ length: n }, (_, i) => {
      const [col, row] = [i % side, Math.floor(i / side)];
      const turn = (4 * 1.2 * col) / side;
      level.x[i] = level.px[i] = col + (row % 2) / 2;
      level.y[i] = level.py[i] = row * 0.866;
      level.c[i] = Math.cos(turn);
      level.s[i] = Math.sin(turn);
      const odd = row % 2;
      const near = [[-1, 0], [1, 0], [odd - 1, -1], [odd, -1], [odd - 1, 1], [odd, 1]] as const;
      return new Map(near.flatMap(([dx, dy]) => (col + dx < 0 || col + dx >= side || row + dy < 0 || row + dy >= side ? [] : [[(row + dy) * side + col + dx, 1] as const])));
    });
    return { ...level, links: packLinks(links) };
  };

  /** Mean gap between what neighbours think the lattice is, in cells. */
  const misfit = (l: import("./flow.ts").Level, px: ArrayLike<number>, py: ArrayLike<number>): number => {
    let sum = 0;
    for (let i = 0; i < l.x.length; i++) for (let k = l.links.start[i]!; k < l.links.start[i + 1]!; k++) {
      const j = l.links.to[k]!;
      const a = Math.atan2(l.s[j]!, l.c[j]!) / 4;
      const [dx, dy, size] = [px[i]! - px[j]!, py[i]! - py[j]!, l.size[j]!];
      const [u, v] = [(dx * Math.cos(a) + dy * Math.sin(a)) / size, (dy * Math.cos(a) - dx * Math.sin(a)) / size];
      sum += Math.hypot(u - Math.round(u), v - Math.round(v));
    }
    return sum / l.links.to.length;
  };

  const table = document.querySelector("table")!;
  const status = document.querySelector("p")!;
  const addRow = (cells: readonly string[], tag = "td"): void => table.insertAdjacentHTML("beforeend", `<tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join("")}</tr>`);
  const gpu = await GpuSolver.create();
  addRow(["Nodes", "CPU, ms", "GPU, ms", "CPU misfit", "GPU misfit"], "th");
  for (const side of [20, 40, 80, 160, 320]) {
    const runCpu = () => { const l = createPatch(side); const t = performance.now(); settlePositions(l, SWEEPS); return { ms: performance.now() - t, misfit: misfit(l, l.px, l.py) }; };
    const runGpu = async () => {
      const l = createPatch(side);
      const n = l.x.length;
      const [frame, home, place] = [new Float32Array(4 * n), new Float32Array(4 * n), new Float32Array(2 * n)];
      const t = performance.now();
      for (let i = 0; i < n; i++) {
        const a = Math.atan2(l.s[i]!, l.c[i]!) / 4;
        frame.set([Math.cos(a), Math.sin(a), l.size[i]!, 0], 4 * i);
        home.set([l.x[i]!, l.y[i]!, l.edge[i]!, 0], 4 * i);
        place.set([l.px[i]!, l.py[i]!], 2 * i);
      }
      const out = await gpu!.solvePositions(l.links, frame, place, home, SWEEPS);
      return { ms: performance.now() - t, misfit: misfit(l, out.filter((_, i) => i % 2 === 0), out.filter((_, i) => i % 2 === 1)) };
    };
    // The first runs also pay for compiling.
    for (let k = 0; k < 3; k++) (runCpu(), gpu && (await runGpu()));
    const [a, b] = [runCpu(), gpu && (await runGpu())];
    addRow([String(side * side), a.ms.toFixed(1), b ? b.ms.toFixed(1) : "–", a.misfit.toFixed(3), b ? b.misfit.toFixed(3) : "–"]);
  }
  status.textContent = gpu ? `${SWEEPS} sweeps on this computer, copying to and from the GPU included.` : "This browser offers no GPU; only the CPU was measured.";
}
export {};
