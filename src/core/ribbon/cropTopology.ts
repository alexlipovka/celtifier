import type { Crossing, KnotTopology, Strand } from "../knot/index.ts";
import type { Vertex } from "../mesh/index.ts";
import type { ReachedVertices } from "./flattenCenterlines.ts";

/** A step's curve depends on no step of its strand, or of one it crosses, further away than this. */
const CURVE_DEPENDENCY_STEPS = 4;

/** Indices into `KnotTopology.strands` and that strand's `steps`. */
export interface StepRef {
  readonly strand: number;
  readonly step: number;
}

/** Stretches of a knot's strands, each closed up into a strand of its own. */
export interface TopologyCrop {
  readonly topology: KnotTopology;
  readonly reachedVertices: ReachedVertices;
  /** For every strand, its steps whose curves match the whole knot's; the others only lead up to them. */
  readonly exactSteps: readonly ReadonlySet<number>[];
}

/** Cut out `steps` with enough around them that their curves, and those of the steps next to them, stay the same. */
export function cropTopology(
  { strands, crossings }: KnotTopology,
  reachedVertices: ReachedVertices,
  steps: Iterable<StepRef>,
): TopologyCrop {
  const strandIndexById = new Map(strands.map(({ id }, i) => [id, i]));
  const crossingByEdge = new Map(crossings.map((c) => [c.edgeId, c]));
  const exact = strands.map(() => new Set<number>());
  const kept = strands.map(() => new Set<number>());
  const keepAround = (strand: number, step: number): void => {
    const count = strands[strand]!.steps.length;
    for (let k = -CURVE_DEPENDENCY_STEPS; k <= CURVE_DEPENDENCY_STEPS; k++) {
      kept[strand]!.add((((step + k) % count) + count) % count);
    }
  };
  for (const { strand, step } of steps) {
    exact[strand]!.add(step);
    const all = strands[strand]!.steps;
    // These end where `step` and the steps next to it start or end.
    for (let k = step - 2; k <= step + 1; k++) {
      keepAround(strand, k);
      const crossing = crossingByEdge.get(all[((k % all.length) + all.length) % all.length]!.targetEdgeId);
      if (crossing) {
        keepAround(strandIndexById.get(crossing.overStrandId)!, crossing.overStepIndex);
        keepAround(strandIndexById.get(crossing.underStrandId)!, crossing.underStepIndex);
      }
    }
  }

  const croppedStrands: Strand[] = [];
  const croppedReached: (Vertex | null)[][] = [];
  const exactSteps: Set<number>[] = [];
  const placeOf = strands.map(() => new Map<number, { readonly strandId: string; readonly stepIndex: number }>());
  strands.forEach(({ id, steps: all }, s) => {
    const isKept = (i: number): boolean => kept[s]!.has((i + all.length) % all.length);
    const starts = kept[s]!.size === all.length ? [0] : [...kept[s]!].filter((i) => !isKept(i - 1));
    for (const start of starts) {
      const run: number[] = [];
      for (let i = start; run.length < all.length && isKept(i); i++) {
        run.push(i % all.length);
      }
      const strandId = `${id}/${start}`;
      run.forEach((step, stepIndex) => placeOf[s]!.set(step, { strandId, stepIndex }));
      croppedStrands.push({ id: strandId, steps: run.map((step) => all[step]!) });
      croppedReached.push(run.map((step) => reachedVertices[s]![step]!));
      exactSteps.push(new Set([...run.keys()].filter((k) => exact[s]!.has(run[k]!))));
    }
  });

  const croppedCrossings = crossings.flatMap((crossing): Crossing[] => {
    const over = placeOf[strandIndexById.get(crossing.overStrandId)!]!.get(crossing.overStepIndex);
    const under = placeOf[strandIndexById.get(crossing.underStrandId)!]!.get(crossing.underStepIndex);
    return over && under
      ? [
          {
            ...crossing,
            overStrandId: over.strandId,
            overStepIndex: over.stepIndex,
            underStrandId: under.strandId,
            underStepIndex: under.stepIndex,
          },
        ]
      : [];
  });
  return {
    topology: { strands: croppedStrands, crossings: croppedCrossings, loopCount: croppedStrands.length },
    reachedVertices: croppedReached,
    exactSteps,
  };
}
