export type EdgeState = "cross" | "wall" | "straight";

export interface Vertex {
  readonly id: string;
  x: number;
  y: number;
  incidentEdge: string | null;
}

export interface HalfEdge {
  readonly id: string;
  origin: string;
  twin: string;
  next: string;
  prev: string;
  face: string | null;
  edge: string;
}

export interface Edge {
  readonly id: string;
  halfEdge: string;
  state: EdgeState;
}

export interface Face {
  readonly id: string;
  outerEdge: string;
}
