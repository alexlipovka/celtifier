import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { unionBounds3d } from "../../core/index.ts";
import type { BoundingBox3d, KnotMesh3d } from "../../core/index.ts";
import { buildBodyMesh3d, getKnotBodies } from "../../editor/index.ts";
import type { EditorContext, Extrusion3dPreferences, KnotBody } from "../../editor/index.ts";
import {
  computeKnotMeshTransform,
  resolveBaseplateColor,
  triangleMeshToBufferGeometry,
} from "./meshConversion.ts";
import { NO_INSETS } from "../viewportInsets.ts";
import type { ViewportInsets } from "../viewportInsets.ts";

interface GeometryCacheKey {
  /** Layer, geometry version and the ribbon style fields that shape the solid, for each body in order. */
  readonly bodies: string;
  readonly profile: Extrusion3dPreferences["profile"];
  readonly thickness: number;
  readonly weaveHeight: number;
  readonly baseplate: Extrusion3dPreferences["baseplate"];
  readonly baseplateThickness: number;
  readonly baseplateMargin: number;
  readonly quality: Extrusion3dPreferences["quality"];
}

function strandMaterialKey(bodyIndex: number, strandIndex: number): string {
  return `${bodyIndex}:${strandIndex}`;
}

function sameGeometryKey(a: GeometryCacheKey | null, b: GeometryCacheKey): boolean {
  if (!a) {
    return false;
  }
  return (
    a.bodies === b.bodies &&
    a.profile === b.profile &&
    a.thickness === b.thickness &&
    a.weaveHeight === b.weaveHeight &&
    a.baseplate === b.baseplate &&
    a.baseplateThickness === b.baseplateThickness &&
    a.baseplateMargin === b.baseplateMargin &&
    a.quality === b.quality
  );
}

/**
 * Three.js WebGL viewport controller managing scene, studio PBR lighting, OrbitControls,
 * live reactivity to document & UI stores, and deterministic GPU resource disposal.
 */
export class ThreeViewportController {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: EditorContext;
  private readonly getInsets: () => ViewportInsets;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly knotGroup: THREE.Group;

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;

  /** Keyed by `strandMaterialKey`. */
  private readonly strandMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private baseplateMaterials: THREE.MeshStandardMaterial[] = [];
  private activeGeometries: THREE.BufferGeometry[] = [];
  private activeMaterials: THREE.Material[] = [];

  private lastGeometryKey: GeometryCacheKey | null = null;
  private currentBoundsYUp: {
    readonly width: number;
    readonly height: number;
    readonly depth: number;
    readonly radius: number;
  } | null = null;

  private resizeObserver: ResizeObserver | null = null;
  private unsubDoc: (() => void) | null = null;
  private unsubUi: (() => void) | null = null;
  private rafId: number | null = null;
  private needsRender = true;
  private hasAutoFitted = false;
  private cameraTouched = false;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, ctx: EditorContext, getInsets: () => ViewportInsets = () => NO_INSETS) {
    this.canvas = canvas;
    this.ctx = ctx;
    this.getInsets = getInsets;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    this.renderer.setPixelRatio(dpr);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 10000);
    this.camera.position.set(160, 260, 320);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = true;
    this.controls.enableZoom = true;
    this.controls.screenSpacePanning = true;
    this.controls.maxPolarAngle = Math.PI * 0.92;
    this.controls.addEventListener("change", this.handleControlsChange);
    this.controls.addEventListener("start", this.handleControlsStart);

    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0x64748b, 0.9);
    this.keyLight = new THREE.DirectionalLight(0xfffaf0, 1.55);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.02;

    this.rimLight = new THREE.DirectionalLight(0xdbeafe, 0.65);
    this.fillLight = new THREE.DirectionalLight(0xf1f5f9, 0.35);
    this.fillLight.position.set(-0.5, -1.0, 0.6);

    this.scene.add(this.hemiLight, this.keyLight, this.rimLight, this.fillLight);

    this.knotGroup = new THREE.Group();
    this.knotGroup.name = "KnotRoot";
    this.scene.add(this.knotGroup);

    this.resize();
    this.syncFromStores();

    if (typeof ResizeObserver === "function") {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.resize()) {
          this.scheduleRender();
        }
      });
      this.resizeObserver.observe(canvas);
    }

    this.unsubDoc = ctx.doc.subscribe(() => {
      this.syncFromStores();
    });
    this.unsubUi = ctx.ui.subscribe(() => {
      this.syncFromStores();
    });
  }

  private readonly handleControlsChange = (): void => {
    this.needsRender = true;
    this.scheduleRender();
  };

  private readonly handleControlsStart = (): void => {
    this.cameraTouched = true;
  };

  /** Resize renderer and camera aspect ratio to match the canvas CSS box. */
  resize(): boolean {
    if (this.disposed) {
      return false;
    }
    const width = Math.max(1, Math.floor(this.canvas.clientWidth || this.canvas.width || 1));
    const height = Math.max(1, Math.floor(this.canvas.clientHeight || this.canvas.height || 1));
    const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;

    const currentSize = new THREE.Vector2();
    this.renderer.getSize(currentSize);
    const sameSize =
      Math.round(currentSize.x) === width &&
      Math.round(currentSize.y) === height &&
      this.renderer.getPixelRatio() === dpr;

    if (sameSize) {
      return false;
    }

    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.centerViewBetween(this.getInsets());
    this.needsRender = true;
    return true;
  }

  /** Shift the picture so the orbit target sits in the middle of the area `insets` leave uncovered. */
  private centerViewBetween(insets: ViewportInsets): void {
    const { x: width, y: height } = this.renderer.getSize(new THREE.Vector2());
    this.camera.setViewOffset(
      width,
      height,
      (insets.right - insets.left) / 2,
      (insets.bottom - insets.top) / 2,
      width,
      height,
    );
  }

  /** Sync 3D geometry, materials, theme background, and lighting from document & UI stores. */
  syncFromStores(): void {
    if (this.disposed) {
      return;
    }

    const bodies = getKnotBodies(this.ctx);
    const ui = this.ctx.ui.getState();
    const ext = ui.extrusion3d;
    const colors = bodies[0]!.colors;

    // Update theme-synced background & studio lighting
    this.scene.background = new THREE.Color(colors.backgroundColor);
    if (colors.resolvedTheme === "dark") {
      this.hemiLight.color.setHex(0xe2e8f0);
      this.hemiLight.groundColor.setHex(0x1e293b);
      this.hemiLight.intensity = 0.85;
      this.keyLight.intensity = 1.7;
      this.rimLight.color.setHex(0x93c5fd);
      this.rimLight.intensity = 0.85;
      this.fillLight.intensity = 0.4;
    } else {
      this.hemiLight.color.setHex(0xffffff);
      this.hemiLight.groundColor.setHex(0x94a3b8);
      this.hemiLight.intensity = 0.95;
      this.keyLight.intensity = 1.45;
      this.rimLight.color.setHex(0xdbeafe);
      this.rimLight.intensity = 0.6;
      this.fillLight.intensity = 0.35;
    }

    const nextKey: GeometryCacheKey = {
      bodies: bodies
        .map(({ layer, derived }) => {
          const { ribbonStyle, doubleGapRatio, cornerJoin, miterLimit, endCap } = layer.project.ribbonStroke;
          return [layer.id, derived.geometryVersion, ribbonStyle, doubleGapRatio, cornerJoin, miterLimit, endCap].join(":");
        })
        .join("|"),
      profile: ext.profile,
      thickness: ext.thickness,
      weaveHeight: ext.weaveHeight,
      baseplate: ext.baseplate,
      baseplateThickness: ext.baseplateThickness,
      baseplateMargin: ext.baseplateMargin,
      quality: ext.quality,
    };

    if (!sameGeometryKey(this.lastGeometryKey, nextKey)) {
      this.lastGeometryKey = nextKey;
      const meshes = bodies.map((body) => buildBodyMesh3d(this.ctx, body));
      this.rebuildSceneMeshes(bodies, meshes, colors.resolvedTheme, ext.wireframe);
      if (!this.hasAutoFitted && this.currentBoundsYUp !== null) {
        this.hasAutoFitted = true;
        this.fitToView();
      }
    } else {
      // Fast path: update material colors and wireframe without rebuilding triangle buffers
      bodies.forEach((body, bodyIndex) => {
        body.derived.geometry.strands.forEach((_, strandIndex) => {
          const mat = this.strandMaterials.get(strandMaterialKey(bodyIndex, strandIndex));
          if (mat) {
            mat.color.set(body.strandColors[strandIndex] ?? body.colors.inkColor);
            mat.wireframe = ext.wireframe;
          }
        });
      });
      for (const mat of this.baseplateMaterials) {
        mat.color.set(resolveBaseplateColor(colors.resolvedTheme));
        mat.wireframe = ext.wireframe;
      }
    }

    this.needsRender = true;
    this.scheduleRender();
  }

  private clearKnotGroup(): void {
    this.knotGroup.clear();
    this.strandMaterials.clear();
    this.baseplateMaterials = [];
    for (const geo of this.activeGeometries) {
      geo.dispose();
    }
    for (const mat of this.activeMaterials) {
      mat.dispose();
    }
    this.activeGeometries = [];
    this.activeMaterials = [];
  }

  private rebuildSceneMeshes(
    bodies: readonly KnotBody[],
    meshes: readonly KnotMesh3d[],
    resolvedTheme: "light" | "dark",
    wireframe: boolean,
  ): void {
    this.clearKnotGroup();

    const shown = meshes.filter((mesh) => mesh.strands.length > 0);
    const bounds: BoundingBox3d | null = unionBounds3d(shown.map((mesh) => mesh.bounds));
    if (!bounds) {
      this.currentBoundsYUp = null;
      return;
    }

    const transform = computeKnotMeshTransform(bounds);

    meshes.forEach((mesh3d, bodyIndex) => {
      const body = bodies[bodyIndex]!;
      if (!mesh3d.bounds || mesh3d.strands.length === 0) {
        return;
      }
      const flatStrandNormals = mesh3d.options.profile === "flat" || mesh3d.options.profile === "beveled";

      for (const strand of mesh3d.strands) {
        const colorHex = body.strandColors[strand.strandIndex] ?? body.colors.inkColor;
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(colorHex),
          roughness: 0.42,
          metalness: 0.08,
          wireframe,
        });
        this.activeMaterials.push(mat);
        this.strandMaterials.set(strandMaterialKey(bodyIndex, strand.strandIndex), mat);

        for (const shell of strand.shells) {
          if (shell.indices.length === 0) {
            continue;
          }
          const geo = triangleMeshToBufferGeometry(shell, transform, flatStrandNormals);
          this.activeGeometries.push(geo);
          const mesh = new THREE.Mesh(geo, mat);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          this.knotGroup.add(mesh);
        }
      }

      if (mesh3d.baseplate && mesh3d.baseplate.indices.length > 0) {
        const baseMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(resolveBaseplateColor(resolvedTheme)),
          roughness: 0.72,
          metalness: 0.05,
          wireframe,
        });
        this.activeMaterials.push(baseMat);
        this.baseplateMaterials.push(baseMat);

        const baseGeo = triangleMeshToBufferGeometry(mesh3d.baseplate, transform, true);
        this.activeGeometries.push(baseGeo);
        const baseMesh = new THREE.Mesh(baseGeo, baseMat);
        baseMesh.castShadow = true;
        baseMesh.receiveShadow = true;
        this.knotGroup.add(baseMesh);
      }
    });

    const width = Math.max(1e-3, bounds.maxX - bounds.minX);
    const depth = Math.max(1e-3, bounds.maxY - bounds.minY);
    const height = Math.max(1e-3, bounds.maxZ - bounds.minZ);
    const radius = Math.max(1e-3, 0.5 * Math.hypot(width, height, depth));
    this.currentBoundsYUp = { width, height, depth, radius };

    this.updateCameraAndLightFrustums(radius);
  }

  private updateCameraAndLightFrustums(radius: number): void {
    this.camera.near = Math.max(0.01, radius * 0.004);
    this.camera.far = Math.max(1000, radius * 40);
    this.camera.updateProjectionMatrix();

    this.controls.minDistance = Math.max(0.1, radius * 0.15);
    this.controls.maxDistance = Math.max(100, radius * 12);

    this.keyLight.position.set(radius * 1.2, radius * 2.0, radius * 1.4);
    const shadowHalf = radius * 1.5;
    this.keyLight.shadow.camera.left = -shadowHalf;
    this.keyLight.shadow.camera.right = shadowHalf;
    this.keyLight.shadow.camera.top = shadowHalf;
    this.keyLight.shadow.camera.bottom = -shadowHalf;
    this.keyLight.shadow.camera.near = Math.max(0.01, radius * 0.1);
    this.keyLight.shadow.camera.far = radius * 8;
    this.keyLight.shadow.camera.updateProjectionMatrix();

    this.rimLight.position.set(-radius * 1.3, radius * 0.9, -radius * 1.1);
  }

  /** Frame the 3D knot from a 3/4 elevated studio angle and reset OrbitControls target. */
  fitToView(): void {
    if (this.disposed) {
      return;
    }
    this.cameraTouched = false;
    const insets = this.getInsets();
    this.centerViewBetween(insets);

    const b = this.currentBoundsYUp;
    if (!b) {
      this.controls.target.set(0, 0, 0);
      this.camera.position.set(160, 240, 300);
      this.controls.update();
      this.needsRender = true;
      this.scheduleRender();
      return;
    }

    const targetY = b.height * 0.45;
    const { x: width, y: height } = this.renderer.getSize(new THREE.Vector2());
    const freeSize = Math.min(width - insets.left - insets.right, height - insets.top - insets.bottom);
    const halfFovTan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) * 0.5);
    const minHalfFov = Math.max(0.1, Math.atan((halfFovTan * freeSize) / height));
    const dist = (b.radius / Math.sin(minHalfFov)) * 1.18;

    const dir = new THREE.Vector3(0.32, 0.72, 0.85).normalize();
    this.controls.target.set(0, targetY, 0);
    this.camera.position.copy(this.controls.target).addScaledVector(dir, dist);
    this.controls.update();
    this.needsRender = true;
    this.scheduleRender();
  }

  /** Fit again after the panels moved, unless the user has moved the camera since the last fit. */
  refitIfUntouched(): void {
    if (!this.cameraTouched) {
      this.fitToView();
    }
  }

  scheduleRender(): void {
    if (this.disposed || this.rafId !== null) {
      return;
    }
    if (typeof requestAnimationFrame !== "function") {
      this.renderFrame();
      return;
    }
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.renderFrame();
    });
  }

  private renderFrame(): void {
    if (this.disposed) {
      return;
    }
    const dampingMoved = this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.needsRender = false;
    if (dampingMoved) {
      this.scheduleRender();
    }
  }

  /** Dispose all Three.js WebGL buffers, materials, controls, observers, and store listeners. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.unsubDoc?.();
    this.unsubDoc = null;
    this.unsubUi?.();
    this.unsubUi = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    this.controls.removeEventListener("change", this.handleControlsChange);
    this.controls.dispose();
    this.clearKnotGroup();
    this.renderer.dispose();
  }
}
