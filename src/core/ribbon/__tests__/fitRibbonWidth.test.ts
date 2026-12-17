import { describe, expect, test } from "bun:test";
import {
  CORNER_STYLES,
  HalfEdgeMesh,
  MAX_RIBBON_WIDTH,
  buildStrandCurves,
  dist,
  evalCubicBezier,
  fitRibbonWidth,
  generateImageMesh,
  generatePerspectiveMesh,
  generatePolarRingMesh,
  generateHexagonalMesh,
  generateMatrixMesh,
  generateTriangularMesh,
  getApproachedVertices,
  getStrandPasses,
  getTurns,
  pointToTurnPosition,
  setPassWidthScale,
  solveKnot,
  widthScaleAt,
} from "../../index.ts";
import type { EdgeState, FitRibbonWidthOptions, RibbonParams } from "../../index.ts";

function fit(mesh: HalfEdgeMesh, params: Partial<RibbonParams> = {}, options?: FitRibbonWidthOptions) {
  return fitRibbonWidth(mesh, solveKnot(mesh), params, options);
}

function setInnerEdges(mesh: HalfEdgeMesh, state: (index: number) => EdgeState): HalfEdgeMesh {
  mesh.getEdges().forEach((edge, i) => {
    if (!mesh.isBoundaryEdge(edge.id)) {
      mesh.setEdgeState(edge.id, state(i));
    }
  });
  return mesh;
}

/** Distance from each mesh vertex to the nearest centreline of the curves built at `ribbonWidth`. */
function vertexClearances(mesh: HalfEdgeMesh, params: Partial<RibbonParams>): number[] {
  const points = buildStrandCurves(mesh, solveKnot(mesh), params).flatMap((strand) =>
    strand.segments.flatMap((segment) => Array.from({ length: 200 }, (_, k) => evalCubicBezier(segment, k / 200))),
  );
  return mesh.getVertices().map((v) => Math.min(...points.map((p) => dist(p, v))));
}

/** Smallest distance between the centrelines of two different loops. */
function loopSeparation(mesh: HalfEdgeMesh, params: Partial<RibbonParams>): number {
  const loops = buildStrandCurves(mesh, solveKnot(mesh), params).map(({ segments }) =>
    segments.flatMap((segment) => Array.from({ length: 24 }, (_, k) => evalCubicBezier(segment, k / 24))),
  );
  return Math.min(
    ...loops.flatMap((loop, i) =>
      loops.slice(i + 1).map((other) => Math.min(...loop.flatMap((a) => other.map((b) => dist(a, b))))),
    ),
  );
}

describe("fitRibbonWidth", () => {
  test("a triangular lattice widens until the hole in a face closes", () => {
    // At 60 degrees the strands run straight between midpoints, leaving triangles of side 50 in the faces.
    const mesh = generateTriangularMesh({ rows: 5, cols: 6, sideLength: 100 });
    const result = fit(mesh, { weaveAngleDeg: 60 });

    expect(result.ribbonWidth).toBeCloseTo(50 / Math.sqrt(3), 0);
    expect(result.pinch?.kind).toBe("strands");
  });

  test("a roomy mesh stops at the width limit, with nothing pinching", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 4, width: 1600, height: 1200 });
    expect(fit(mesh)).toEqual({ ribbonWidth: 36, pinch: null });
  });

  for (const cornerStyle of ["sharp", "pike", "pinched", "arc"] as const) {
    test(`${cornerStyle} corners that reach for a vertex still get a usable width`, () => {
      const mesh = generateHexagonalMesh({ rows: 3, cols: 3, radius: 30 });
      const round = fit(mesh).ribbonWidth!;
      expect(fit(mesh, { cornerStyle }).ribbonWidth).toBeGreaterThan(round / 2);
    });
  }

  test("strands on two sides of a wall stop where their inset from it is capped", () => {
    // Faces are 40 wide and insets stop at 0.4 of the way to the centre, so 8 on each side of a wall.
    // At the default width those strands are only 14 apart: the room shows up on rebuilt curves alone.
    const mesh = setInnerEdges(generateMatrixMesh({ rows: 3, cols: 3, width: 120, height: 120 }), () => "wall");
    const result = fit(mesh);

    expect(result.ribbonWidth).toBe(16);
    expect(result.pinch?.kind).toBe("strands");
    const [a, b] = result.pinch!.between;
    expect(dist(a, b)).toBeCloseTo(16, 1);
  });

  test("arcs bowing past the same vertex do not let separate loops overlap beside it", () => {
    const mesh = setInnerEdges(generatePolarRingMesh({ rings: 2, sectors: 8 }), () => "wall");
    const ribbonWidth = fit(mesh, { cornerStyle: "arc" }).ribbonWidth!;
    expect(loopSeparation(mesh, { cornerStyle: "arc", ribbonWidth })).toBeGreaterThan(ribbonWidth - 0.01);
  });

  for (const params of [
    { cornerStyle: "pike" },
    { cornerStyle: "pinched" },
    // The legs of each cusp cross each other here, which is not a pinch either.
    { cornerStyle: "pinched", tension: 1.2 },
  ] as const) {
    test(`cusps may overlap over the vertex between them, by half a ribbon at most: ${JSON.stringify(params)}`, () => {
      const mesh = setInnerEdges(generateMatrixMesh({ rows: 3, cols: 3, width: 120, height: 120 }), () => "wall");
      const ribbonWidth = fit(mesh, params).ribbonWidth!;
      expect(ribbonWidth).toBeGreaterThan(15);
      expect(loopSeparation(mesh, { ...params, ribbonWidth })).toBeGreaterThanOrEqual(ribbonWidth / 2);
    });
  }

  test("a strand passing close to itself is a pinch", () => {
    // Opposite borders are 30 apart, with insets capped at 6, so the two passes are 18 apart.
    const mesh = generateMatrixMesh({ rows: 1, cols: 3, width: 300, height: 30 });
    expect(solveKnot(mesh).loopCount).toBe(1);
    const result = fit(mesh);

    expect(result.ribbonWidth).toBe(18);
    expect(result.pinch?.point.y).toBeCloseTo(15, 5);
  });

  test("strands clear every vertex, and the pinch names the one that stops them", () => {
    const mesh = generatePolarRingMesh({ rings: 3, sectors: 12 });
    const { ribbonWidth, pinch } = fit(mesh);

    const clearance = Math.min(...vertexClearances(mesh, { ribbonWidth: ribbonWidth! }));
    expect(clearance).toBeGreaterThanOrEqual(ribbonWidth! / 2 - 0.02);
    expect(clearance).toBeLessThan(ribbonWidth! / 2 + 0.1);
    expect(pinch?.kind).toBe("vertex");
    expect(mesh.getVertices().some((v) => dist(v, pinch!.point) < 1e-9)).toBe(true);
  });

  const irregularMeshes: Record<string, () => HalfEdgeMesh> = {
    "perspective grid": () => generatePerspectiveMesh({ rows: 4, cols: 5, width: 400, height: 300 }),
    "grid mixing walls, straights and crossings": () =>
      setInnerEdges(generateMatrixMesh({ rows: 4, cols: 5, width: 200, height: 160 }), (i) =>
        i % 3 === 0 ? "wall" : i % 7 === 0 ? "straight" : "cross",
      ),
    "narrow strip": () => generateMatrixMesh({ rows: 1, cols: 3, width: 300, height: 30 }),
  };
  const expectNoWiderRibbonFits = (mesh: HalfEdgeMesh, params: Partial<RibbonParams>): void => {
    const topology = solveKnot(mesh);
    const fits = (width: number): boolean =>
      fitRibbonWidth(mesh, topology, params, { minWidth: width, maxWidth: width }).ribbonWidth !== null;
    const { ribbonWidth } = fitRibbonWidth(mesh, topology, params);

    expect(fits(ribbonWidth!)).toBe(true);
    const widerThatFit: number[] = [];
    for (let tenths = Math.round(ribbonWidth! * 10) + 1; tenths <= 10 * MAX_RIBBON_WIDTH; tenths++) {
      if (fits(tenths / 10)) {
        widerThatFit.push(tenths / 10);
      }
    }
    expect(widerThatFit).toEqual([]);
  };
  for (const [name, build] of Object.entries(irregularMeshes)) {
    for (const cornerStyle of ["round", "pinched"] as const) {
      test(`${name}, ${cornerStyle}: no wider ribbon fits`, () => {
        expectNoWiderRibbonFits(build(), { cornerStyle });
      });
    }
  }

  test("corners of a separate mesh do not count, but its ribbons do", () => {
    /** Two grids, the second turned so that a corner points at the side of the first, `gap` away from it. */
    const pair = (gap: number): HalfEdgeMesh => {
      const mesh = new HalfEdgeMesh();
      const addGrid = (place: (col: number, row: number) => { x: number; y: number }): void => {
        const ids = Array.from({ length: 9 }, (_, k) => mesh.addVertex(place(k % 3, Math.floor(k / 3))).id);
        for (const k of [0, 1, 3, 4]) {
          mesh.addFace([ids[k]!, ids[k + 1]!, ids[k + 4]!, ids[k + 3]!]);
        }
      };
      addGrid((col, row) => ({ x: col * 100, y: row * 100 }));
      addGrid((col, row) => ({ x: 200 + gap + (col + row) * 70, y: 75 + (row - col) * 70 }));
      return mesh;
    };
    const alone = fit(generateMatrixMesh({ rows: 2, cols: 2, width: 200, height: 200 })).ribbonWidth!;
    const apart = fit(pair(500)).ribbonWidth!;
    expect(apart).toBeLessThanOrEqual(alone);
    expect(fit(pair(1)).ribbonWidth).toBe(apart);
    // Pushed in so far that the ribbons meet.
    expect(fit(pair(-60)).ribbonWidth ?? 0).toBeLessThan(apart);
  });

  test("a larger grid with smoothed crossings: no wider ribbon fits", () => {
    const mesh = setInnerEdges(generateMatrixMesh({ rows: 7, cols: 7, width: 280, height: 240 }), (i) =>
      i % 4 === 0 ? "wall" : "cross",
    );
    expectNoWiderRibbonFits(mesh, { cornerStyle: "pike", smoothing: 1 });
  });

  for (const crossingGap of [0, 4]) {
    test(`widths that fit again above ones that do not are found, at gap ${crossingGap}`, () => {
      const mesh = generatePolarRingMesh({ rings: 2, sectors: 8 });
      expectNoWiderRibbonFits(mesh, { cornerStyle: "pinched", tension: 0.8, weaveAngleDeg: 75, crossingGap });
    });
  }

  test("reports the pinch when not even the narrowest width fits", () => {
    const mesh = generateMatrixMesh({ rows: 3, cols: 4, width: 80, height: 60 });
    const result = fit(mesh, {}, { minWidth: 20 });
    expect(result.ribbonWidth).toBeNull();
    expect(result.pinch).not.toBeNull();
  });

  test("an empty mesh has no width to fit", () => {
    expect(fit(new HalfEdgeMesh())).toEqual({ ribbonWidth: null, pinch: null });
  });

  test("rejects a width range that is not one", () => {
    const mesh = generateMatrixMesh({ rows: 1, cols: 1, width: 40, height: 40 });
    expect(() => fit(mesh, {}, { minWidth: 10, maxWidth: 5 })).toThrow("Width range");
    expect(() => fit(mesh, {}, { minWidth: 0 })).toThrow("Width range");
  });

  test("an image mesh gets one width for its tightest spot", () => {
    const size = 64;
    const ink = Float32Array.from({ length: size * size }, (_, i) =>
      Math.max(0.2, 1 - Math.hypot((i % size) - 32, Math.floor(i / size) - 32) / 40),
    );
    const mesh = generateImageMesh(
      { width: size, height: size, darkness: ink, alpha: new Float32Array(size * size).fill(1) },
      { style: "dots", detail: 10, width: 400, height: 400 },
    );
    const { ribbonWidth, pinch } = fit(mesh);
    expect(pinch).not.toBeNull();
    expect(Math.min(...vertexClearances(mesh, { ribbonWidth: ribbonWidth! }))).toBeGreaterThanOrEqual(ribbonWidth! / 2 - 0.02);
  });

  test("fitRibbonWidth handles meshes with boundary cuts without error", () => {
    const mesh = generateMatrixMesh({ rows: 2, cols: 2, width: 120, height: 120 });
    const boundary = mesh.getEdges().find((e) => mesh.isBoundaryEdge(e.id))!;
    mesh.setEdgeCut(boundary.id, true);
    const topology = solveKnot(mesh);
    const { ribbonWidth, pinch } = fitRibbonWidth(mesh, topology, { crossingGap: 3 });
    expect(ribbonWidth).not.toBeNull();
    expect(ribbonWidth!).toBeGreaterThan(10);
    expect(pinch).not.toBeNull();
  });

  const cutMeshes: Record<string, () => HalfEdgeMesh> = {
    "wide grid": () => generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 120 }),
    "polar ring": () => generatePolarRingMesh({ rings: 2, sectors: 8, innerRadius: 40, outerRadius: 160 }),
  };
  const crossingAngles: Record<string, Partial<RibbonParams>> = {
    "straight, automatic angles": { strandStyle: "straight" },
    "straight, manual angles": { strandStyle: "straight", crossingAngleMode: "manual" },
    "straight, smoothed angles": { strandStyle: "straight", crossingAngleMode: "manual", smoothing: 0.5 },
    curved: {},
    "curved, smoothed angles": { smoothing: 0.5 },
  };
  function cutEachBoundaryEdge(build: () => HalfEdgeMesh): HalfEdgeMesh[] {
    const whole = build();
    return whole
      .getEdges()
      .filter((edge) => whole.isBoundaryEdge(edge.id))
      .map((edge) => {
        const mesh = build();
        mesh.setEdgeCut(edge.id, true);
        return mesh;
      });
  }

  for (const [meshName, build] of Object.entries(cutMeshes)) {
    for (const [anglesName, angles] of Object.entries(crossingAngles)) {
      test(`${meshName}, ${anglesName}: any one cut still gets a width`, () => {
        cutEachBoundaryEdge(build).forEach((mesh, i) => {
          const cornerStyle = CORNER_STYLES[i % CORNER_STYLES.length]!;
          expect(fit(mesh, { ...angles, cornerStyle }).ribbonWidth).toBeGreaterThan(0);
        });
      }, 15_000);
    }
  }

  for (const [anglesName, angles] of Object.entries(crossingAngles)) {
    test(`open strands, ${anglesName}: no wider ribbon fits`, () => {
      for (const mesh of cutEachBoundaryEdge(cutMeshes["wide grid"]!).slice(0, 4)) {
        expectNoWiderRibbonFits(mesh, { ...angles, cornerStyle: "sharp" });
      }
    }, 15_000);
  }

  for (const strandStyle of ["straight", "curved"] as const) {
    test(`mirror-image cuts get the same width: ${strandStyle} strands`, () => {
      const widthByCut = new Map<string, number | null>();
      for (const mesh of cutEachBoundaryEdge(cutMeshes["wide grid"]!)) {
        const { x, y } = mesh.getEdgeMidpoint(mesh.getEdges().find((edge) => mesh.isEdgeCut(edge.id))!.id);
        widthByCut.set(`${Math.round(x)},${Math.round(y)}`, fit(mesh, { strandStyle }).ribbonWidth);
      }
      // The grid spans 400 x 120 from the origin.
      for (const [cut, width] of widthByCut) {
        const [x, y] = cut.split(",").map(Number) as [number, number];
        const mirrored = [`${400 - x},${y}`, `${x},${120 - y}`, `${400 - x},${120 - y}`];
        expect({ cut, widths: mirrored.map((key) => widthByCut.get(key)) }).toEqual({ cut, widths: [width, width, width] });
      }
    });
  }

  /** `mesh` with the width scales `scales` painted in turn on the passes of every strand. */
  function painted(mesh: HalfEdgeMesh, scales: readonly number[]): HalfEdgeMesh {
    let i = 0;
    for (const strand of solveKnot(mesh).strands) {
      for (const pass of getStrandPasses(mesh, strand)) {
        setPassWidthScale(mesh, pass, scales[i++ % scales.length]!);
      }
    }
    return mesh;
  }

  for (const [name, build] of Object.entries(irregularMeshes)) {
    test(`${name}: strands painted twice as wide get half the width`, () => {
      const plain = fit(build(), {}, { minWidth: 0.2 }).ribbonWidth!;
      expect(fit(painted(build(), [2]), {}, { minWidth: 0.1 }).ribbonWidth).toBeCloseTo(Math.floor(plain * 5) / 10, 9);
    });

    for (const strandStyle of ["curved", "straight"] as const) {
      test(`${name}, ${strandStyle} with mixed widths: no wider ribbon fits`, () => {
        expectNoWiderRibbonFits(painted(build(), [1, 1.6, 0.5, 1, 2, 0.7, 1]), { strandStyle });
      }, 20_000);
    }
  }

  test("one wide strand lowers the fitted width, and every strand clears the vertices at its own width", () => {
    const mesh = generateMatrixMesh({ rows: 4, cols: 4, width: 240, height: 240 });
    const plain = fit(mesh).ribbonWidth!;
    const topology = solveKnot(mesh);
    const wide = topology.strands[0]!;
    getStrandPasses(mesh, wide).forEach((pass) => setPassWidthScale(mesh, pass, 2));
    const ribbonWidth = fit(mesh).ribbonWidth!;
    expect(ribbonWidth).toBeLessThan(plain);
    expect(ribbonWidth).toBeGreaterThan(plain / 2);

    for (const { segments } of buildStrandCurves(mesh, topology, { ribbonWidth })) {
      for (const segment of segments) {
        for (let k = 0; k <= 40; k++) {
          const p = evalCubicBezier(segment, k / 40);
          const clearance = Math.min(...mesh.getVertices().map((v) => dist(v, p)));
          expect(clearance).toBeGreaterThanOrEqual((ribbonWidth * widthScaleAt(segment, k / 40)) / 2 - 0.02);
        }
      }
    }
  });
});

describe("fitRibbonWidth with moved turns", () => {
  const roomy = (): HalfEdgeMesh => generateMatrixMesh({ rows: 3, cols: 4, width: 400, height: 300 });
  const vertexAt = (mesh: HalfEdgeMesh, x: number, y: number) => mesh.getVertices().find((v) => Math.hypot(v.x - x, v.y - y) < 1e-6)!;
  /** The top boundary edge of the second cell, whose turn has a crossing on either side. */
  const topSide = (mesh: HalfEdgeMesh): string =>
    mesh.getInnerHalfEdge(mesh.findEdgeBetween(vertexAt(mesh, 100, 0).id, vertexAt(mesh, 200, 0).id)!.id).id;

  test("a turn dragged up to an end of its edge does not shrink the ribbon", () => {
    const mesh = roomy();
    expect(fit(mesh)).toEqual({ ribbonWidth: 36, pinch: null });

    const side = topSide(mesh);
    mesh.setTurnPosition(side, pointToTurnPosition(mesh, side, { x: 195, y: 3 }));
    expect(fit(mesh)).toEqual({ ribbonWidth: 36, pinch: null });
    // The strand now passes 6 from that vertex, and still clears every other one.
    const clearances = vertexClearances(mesh, { ribbonWidth: 36 }).sort((a, b) => a - b);
    expect(clearances[0]).toBeLessThan(6);
    expect(clearances[1]).toBeGreaterThanOrEqual(18);
  });

  test("only the steps at the turn skip the vertex, and only the one it moved nearer to", () => {
    const mesh = roomy();
    const side = topSide(mesh);
    const approachedBy = (point: { x: number; y: number }): string[][] => {
      mesh.setTurnPosition(side, pointToTurnPosition(mesh, side, point));
      return solveKnot(mesh).strands.flatMap((strand) =>
        getApproachedVertices(mesh, strand).filter((vertices) => vertices.length > 0).map((vertices) => vertices.map((v) => v.id)),
      );
    };
    const right = vertexAt(mesh, 200, 0).id;
    expect(approachedBy({ x: 180, y: 7 })).toEqual([[right], [right]]);
    // Deeper into the face is further from both ends, and on the edge itself is nearer to both.
    expect(approachedBy({ x: 150, y: 30 })).toEqual([]);
    expect(approachedBy({ x: 150, y: 0 }).map((ids) => ids.sort())).toEqual([[vertexAt(mesh, 100, 0).id, right].sort(), [vertexAt(mesh, 100, 0).id, right].sort()]);
    mesh.setTurnPosition(side, undefined);
    expect(solveKnot(mesh).strands.flatMap((strand) => getApproachedVertices(mesh, strand)).every((v) => v.length === 0)).toBe(true);
  });

  test("a turn moved away from a vertex still has to clear it", () => {
    // The vertices of the inner ring stop the ribbon here, each between the turns of its two short edges.
    const mesh = generatePolarRingMesh({ rings: 3, sectors: 12 });
    const atRest = fit(mesh);
    const inner = vertexAt(mesh, -50, 0);
    expect(atRest.pinch?.kind).toBe("vertex");

    const turn = getTurns(mesh, solveKnot(mesh)).find((t) => mesh.getEdgeEndpoints(t.edgeId).some((v) => v.id === inner.id))!;
    const away = mesh.getHalfEdgeDest(turn.halfEdgeId).id === inner.id ? -1 : 1;
    mesh.setTurnPosition(turn.halfEdgeId, { along: 0.1 * away, inward: turn.position.inward });
    // The strand now runs along the edge for longer before it bends away from the vertex.
    const moved = fit(mesh);
    expect(moved.ribbonWidth).toBeLessThan(atRest.ribbonWidth!);
    expect(moved.pinch?.kind).toBe("vertex");
    expect(dist(moved.pinch!.point, inner)).toBeLessThan(1e-9);
    // Only the other end of the edge, which the turn moved towards, may be closer than half a ribbon.
    const approached = mesh.getEdgeEndpoints(turn.edgeId).find((v) => v.id !== inner.id)!;
    const clearances = vertexClearances(mesh, { ribbonWidth: moved.ribbonWidth! });
    mesh.getVertices().forEach((v, i) => {
      if (v.id !== approached.id) {
        expect(clearances[i]).toBeGreaterThanOrEqual(moved.ribbonWidth! / 2 - 0.02);
      }
    });
  });

  test("turns moved up to the two sides of a wall are stopped by each other", () => {
    const mesh = roomy();
    const wall = mesh.findEdgeBetween(vertexAt(mesh, 200, 100).id, vertexAt(mesh, 200, 200).id)!;
    mesh.setEdgeState(wall.id, "wall");
    expect(fit(mesh)).toEqual({ ribbonWidth: 36, pinch: null });

    const [left, right] = mesh
      .getHalfEdges()
      .filter((h) => h.edge === wall.id)
      .sort((a, b) => mesh.getFaceCentroid(a.face!).x - mesh.getFaceCentroid(b.face!).x);
    mesh.setTurnPosition(left!.id, pointToTurnPosition(mesh, left!.id, { x: 198, y: 180 }));
    mesh.setTurnPosition(right!.id, pointToTurnPosition(mesh, right!.id, { x: 203, y: 180 }));
    const result = fit(mesh);
    expect(result.ribbonWidth).toBe(5);
    expect(result.pinch?.kind).toBe("strands");
    expect(result.pinch!.point.y).toBeCloseTo(180, 1);
  });
});
