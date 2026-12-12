import type { Crossing, KnotTopology, Strand } from "../knot/index.ts";
import type { Vertex } from "../mesh/index.ts";
import type { ReachedVertices } from "./flattenCenterlines.ts";

/**
 * A step's curve depends on no step of its strand, or of one it crosses, further away than this, except that the width
 * of its ribbon can depend on the next crossing either way.
 */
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
    const { steps: all, closed } = strands[strand]!;
    const count = all.length;
    const isOnStrand = (idx: number): boolean => closed || (idx >= 0 && idx < count);
    const wrap = (idx: number): number => ((idx % count) + count) % count;
    const isCrossing = (idx: number): boolean => isOnStrand(idx) && all[wrap(idx)]!.transition === "cross";
    let first = step - CURVE_DEPENDENCY_STEPS;
    let last = step + CURVE_DEPENDENCY_STEPS;
    while (isOnStrand(first) && !isCrossing(first) && last - first < count) first--;
    while (isOnStrand(last) && !isCrossing(last) && last - first < count) last++;
    // The crossing is where step `last` ends, and the last step of a piece is cut short.
    for (let idx = first; idx <= last + 1; idx++) {
      if (isOnStrand(idx)) {
        kept[strand]!.add(wrap(idx));
      }
    }
  };
  for (const { strand, step } of steps) {
    exact[strand]!.add(step);
    const { steps: all, closed } = strands[strand]!;
    // These end where `step` and the steps next to it start or end.
    for (let k = step - 2; k <= step + 1; k++) {
      if (!closed && (k < 0 || k >= all.length)) {
        continue;
      }
      keepAround(strand, k);
      const idx = closed ? ((k % all.length) + all.length) % all.length : k;
      const crossing = crossingByEdge.get(all[idx]!.targetEdgeId);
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
  strands.forEach(({ id, steps: all, closed, startCutEdgeId, endCutEdgeId }, s) => {
    const isKept = (i: number): boolean =>
      closed ? kept[s]!.has(((i % all.length) + all.length) % all.length) : i >= 0 && i < all.length && kept[s]!.has(i);
    const starts = closed && kept[s]!.size === all.length
      ? [0]
      : [...kept[s]!].sort((a, b) => a - b).filter((i) => !isKept(i - 1));
    for (const start of starts) {
      const run: number[] = [];
      for (let i = start; run.length < all.length && isKept(i); i++) {
        run.push(closed ? i % all.length : i);
      }
      const strandId = `${id}/${start}`;
      const stopsShort = !closed && run[run.length - 1] !== all.length - 1;
      // A crossing needs the step after it, which a piece ending short of the strand's real end lacks.
      const crossable = stopsShort ? run.slice(0, -1) : run;
      crossable.forEach((step, stepIndex) => placeOf[s]!.set(step, { strandId, stepIndex }));
      croppedStrands.push(
        closed
          ? { id: strandId, steps: run.map((step) => all[step]!), closed: true }
          : {
              id: strandId,
              steps: run.map((step) => all[step]!),
              closed: false,
              ...(run[0] === 0 && startCutEdgeId !== undefined ? { startCutEdgeId } : {}),
              ...(run[run.length - 1] === all.length - 1 && endCutEdgeId !== undefined ? { endCutEdgeId } : {}),
            },
      );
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
  const openStrandCount = croppedStrands.reduce((acc, s) => acc + (s.closed ? 0 : 1), 0);
  return {
    topology: {
      strands: croppedStrands,
      crossings: croppedCrossings,
      loopCount: croppedStrands.length - openStrandCount,
      openStrandCount,
    },
    reachedVertices: croppedReached,
    exactSteps,
  };
}
