import { describe, expect, test } from "bun:test";
import {
  DEFAULT_RIBBON_PARAMS,
  HalfEdgeMesh,
  PROJECT_SCHEMA_VERSION,
  buildKnotGeometry,
  deserializeProject,
  exportToSvg,
  generateHexagonalMesh,
  generateMatrixMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
  meshToProjectData,
  projectDataToMesh,
  resolveProjectStyle,
  serializeProject,
  solveKnot,
} from "../index.ts";
import type {
  KnotTopology,
  ProjectGeneratorMetadata,
  RibbonParams,
} from "../index.ts";

function assertValidAlternatingTopology(mesh: HalfEdgeMesh, topology: KnotTopology): void {
  expect(topology.loopCount).toBe(topology.strands.length);
  expect(topology.strands.length).toBeGreaterThan(0);

  const interiorCrossCount = mesh
    .getEdges()
    .filter((e) => mesh.getEffectiveEdgeState(e.id) === "cross").length;
  expect(topology.crossings).toHaveLength(interiorCrossCount);

  for (const strand of topology.strands) {
    expect(strand.steps.length).toBeGreaterThan(0);
    let lastCrossParity: "over" | "under" | null = null;
    const crossParities: ("over" | "under")[] = [];
    for (const step of strand.steps) {
      if (step.transition === "cross") {
        expect(step.parity === "over" || step.parity === "under").toBe(true);
        if (lastCrossParity !== null) {
          expect(step.parity).not.toBe(lastCrossParity);
        }
        lastCrossParity = step.parity;
        crossParities.push(step.parity!);
      } else {
        expect(step.parity).toBeNull();
      }
    }
    if (crossParities.length >= 2) {
      expect(crossParities[0]).not.toBe(crossParities[crossParities.length - 1]);
    }
  }
}

function canonicalTopology(mesh: HalfEdgeMesh, topology: KnotTopology) {
  const edgePairKey = (edgeId: string): string => {
    const [a, b] = mesh.getEdgeEndpoints(edgeId);
    return a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
  };
  return {
    loopCount: topology.loopCount,
    strands: topology.strands.map((s) => ({
      id: s.id,
      steps: s.steps.map((st) => ({
        faceId: st.faceId,
        dir: st.dir,
        edgePair: edgePairKey(st.targetEdgeId),
        transition: st.transition,
        parity: st.parity,
      })),
    })),
    crossings: topology.crossings
      .map((c) => ({
        edgePair: edgePairKey(c.edgeId),
        midpoint: c.midpoint,
        overStrandId: c.overStrandId,
        overStepIndex: c.overStepIndex,
        underStrandId: c.underStrandId,
        underStepIndex: c.underStepIndex,
      }))
      .sort((a, b) => a.edgePair.localeCompare(b.edgePair)),
  };
}

function assertRoundTripMatches(
  mesh: HalfEdgeMesh,
  ribbon: RibbonParams,
  generator: ProjectGeneratorMetadata,
): void {
  const topology = solveKnot(mesh);
  assertValidAlternatingTopology(mesh, topology);

  const geometry = buildKnotGeometry(mesh, topology, ribbon);
  expect(geometry.strands).toHaveLength(topology.loopCount);
  expect(geometry.bridges).toHaveLength(topology.crossings.length);

  const svg = exportToSvg(geometry, {
    padding: 8,
    backgroundColor: "#ffffff",
    style: resolveProjectStyle({ colorMode: "palette", strandColors: { "0": "#1d4ed8", "1": "#dc2626", "2": "#059669" } }),
  });
  expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
  expect(svg).toContain('<g class="strands">');
  expect(svg).toContain('<g class="bridges">');
  expect(svg).not.toContain("grid");
  expect(svg).not.toContain("cursor");
  expect(svg).not.toContain("selection");

  const project = meshToProjectData(mesh, ribbon, generator);
  expect(project.version).toBe(PROJECT_SCHEMA_VERSION);
  const json = serializeProject(project);
  const parsed = deserializeProject(json);
  expect(parsed).toEqual(project);

  const restoredMesh = projectDataToMesh(parsed);
  const restoredTopology = solveKnot(restoredMesh);
  expect(restoredTopology.loopCount).toBe(topology.loopCount);
  expect(restoredTopology.crossings).toHaveLength(topology.crossings.length);
  expect(canonicalTopology(restoredMesh, restoredTopology)).toEqual(
    canonicalTopology(mesh, topology),
  );

  const restoredGeometry = buildKnotGeometry(restoredMesh, restoredTopology, parsed.ribbon);
  const restoredSvg = exportToSvg(restoredGeometry, {
    padding: 8,
    backgroundColor: "#ffffff",
    style: resolveProjectStyle({ colorMode: "palette", strandColors: { "0": "#1d4ed8", "1": "#dc2626", "2": "#059669" } }),
  });
  expect(restoredSvg).toBe(svg);
}

describe("Seam 1 end-to-end pipeline", () => {
  test("Matrix generator -> wall/straight edits, moveVertex, deleteFace -> solveKnot -> buildKnotGeometry -> SVG & lossless JSON round-trip", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300, margin: 0 });
    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    expect(interiorEdges.length).toBe(12);

    mesh.setEdgeState(interiorEdges[0]!.id, "wall");
    mesh.setEdgeState(interiorEdges[1]!.id, "straight");

    const interiorVertex = mesh
      .getVertices()
      .find((v) => Math.abs(v.x - 100) < 1e-6 && Math.abs(v.y - 100) < 1e-6)!;
    mesh.moveVertex(interiorVertex.id, { x: 115, y: 110 });

    const faces = mesh.getFaces();
    mesh.deleteFace(faces[faces.length - 1]!.id);

    assertRoundTripMatches(
      mesh,
      { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 9, crossingGap: 3.5 },
      { kind: "matrix", options: { rows: 3, cols: 3, width: 300, height: 300, margin: 0 } },
    );
  });

  test("Polar Ring generator -> wall/straight edits & moveVertex -> solveKnot -> buildKnotGeometry -> SVG & lossless JSON round-trip", () => {
    const mesh = generatePolarRingMesh({
      rings: 2,
      sectors: 6,
      innerRadius: 40,
      outerRadius: 140,
      center: { x: 200, y: 200 },
    });
    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    mesh.setEdgeState(interiorEdges[0]!.id, "wall");
    mesh.setEdgeState(interiorEdges[2]!.id, "straight");

    assertRoundTripMatches(
      mesh,
      { ...DEFAULT_RIBBON_PARAMS, cornerStyle: "sharp", weaveAngleDeg: 42 },
      { kind: "polar-ring", options: { rings: 2, sectors: 6, innerRadius: 40, outerRadius: 140 } },
    );
  });

  test("Perspective generator -> wall/straight edits & deleteFace -> solveKnot -> buildKnotGeometry -> SVG & lossless JSON round-trip", () => {
    const mesh = generatePerspectiveMesh({
      rows: 2,
      cols: 3,
      width: 240,
      height: 180,
      margin: 10,
      topScale: 0.55,
    });
    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    mesh.setEdgeState(interiorEdges[1]!.id, "wall");
    mesh.setEdgeState(interiorEdges[3]!.id, "straight");
    const faces = mesh.getFaces();
    mesh.deleteFace(faces[faces.length - 1]!.id);

    assertRoundTripMatches(
      mesh,
      { ...DEFAULT_RIBBON_PARAMS, cornerStyle: "pike", tension: 0.5 },
      { kind: "perspective", options: { rows: 2, cols: 3, topScale: 0.55 } },
    );
  });

  test("Hexagonal generator -> wall/straight edits & moveVertex -> solveKnot -> buildKnotGeometry -> SVG & lossless JSON round-trip", () => {
    const mesh = generateHexagonalMesh({ rows: 2, cols: 2, radius: 40 });
    const interiorEdges = mesh.getEdges().filter((e) => !mesh.isBoundaryEdge(e.id));
    expect(interiorEdges.length).toBeGreaterThanOrEqual(2);
    mesh.setEdgeState(interiorEdges[0]!.id, "wall");
    mesh.setEdgeState(interiorEdges[1]!.id, "straight");

    const faces = mesh.getFaces();
    mesh.deleteFace(faces[faces.length - 1]!.id);

    assertRoundTripMatches(
      mesh,
      { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 7, crossingGap: 2.5 },
      { kind: "hexagonal", options: { rows: 2, cols: 2, radius: 40 } },
    );
  });

  test("Matrix 3x3 annular hole (delete center face) + moveVertex -> lossless JSON round-trip and SVG parity", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 3, width: 300, height: 300, margin: 0 });
    const faces = mesh.getFaces();
    mesh.deleteFace(faces[4]!.id);

    const holeVertex = mesh
      .getVertices()
      .find((v) => Math.abs(v.x - 100) < 1e-6 && Math.abs(v.y - 100) < 1e-6)!;
    mesh.moveVertex(holeVertex.id, { x: 112, y: 112 });

    assertRoundTripMatches(
      mesh,
      { ...DEFAULT_RIBBON_PARAMS, ribbonWidth: 10, crossingGap: 4 },
      { kind: "matrix", options: { rows: 3, cols: 3, width: 300, height: 300, margin: 0 } },
    );
  });
});
