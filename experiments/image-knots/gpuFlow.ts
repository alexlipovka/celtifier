/** The heaviest solver of `flow.ts`, `settlePositions`, as a WebGPU compute shader. `gpuBench.ts` compares the two. */

// The DOM types leave these two out.
declare const GPUBufferUsage: Record<"STORAGE" | "UNIFORM" | "COPY_DST" | "COPY_SRC" | "MAP_READ", number>;
declare const GPUMapMode: Record<"READ", number>;

/** Neighbours of every node: those of `i` are entries `start[i]` up to `start[i + 1]`. */
export interface Graph {
  readonly start: Int32Array;
  readonly to: Int32Array;
  readonly weight: Float64Array;
}

/**
 * Nodes in groups without neighbours among each other. Nodes of one group can be solved at once and still see the newest
 * values around them, as they do one by one on the CPU.
 */
export function groupNodes({ start, to }: Graph): { readonly order: Uint32Array; readonly ends: readonly number[] } {
  const n = start.length - 1;
  const group = new Int32Array(n).fill(-1);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const taken = new Set<number>();
    for (let k = start[i]!; k < start[i + 1]!; k++) taken.add(group[to[k]!]!);
    let g = 0;
    while (taken.has(g)) g++;
    group[i] = g;
    count = Math.max(count, g + 1);
  }
  const lists: number[][] = Array.from({ length: count }, () => []);
  group.forEach((g, i) => lists[g]!.push(i));
  let end = 0;
  return { order: Uint32Array.from(lists.flat()), ends: lists.map((l) => (end += l.length)) };
}

/** `links` hold the neighbour and its weight; `frame` cosine, sine and cell size; `home` the node and its outline axis. */
const POSITIONS = /* wgsl */ `
struct Group { first: u32, count: u32 }
@group(0) @binding(0) var<uniform> part: Group;
@group(1) @binding(0) var<storage, read> start: array<u32>;
@group(1) @binding(1) var<storage, read> links: array<vec2f>;
@group(1) @binding(2) var<storage, read> order: array<u32>;
@group(1) @binding(3) var<storage, read> frame: array<vec4f>;
@group(1) @binding(4) var<storage, read_write> place: array<vec2f>;
@group(1) @binding(5) var<storage, read> home: array<vec4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= part.count) { return; }
  let i = order[part.first + id.x];
  var p = place[i];
  var t = 0.0;
  for (var k = start[i]; k < start[i + 1]; k++) {
    let j = u32(links[k].x);
    let w = links[k].y;
    let f = frame[j];
    let turn = mat2x2f(f.x, f.y, -f.y, f.x);
    let steps = round(((p - place[j]) * turn) / f.z) * f.z;
    p = (p * t + (place[j] + turn * steps) * w) / (t + w);
    t += w;
  }
  let f = frame[i];
  let turn = mat2x2f(f.x, f.y, -f.y, f.x);
  var off = (p - home[i].xy) * turn;
  off -= round(off / f.z) * f.z;
  if (home[i].z == 1.0) { off.y = 0.0; }
  if (home[i].z == 2.0) { off.x = 0.0; }
  place[i] = home[i].xy + turn * off;
}`;

export class GpuSolver {
  private constructor(private readonly device: GPUDevice, private readonly positions: GPUComputePipeline) {}

  /** Null where the browser or the machine has no GPU to offer. */
  static async create(): Promise<GpuSolver | null> {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter || adapter.info.isFallbackAdapter) return null;
    const device = await adapter.requestDevice();
    const module = device.createShaderModule({ code: POSITIONS });
    return new GpuSolver(device, await device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint: "main" } }));
  }

  /** New places after `rounds` sweeps. `frame` and `home` are as the shader describes them, `place` two numbers a node. */
  async solvePositions(graph: Graph, frame: Float32Array, place: Float32Array, home: Float32Array, rounds: number): Promise<Float32Array> {
    const { device, positions: pipeline } = this;
    const { order, ends } = groupNodes(graph);
    const links = new Float32Array(2 * graph.to.length);
    for (let k = 0; k < graph.to.length; k++) (links[2 * k] = graph.to[k]!, links[2 * k + 1] = graph.weight[k]!);
    const buffers: GPUBuffer[] = [];
    const store = (data: Float32Array | Uint32Array, usage = GPUBufferUsage.STORAGE): GPUBuffer => {
      const buffer = device.createBuffer({ size: Math.max(16, data.byteLength), usage: usage | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      device.queue.writeBuffer(buffer, 0, data as Float32Array<ArrayBuffer>);
      buffers.push(buffer);
      return buffer;
    };
    const stateBuffer = store(place);
    const bound = [store(Uint32Array.from(graph.start)), store(links), store(order), store(frame), stateBuffer, store(home)];
    const data = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries: bound.map((buffer, binding) => ({ binding, resource: { buffer } })) });
    const parts = ends.map((end, g) => {
      const first = ends[g - 1] ?? 0;
      const buffer = store(new Uint32Array([first, end - first, 0, 0]), GPUBufferUsage.UNIFORM);
      return { groups: Math.ceil((end - first) / 64), bind: device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }] }) };
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(1, data);
    for (let round = 0; round < rounds; round++) for (const { groups, bind } of parts) {
      pass.setBindGroup(0, bind);
      pass.dispatchWorkgroups(groups);
    }
    pass.end();
    const back = device.createBuffer({ size: stateBuffer.size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    encoder.copyBufferToBuffer(stateBuffer, back);
    device.queue.submit([encoder.finish()]);
    await back.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(back.getMappedRange().slice(0)).slice(0, place.length);
    for (const b of [...buffers, back]) b.destroy();
    return out;
  }
}
