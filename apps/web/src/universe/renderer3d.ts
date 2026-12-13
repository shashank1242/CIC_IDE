import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type Graph from 'graphology';
import type { UniverseGraph } from '@cic/protocol';
import type { Adjacency, LinkRecord } from './adjacency';
import { DIM, ORIGIN, categorical, galaxyName, linkAttrs, type BuiltUniverse, type EdgeAttrs, type NodeAttrs } from './model';
import { easeInOutCubic, pickNearest, placeLabels, shellLayout, shellRadius, type LabelCandidate } from './space';
import type { RendererCallbacks, TeamMark, UniverseViewport } from './viewport';

/** World units per Sigma node-size unit, so 2D and 3D sizes feel alike. */
const WORLD_PER_SIZE = 2.4;
/** On-screen point diameter limits (CSS px). */
const MIN_PX = 2;
const MAX_PX = 72;
const FOV = 50;
/** Caps for links drawn around the focal snippet / inside a focus set. */
const MAX_FOCAL_LINKS = 3000;
const MAX_FOCUS_LINKS = 20_000;
/** Most snippet labels considered per frame. */
const MAX_LABEL_CANDIDATES = 600;
const LABEL_MIN_RADIUS = 4.5;

const OUT_COLOR = '#7aa2ff';
const IN_COLOR = '#c792ea';
const PATH_COLOR = '#ffd27a';
const SPOKE_COLOR = '#2a3358';
const RING_COLOR = '#161b2c';

const rgbCache = new Map<string, [number, number, number]>();
/** '#rgb' / '#rrggbb' -> 0..1 floats, written straight to the GPU (no colour management). */
function rgb(color: string): [number, number, number] {
  const hit = rgbCache.get(color);
  if (hit) return hit;
  let r = 0.6;
  let g = 0.63;
  let b = 0.75;
  const m6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
  const m3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  if (m6) [r, g, b] = [m6[1]!, m6[2]!, m6[3]!].map((h) => parseInt(h, 16) / 255) as [number, number, number];
  else if (m3) [r, g, b] = [m3[1]!, m3[2]!, m3[3]!].map((h) => parseInt(h + h, 16) / 255) as [number, number, number];
  const out: [number, number, number] = [r, g, b];
  rgbCache.set(color, out);
  return out;
}

const POINT_VERTEX = /* glsl */ `
  attribute float size;
  attribute vec3 tint;
  attribute float ring;
  uniform float scale;
  uniform float minPx;
  uniform float maxPx;
  varying vec3 vColor;
  varying float vRing;
  varying float vSize;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float px = size > 0.0 ? clamp(size * scale / max(-mv.z, 0.001), minPx, maxPx) : 0.0;
    vSize = px;
    gl_PointSize = px;
    gl_Position = projectionMatrix * mv;
    vColor = tint;
    vRing = ring;
  }
`;

const POINT_FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vRing;
  varying float vSize;
  void main() {
    if (vSize <= 0.0) discard;
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float r = length(c);
    if (r > 1.0) discard;
    vec3 col = vColor + 0.22 * (1.0 - r) * (1.0 - r);
    if (vRing > 0.5) {
      float band = smoothstep(0.58, 0.68, r) * (1.0 - smoothstep(0.84, 0.94, r));
      col = mix(col, vec3(1.0), band);
    }
    float alpha = 1.0 - smoothstep(0.8, 1.0, r);
    gl_FragColor = vec4(col, alpha);
  }
`;

interface Galaxy3D {
  id: number;
  label: string;
  size: number;
  x: number;
  y: number;
  z: number;
  radius: number;
}

interface LabelMeta {
  kind: 'node' | 'galaxy';
  ref: number;
  text: string;
  color?: string;
}

/**
 * 3D universe on three.js. Same data, lenses, selection, focus, path and
 * ownership as the 2D view; the 2D layout gives x/y and depth gives z, so the
 * universe opens out from the Origin as a cone. Snippets are one GPU point
 * cloud (fine for 100k+), links are line segments, labels are a small HTML
 * overlay placed without overlaps. Picking is done in screen space.
 */
export class UniverseRenderer3D implements UniverseViewport {
  readonly mode = '3d' as const;
  private readonly graph: Graph<NodeAttrs, EdgeAttrs>;
  private readonly adjacency: Adjacency;
  private readonly dynamicLinks: boolean;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly labelLayer: HTMLDivElement;
  private readonly labelPool: HTMLSpanElement[] = [];
  private readonly resizeObserver: ResizeObserver;

  /** index 0 is the Origin, the rest are snippets */
  private readonly ids: string[] = [];
  private readonly index = new Map<string, number>();
  private readonly pos: Float32Array;
  private readonly baseSize: Float32Array;
  private readonly size: Float32Array;
  private readonly tint: Float32Array;
  /** Lens colour per point, before hover/focus/ownership adjustments. */
  private readonly lensTint: Float32Array;
  private readonly ring: Float32Array;
  private readonly pointGeo = new THREE.BufferGeometry();
  private readonly pointMat: THREE.ShaderMaterial;
  /** Always-drawn links (all of them in smaller universes) and their node-index pairs. */
  private readonly baseGeo = new THREE.BufferGeometry();
  private readonly basePairs: Uint32Array;
  private readonly baseLines: THREE.LineSegments;
  private readonly hiGeo = new THREE.BufferGeometry();
  private readonly hiLines: THREE.LineSegments;
  private readonly disposables: { dispose(): void }[] = [];
  private readonly galaxies: Galaxy3D[];
  /** Radius of the outermost shell. */
  private readonly extent: number;

  private selected: string | null = null;
  private hovered: string | null = null;
  private hoverSet: Set<string> | null = null;
  private focus: Set<string> | null = null;
  private path: Set<string> | null = null;
  private pathList: string[] | null = null;
  private owners: Map<string, string> = new Map();
  /** Teammates' selections (presence). */
  private marks: Map<string, TeamMark> = new Map();

  // Screen-space projection of every point (CSS px), refreshed lazily.
  private readonly sx: Float32Array;
  private readonly sy: Float32Array;
  private readonly sr: Float32Array;
  private readonly sw: Float32Array;
  private projected = false;
  private dirty = true;
  private labelsDirty = true;
  private pointer: { x: number; y: number } | null = null;
  private pickPending = false;
  private pressAt: { x: number; y: number } | null = null;
  private far = false;
  private raf = 0;
  private flight: {
    from: [THREE.Vector3, THREE.Vector3];
    to: [THREE.Vector3, THREE.Vector3];
    start: number;
    duration: number;
    resolve: () => void;
  } | null = null;
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly container: HTMLElement,
    built: BuiltUniverse,
    data: UniverseGraph,
    private readonly cb: RendererCallbacks,
  ) {
    this.graph = built.graph;
    this.adjacency = built.adjacency;
    this.dynamicLinks = built.dynamicLinks;
    const ringGap = data.ringGap || 120;
    const darkDepth = data.maxDepth + 1;
    this.extent = Math.max(shellRadius(darkDepth, darkDepth, ringGap), ringGap * 2);

    // --- nodes -------------------------------------------------------------
    this.ids.push(ORIGIN);
    this.graph.forEachNode((key, a) => {
      if (a.type === 'snippet') this.ids.push(key);
    });
    const n = this.ids.length;
    this.ids.forEach((id, i) => this.index.set(id, i));
    this.pos = new Float32Array(n * 3);
    this.baseSize = new Float32Array(n);
    this.size = new Float32Array(n);
    this.tint = new Float32Array(n * 3);
    this.lensTint = new Float32Array(n * 3);
    this.ring = new Float32Array(n);
    this.sx = new Float32Array(n);
    this.sy = new Float32Array(n);
    this.sr = new Float32Array(n);
    this.sw = new Float32Array(n);
    this.baseSize[0] = 14 * WORLD_PER_SIZE;
    const attrs = this.ids.slice(1).map((id) => this.graph.getNodeAttributes(id));
    // Uses the 2D positions, so snippets dragged (pinned) in 2D keep their direction here.
    this.pos.set(shellLayout(attrs.map((a) => ({ x: a.x, y: a.y, depth: a.data?.depth ?? darkDepth })), ringGap, darkDepth), 3);
    const centre = new Map<number, { x: number; y: number; z: number; count: number }>();
    attrs.forEach((a, k) => {
      const i = k + 1;
      this.baseSize[i] = a.size * WORLD_PER_SIZE;
      if (!a.data) return;
      const c = centre.get(a.data.galaxy) ?? { x: 0, y: 0, z: 0, count: 0 };
      c.x += this.pos[i * 3]!;
      c.y += this.pos[i * 3 + 1]!;
      c.z += this.pos[i * 3 + 2]!;
      c.count++;
      centre.set(a.data.galaxy, c);
    });
    this.galaxies = data.galaxies.map((g) => {
      const c = centre.get(g.id);
      const at = c ? { x: c.x / c.count, y: c.y / c.count, z: c.z / c.count } : { x: g.x, y: g.y, z: 0 };
      return { id: g.id, label: galaxyName(g), size: g.size, ...at, radius: g.radius };
    });

    // --- three.js setup ----------------------------------------------------
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    // Colours are written as given (hex sRGB values), matching the 2D view exactly.
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setClearColor(0x000000, 0);
    const canvas = this.renderer.domElement;
    canvas.className = 'u3d-canvas';
    container.appendChild(canvas);
    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'u3d-labels';
    container.appendChild(this.labelLayer);

    this.camera = new THREE.PerspectiveCamera(FOV, 1, 1, this.extent * 30);
    // The pole is +z: orbiting sideways spins the universe around it, and looking down it gives the 2D map.
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.zoomToCursor = true;
    this.controls.minDistance = 15;
    this.controls.maxDistance = this.extent * 10;
    this.controls.addEventListener('start', () => this.endFlight());

    this.pointGeo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.pointGeo.setAttribute('size', new THREE.BufferAttribute(this.size, 1));
    this.pointGeo.setAttribute('tint', new THREE.BufferAttribute(this.tint, 3));
    this.pointGeo.setAttribute('ring', new THREE.BufferAttribute(this.ring, 1));
    this.pointMat = new THREE.ShaderMaterial({
      vertexShader: POINT_VERTEX,
      fragmentShader: POINT_FRAGMENT,
      uniforms: { scale: { value: 1 }, minPx: { value: MIN_PX }, maxPx: { value: MAX_PX } },
      transparent: true,
    });
    const points = new THREE.Points(this.pointGeo, this.pointMat);
    points.frustumCulled = false;
    points.renderOrder = 2;

    // Base links: every link in smaller universes; only Origin spokes in huge ones.
    const pairs: number[] = [];
    const baseColors: number[] = [];
    const pushPair = (a: number, b: number, color: string) => {
      pairs.push(a, b);
      const c = rgb(color);
      baseColors.push(...c, ...c);
    };
    this.graph.forEachNode((key, a) => {
      if (a.type === 'snippet' && a.data?.entry) pushPair(0, this.index.get(key)!, SPOKE_COLOR);
    });
    if (!this.dynamicLinks) {
      this.adjacency.forEachLink((l) => {
        const a = this.index.get(l.from);
        const b = this.index.get(l.to);
        if (a !== undefined && b !== undefined) pushPair(a, b, linkAttrs(l.kind, l.weight).color);
      });
    }
    this.basePairs = Uint32Array.from(pairs);
    const basePos = new Float32Array(this.basePairs.length * 3);
    this.basePairs.forEach((v, k) => basePos.set(this.pos.subarray(v * 3, v * 3 + 3), k * 3));
    this.baseGeo.setAttribute('position', new THREE.BufferAttribute(basePos, 3));
    this.baseGeo.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(baseColors), 3));
    // Lines add up where they cross: the more there are, the fainter each one, or the middle turns white.
    const opacity = Math.max(0.05, Math.min(0.75, 700 / Math.max(1, this.basePairs.length / 2)));
    const baseMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending });
    this.baseLines = new THREE.LineSegments(this.baseGeo, baseMat);
    this.baseLines.frustumCulled = false;

    const hiMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false });
    this.hiLines = new THREE.LineSegments(this.hiGeo, hiMat);
    this.hiLines.frustumCulled = false;
    this.hiLines.renderOrder = 1;

    this.scene.add(this.depthRings(data.maxDepth, ringGap), this.stars(), this.baseLines, this.hiLines, points);
    this.disposables.push(this.pointGeo, this.pointMat, this.baseGeo, baseMat, this.hiGeo, hiMat);

    // --- events --------------------------------------------------------------
    const listen = <K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      el.addEventListener(type, fn as EventListener);
      this.cleanup.push(() => el.removeEventListener(type, fn as EventListener));
    };
    listen(canvas, 'pointermove', (e) => {
      if (e.buttons) return; // orbiting / panning
      this.pointer = this.local(e);
      this.pickPending = true;
    });
    listen(canvas, 'pointerleave', () => {
      this.pointer = null;
      if (this.hovered) this.setHover(null);
    });
    listen(canvas, 'pointerdown', (e) => {
      this.pressAt = e.button === 0 ? this.local(e) : null;
    });
    listen(canvas, 'pointerup', (e) => {
      const at = this.local(e);
      const press = this.pressAt;
      this.pressAt = null;
      if (!press || e.button !== 0 || Math.hypot(at.x - press.x, at.y - press.y) > 5) return;
      this.project();
      const i = pickNearest(this.sx, this.sy, this.sr, this.sw, at.x, at.y);
      if (i > 0) this.cb.onSelect(this.ids[i]!, e.shiftKey);
      else if (i < 0) this.cb.onSelect(null, false);
    });
    listen(canvas, 'contextmenu', (e) => e.preventDefault());
    listen(this.labelLayer, 'click', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-galaxy]');
      if (el) this.cb.onGalaxy(Number(el.dataset.galaxy));
    });
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);

    this.resize();
    this.readLensColors();
    this.recolor();
    this.syncLines();
    this.placeCamera(...this.homeView());
    this.far = this.computeFar();
    this.raf = requestAnimationFrame(this.loop);
  }

  // ---------------------------------------------------------------------------
  // Scenery

  /** Faint orbit circles on the equator, one per depth shell (the 2D rings). */
  private depthRings(maxDepth: number, ringGap: number): THREE.LineSegments {
    const seg = 128;
    const out: number[] = [];
    for (let d = 1; d <= maxDepth + 1; d++) {
      const r = shellRadius(d, maxDepth + 1, ringGap);
      for (let k = 0; k < seg; k++) {
        const a0 = (k / seg) * Math.PI * 2;
        const a1 = ((k + 1) / seg) * Math.PI * 2;
        out.push(Math.cos(a0) * r, Math.sin(a0) * r, 0, Math.cos(a1) * r, Math.sin(a1) * r, 0);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(out), 3));
    const [r, g, b] = rgb(RING_COLOR);
    const mat = new THREE.LineBasicMaterial({ color: new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace), transparent: true, opacity: 0.9, depthWrite: false });
    this.disposables.push(geo, mat);
    const lines = new THREE.LineSegments(geo, mat);
    lines.frustumCulled = false;
    return lines;
  }

  /** A distant star shell, purely decorative (deterministic so it never flickers between reloads). */
  private stars(): THREE.Points {
    const count = 1800;
    const out = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    let seed = 1234567;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const R = this.extent * 9;
    for (let i = 0; i < count; i++) {
      const u = rand() * 2 - 1;
      const t = rand() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      out.set([R * s * Math.cos(t), R * s * Math.sin(t), R * u], i * 3);
      const l = 0.25 + rand() * 0.45;
      colors.set([l * 0.9, l * 0.95, l * 1.1], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(out, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false });
    this.disposables.push(geo, mat);
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    return pts;
  }

  // ---------------------------------------------------------------------------
  // State -> GPU buffers

  private emphasis(): Set<string> | null {
    return this.path ?? this.hoverSet ?? null;
  }

  /** Re-read the lens colours from the graph (only when the lens or findings change). */
  private readLensColors() {
    for (let i = 1; i < this.ids.length; i++) this.lensTint.set(rgb(this.graph.getNodeAttribute(this.ids[i]!, 'color')), i * 3);
    this.lensTint.set([1, 1, 1], 0);
  }

  /**
   * Colours, sizes and rings for every point, mirroring the 2D view's rules.
   * Bulk typed-array copies plus work proportional to the (small) focus /
   * emphasis / ownership sets, so hovering stays cheap on 100k-snippet universes.
   */
  private recolor() {
    const emph = this.emphasis();
    this.tint.set(this.lensTint);
    this.size.set(this.baseSize);
    this.ring.fill(0);
    const at = (id: string | null) => (id === null ? undefined : this.index.get(id));
    if (emph) {
      const [r, g, b] = rgb(DIM);
      for (let i = 1; i < this.ids.length; i++) {
        this.tint[i * 3] = r;
        this.tint[i * 3 + 1] = g;
        this.tint[i * 3 + 2] = b;
      }
      for (const id of emph) {
        const i = at(id);
        if (i !== undefined) this.tint.set(this.lensTint.subarray(i * 3, i * 3 + 3), i * 3);
      }
    }
    if (this.focus) {
      const keep = new Float32Array(this.size.length);
      for (const id of this.focus) {
        const i = at(id);
        if (i !== undefined) keep[i] = this.size[i]!;
      }
      keep[0] = this.size[0]!;
      this.size.set(keep);
    }
    for (const [id, color] of this.owners) {
      const i = at(id);
      if (i === undefined || this.size[i] === 0) continue;
      this.tint.set(rgb(color), i * 3);
      this.size[i] = this.size[i]! * 1.45;
    }
    for (const id of this.marks.keys()) {
      const i = at(id);
      if (i === undefined || this.size[i] === 0) continue;
      this.size[i] = this.size[i]! * 1.35;
      this.ring[i] = 1;
    }
    const h = at(this.hovered);
    if (h !== undefined && this.size[h]! > 0) this.ring[h] = 1;
    const s = at(this.selected);
    if (s !== undefined && this.size[s]! > 0) {
      this.size[s] = this.size[s]! * 1.6;
      this.ring[s] = 1;
    }
    this.ring[0] = 1;
    for (const name of ['size', 'tint', 'ring']) this.pointGeo.getAttribute(name).needsUpdate = true;
    this.touch();
  }

  /** Base links follow the focus set; highlighted links follow hover / selection / path. */
  private syncLines() {
    const emph = this.emphasis();
    this.baseLines.visible = !emph;
    if (this.focus) {
      const keep: number[] = [];
      for (let k = 0; k < this.basePairs.length; k += 2) {
        const a = this.ids[this.basePairs[k]!]!;
        const b = this.ids[this.basePairs[k + 1]!]!;
        if ((a === ORIGIN || this.focus.has(a)) && this.focus.has(b)) keep.push(k, k + 1);
      }
      this.baseGeo.setIndex(keep);
    } else this.baseGeo.setIndex(null);

    const links: { a: number; b: number; color: string }[] = [];
    const push = (l: LinkRecord, color: string) => {
      const a = this.index.get(l.from);
      const b = this.index.get(l.to);
      if (a !== undefined && b !== undefined) links.push({ a, b, color });
    };
    if (this.pathList) {
      for (let k = 0; k + 1 < this.pathList.length; k++) {
        const l = this.adjacency.between(this.pathList[k]!, this.pathList[k + 1]!);
        if (l) push(l, PATH_COLOR);
      }
    } else {
      if (this.dynamicLinks && this.focus) {
        outer: for (const v of this.focus) {
          for (const l of this.adjacency.incident(v)) {
            if (links.length >= MAX_FOCUS_LINKS) break outer;
            if (l.from === v && this.focus.has(l.to)) push(l, linkAttrs(l.kind, l.weight).color);
          }
        }
      }
      const focal = this.hovered ?? this.selected;
      if (focal) {
        for (const l of this.adjacency.incident(focal, MAX_FOCAL_LINKS)) {
          if (this.focus && (!this.focus.has(l.from) || !this.focus.has(l.to))) continue;
          push(l, l.from === focal ? OUT_COLOR : IN_COLOR);
        }
      }
    }
    const pos = new Float32Array(links.length * 6);
    const col = new Float32Array(links.length * 6);
    links.forEach(({ a, b, color }, k) => {
      pos.set(this.pos.subarray(a * 3, a * 3 + 3), k * 6);
      pos.set(this.pos.subarray(b * 3, b * 3 + 3), k * 6 + 3);
      const c = rgb(color);
      col.set(c, k * 6);
      col.set(c, k * 6 + 3);
    });
    this.hiGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.hiGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.hiGeo.computeBoundingSphere();
    this.touch();
  }

  private touch() {
    this.projected = false;
    this.labelsDirty = true;
    this.dirty = true;
  }

  // ---------------------------------------------------------------------------
  // Frame loop, projection, picking, labels

  private readonly loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop);
    let moved = false;
    if (this.flight) {
      const f = this.flight;
      const t = easeInOutCubic((now - f.start) / f.duration);
      this.camera.position.lerpVectors(f.from[0], f.to[0], t);
      this.controls.target.lerpVectors(f.from[1], f.to[1], t);
      moved = true;
      if (t >= 1) this.endFlight();
    }
    if (this.controls.update()) moved = true;
    if (moved) {
      this.projected = false;
      this.labelsDirty = true;
      this.dirty = true;
      // The scene moved under a still cursor: what it points at may have changed.
      if (this.pointer && !this.pressAt) this.pickPending = true;
      const far = this.computeFar();
      if (far !== this.far) {
        this.far = far;
        this.cb.onCamera();
      }
    }
    if (this.pickPending && this.pointer) {
      this.pickPending = false;
      this.project();
      const i = pickNearest(this.sx, this.sy, this.sr, this.sw, this.pointer.x, this.pointer.y);
      const id = i > 0 ? this.ids[i]! : null;
      if (id !== this.hovered) this.setHover(id);
      this.renderer.domElement.style.cursor = i >= 0 ? 'pointer' : '';
    }
    if (this.labelsDirty) {
      this.labelsDirty = false;
      this.project();
      this.updateLabels();
    }
    if (this.dirty) {
      this.dirty = false;
      this.renderer.render(this.scene, this.camera);
    }
  };

  private local(e: MouseEvent): { x: number; y: number } {
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private viewSize(): { w: number; h: number } {
    return { w: this.container.clientWidth || 1, h: this.container.clientHeight || 1 };
  }

  /** Pixels per world unit at distance 1, in CSS px. */
  private cssScale(): number {
    return this.viewSize().h / (2 * Math.tan(THREE.MathUtils.degToRad(FOV) / 2));
  }

  /** Project every point to CSS-pixel screen space (for picking and labels). */
  private project() {
    if (this.projected) return;
    this.projected = true;
    this.camera.updateMatrixWorld();
    const m = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).elements;
    const { w: W, h: H } = this.viewSize();
    const scale = this.cssScale();
    const near = this.camera.near;
    for (let i = 0; i < this.ids.length; i++) {
      const x = this.pos[i * 3]!;
      const y = this.pos[i * 3 + 1]!;
      const z = this.pos[i * 3 + 2]!;
      const cw = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
      const size = this.size[i]!;
      if (cw <= near || size <= 0) {
        this.sr[i] = 0;
        continue;
      }
      const cx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
      const cy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
      this.sx[i] = ((cx / cw + 1) / 2) * W;
      this.sy[i] = ((1 - cy / cw) / 2) * H;
      this.sw[i] = cw;
      this.sr[i] = Math.min(MAX_PX, Math.max(MIN_PX, (size * scale) / cw)) / 2;
    }
  }

  private projectPoint(x: number, y: number, z: number): { x: number; y: number } | null {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    if (v.z > 1 || v.z < -1) return null;
    const { w, h } = this.viewSize();
    return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h };
  }

  private updateLabels() {
    const { w: W, h: H } = this.viewSize();
    const cands: LabelCandidate[] = [];
    const meta: LabelMeta[] = [];
    const textWidth = (t: string) => Math.min(240, t.length * 6.6 + 12);
    const addNode = (i: number, priority: number, force = false, color?: string, suffix = '') => {
      if (this.sr[i]! <= 0) return;
      const text = (i === 0 ? 'Origin' : this.graph.getNodeAttribute(this.ids[i]!, 'label')) + suffix;
      cands.push({ x: this.sx[i]!, y: this.sy[i]! - this.sr[i]! - 2, width: textWidth(text), height: 16, priority, force });
      meta.push({ kind: 'node', ref: i, text, color });
    };
    const emph = this.emphasis();
    addNode(0, 1000);
    if (this.selected) addNode(this.index.get(this.selected)!, 950, true);
    if (this.hovered) addNode(this.index.get(this.hovered)!, 900, true);
    for (const [id, color] of this.owners) {
      const i = this.index.get(id);
      if (i !== undefined) addNode(i, 700, false, color);
    }
    for (const [id, m] of this.marks) {
      const i = this.index.get(id);
      if (i !== undefined) addNode(i, 880, true, m.color, `  ◂ ${m.names}`);
    }
    if (emph) {
      let count = 0;
      for (const id of emph) {
        const i = this.index.get(id);
        if (i !== undefined && ++count <= 60) addNode(i, 500);
      }
    }
    if (this.far) {
      for (const g of this.galaxies) {
        const p = this.projectPoint(g.x, g.y, g.z);
        if (!p) continue;
        cands.push({ x: p.x, y: p.y, width: textWidth(g.label) + 30, height: 18, priority: 400 + Math.min(99, g.size / 10) });
        meta.push({ kind: 'galaxy', ref: g.id, text: `${g.label} · ${g.size}`, color: categorical(g.id) });
      }
    } else if (!emph) {
      const visible: number[] = [];
      for (let i = 1; i < this.ids.length; i++) {
        const r = this.sr[i]!;
        if (r >= LABEL_MIN_RADIUS && this.sx[i]! >= 0 && this.sx[i]! <= W && this.sy[i]! >= 0 && this.sy[i]! <= H) visible.push(i);
      }
      visible.sort((a, b) => this.sr[b]! - this.sr[a]!);
      for (const i of visible.slice(0, MAX_LABEL_CANDIDATES)) addNode(i, this.sr[i]!);
    }

    const chosen = placeLabels(cands, W, H);
    while (this.labelPool.length < chosen.length) {
      const el = document.createElement('span');
      this.labelLayer.appendChild(el);
      this.labelPool.push(el);
    }
    chosen.forEach((ci, k) => {
      const el = this.labelPool[k]!;
      const c = cands[ci]!;
      const m = meta[ci]!;
      if (el.textContent !== m.text) el.textContent = m.text;
      el.className = m.kind === 'galaxy' ? 'u3d-label u3d-galaxy' : `u3d-label${m.ref === 0 ? ' u3d-origin' : ''}`;
      if (m.kind === 'galaxy') el.dataset.galaxy = String(m.ref);
      else delete el.dataset.galaxy;
      el.style.color = m.color && m.kind === 'node' ? m.color : '';
      el.style.setProperty('--dot', m.color ?? 'transparent');
      el.style.transform = `translate(${Math.round(c.x)}px, ${Math.round(c.y)}px) translate(-50%, -100%)`;
      el.style.display = '';
    });
    for (let k = chosen.length; k < this.labelPool.length; k++) this.labelPool[k]!.style.display = 'none';
  }

  private setHover(id: string | null) {
    this.hovered = id;
    this.hoverSet = id ? new Set([id, ...this.adjacency.neighbors(id)]) : null;
    this.recolor();
    this.syncLines();
  }

  private resize() {
    const { w, h } = this.viewSize();
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.pointMat.uniforms.scale!.value = this.cssScale() * this.renderer.getPixelRatio();
    this.pointMat.uniforms.minPx!.value = MIN_PX * this.renderer.getPixelRatio();
    this.pointMat.uniforms.maxPx!.value = MAX_PX * this.renderer.getPixelRatio();
    this.touch();
  }

  private computeFar(): boolean {
    return this.camera.position.distanceTo(this.controls.target) > this.extent * 1.3;
  }

  // ---------------------------------------------------------------------------
  // Camera

  /** The whole universe, centred on the Origin, seen from 40 degrees above the equator. */
  private homeView(): [THREE.Vector3, THREE.Vector3] {
    const target = new THREE.Vector3(0, 0, 0);
    const dist = (this.extent / Math.sin(THREE.MathUtils.degToRad(FOV) / 2)) * 1.02;
    const dir = new THREE.Vector3(0, -Math.cos(THREE.MathUtils.degToRad(40)), Math.sin(THREE.MathUtils.degToRad(40)));
    return [target.clone().addScaledVector(dir, dist), target];
  }

  private placeCamera(position: THREE.Vector3, target: THREE.Vector3) {
    this.camera.position.copy(position);
    this.controls.target.copy(target);
    this.controls.update();
    this.touch();
  }

  private fly(position: THREE.Vector3, target: THREE.Vector3, duration: number): Promise<void> {
    this.endFlight();
    return new Promise((resolve) => {
      this.flight = {
        from: [this.camera.position.clone(), this.controls.target.clone()],
        to: [position, target],
        start: performance.now(),
        duration,
        resolve,
      };
    });
  }

  private endFlight() {
    const f = this.flight;
    this.flight = null;
    f?.resolve();
  }

  /** Fly so `target` is centred at `distance`, keeping the current viewing direction. */
  private flyAt(target: THREE.Vector3, distance: number, duration: number): Promise<void> {
    const dir = this.camera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(0, -0.77, 0.64);
    dir.normalize();
    return this.fly(target.clone().addScaledVector(dir, distance), target, duration);
  }

  flyTo(id: string): Promise<void> {
    const i = this.index.get(id);
    if (i === undefined) return Promise.resolve();
    const p = new THREE.Vector3(this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]);
    const current = this.camera.position.distanceTo(this.controls.target);
    return this.flyAt(p, Math.min(current, 340), 650);
  }

  flyToGalaxy(id: number): Promise<void> {
    const g = this.galaxies.find((x) => x.id === id);
    if (!g) return Promise.resolve();
    return this.flyAt(new THREE.Vector3(g.x, g.y, g.z), Math.max(280, g.radius * 3.2), 500);
  }

  /** A point of the 2D map: the same spot on the equator plane. */
  flyToPoint(x: number, y: number): Promise<void> {
    const current = this.camera.position.distanceTo(this.controls.target);
    return this.flyAt(new THREE.Vector3(x, y, 0), current, 400);
  }

  resetView(): Promise<void> {
    const [p, t] = this.homeView();
    return this.fly(p, t, 500);
  }

  get zoomedOut(): boolean {
    return this.far;
  }

  viewportBounds(): null {
    return null;
  }

  getCameraState(): unknown {
    return { p: this.camera.position.toArray(), t: this.controls.target.toArray() };
  }

  setCameraState(state: unknown) {
    const s = state as { p?: unknown; t?: unknown } | null;
    const vec = (v: unknown) =>
      Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? new THREE.Vector3(...(v as [number, number, number])) : null;
    const p = vec(s?.p);
    const t = vec(s?.t);
    if (p && t) {
      this.placeCamera(p, t);
      this.far = this.computeFar();
    }
  }

  // ---------------------------------------------------------------------------
  // UniverseViewport

  setSelected(id: string | null) {
    this.selected = id && this.index.has(id) ? id : null;
    this.recolor();
    this.syncLines();
  }

  setFocus(nodes: Set<string> | null) {
    this.focus = nodes;
    this.recolor();
    this.syncLines();
  }

  setPath(path: string[] | null) {
    this.path = path ? new Set(path) : null;
    this.pathList = path;
    this.recolor();
    this.syncLines();
  }

  setPresence(marks: Map<string, TeamMark>) {
    this.marks = marks;
    this.recolor();
  }

  setOwnership(owners: Map<string, string>) {
    this.owners = owners;
    this.recolor();
  }

  refresh() {
    this.readLensColors();
    this.recolor();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.endFlight();
    this.resizeObserver.disconnect();
    for (const fn of this.cleanup) fn();
    this.controls.dispose();
    for (const d of this.disposables) d.dispose();
    this.renderer.dispose();
    // Browsers cap live WebGL contexts; release this one now rather than at GC.
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.labelLayer.remove();
  }
}
