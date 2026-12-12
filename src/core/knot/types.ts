import type { Vec2 } from "../math/index.ts";
import type { EdgeState } from "../mesh/index.ts";

export type CrossingParity = "over" | "under";

export interface StrandStep {
  readonly halfEdgeId: string;
  readonly faceId: string;
  readonly dir: 1 | -1;
  readonly targetHalfEdgeId: string;
  readonly targetEdgeId: string;
  /** Set when the target edge is linked: the half-edge the strand comes out of. Its transition is then "straight". */
  readonly linkedHalfEdgeId?: string;
  readonly transition: EdgeState;
  readonly parity: CrossingParity | null;
}

export interface Strand {
  readonly id: string;
  readonly steps: readonly StrandStep[];
  readonly closed: boolean;
  readonly startCutEdgeId?: string;
  readonly endCutEdgeId?: string;
}

export interface Crossing {
  readonly edgeId: string;
  readonly midpoint: Vec2;
  readonly overStrandId: string;
  readonly overStepIndex: number;
  readonly underStrandId: string;
  readonly underStepIndex: number;
}

export interface KnotTopology {
  readonly strands: readonly Strand[];
  readonly crossings: readonly Crossing[];
  /** Number of closed loop strands. */
  readonly loopCount: number;
  /** Number of open strands severed at boundary cuts. */
  readonly openStrandCount: number;
}
