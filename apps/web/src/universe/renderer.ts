import type Graph from 'graphology';
import Sigma from 'sigma';
import type { Adjacency, LinkRecord } from './adjacency';
import { DIM, galaxyKey, linkAttrs, mix, type BuiltUniverse, type EdgeAttrs, type NodeAttrs } from './model';
import { placeLabels } from './space';
import type { RendererCallbacks, TeamMark, UniverseViewport, ViewportBounds } from './viewport';

/** Above this camera ratio (zoomed out), large universes collapse into galaxies. */
const FAR_RATIO = 0.55;
/** Universes smaller than this never collapse. */
const LOD_MIN_NODES = 600;
/** Everything, with room for the toolbar above and the legend below. */
const HOME = { x: 0.5, y: 0.475, ratio: 1.12, angle: 0 };
const LABEL = '#d5d9e4';
const LABEL_DIM = '#5a6275';
/** The app's typeface (loaded before the map is drawn, see UniverseView). */
export const LABEL_FONT = "'Atkinson Hyperlegible Next Variable', sans-serif";
/** Caps for links drawn on demand in large universes. */
const MAX_FOCAL_LINKS = 3000;
const MAX_FOCUS_LINKS = 20_000;
const MAX_NAMED_NEIGHBOURS = 14;

export type { RendererCallbacks } from './viewport';

/**
 * Owns the Sigma instance and all visual state (selection, hover, focus, path,
 * level of detail). React only calls the setters; rendering never goes through
 * React state, which keeps 10k+ node graphs smooth.
 */
export class UniverseRenderer implements UniverseViewport {
  readonly mode = '2d' as const;
  readonly sigma: Sigma<NodeAttrs, EdgeAttrs>;
  private graph: Graph<NodeAttrs, EdgeAttrs>;
  private readonly adjacency: Adjacency;
  /** Large universe: snippet links are added only where they matter right now. */
  private readonly dynamicLinks: boolean;
  private readonly drawn = new Set<string>();
  private selected: string | null = null;
  /** What the selected snippet is linked to, named on the map when there are few enough to read. */
  private near: Set<string> | null = null;
  private nearNamed = new Set<string>();
  private hovered: string | null = null;
  private hoverSet: Set<string> | null = null;
  private focus: Set<string> | null = null;
  private path: Set<string> | null = null;
  private pathEdges: Set<string> | null = null;
  private pathList: string[] | null = null;
  private far = false;
  /** snippet id -> colour of the agent pane touching/claiming it */
  private owners: Map<string, string> = new Map();
  /** Teammates' selections (presence). */
  private marks: Map<string, TeamMark> = new Map();
  /** Galaxies by size, largest first, and the ones whose name fits in the overview without covering a larger one's. */
  private readonly galaxies: string[] = [];
  private named = new Set<string>();
  private lod: boolean;
  /** How strongly ordinary links are drawn: with thousands on screen they must recede, or they hide the code. */
  private readonly linkStrength: number;
  private readonly resizeObserver: ResizeObserver;

  constructor(container: HTMLElement, built: BuiltUniverse, private readonly cb: RendererCallbacks) {
    const graph = built.graph;
    this.graph = graph;
    this.adjacency = built.adjacency;
    this.dynamicLinks = built.dynamicLinks;
    this.lod = graph.order > LOD_MIN_NODES;
    this.linkStrength = Math.max(0.22, Math.min(1, 1100 / Math.max(1, graph.size)));
    graph.forEachNode((k, a) => {
      if (a.type === 'galaxy') this.galaxies.push(k);
    });
    this.galaxies.sort((a, b) => graph.getNodeAttribute(b, 'size') - graph.getNodeAttribute(a, 'size'));
    this.sigma = new Sigma<NodeAttrs, EdgeAttrs>(graph, container, {
      settings: {
        enableNodeDrag: true,
        hideEdgesOnMove: graph.size > 20_000,
        labelDensity: 0.6,
        labelRenderedSizeThreshold: 7,
        minCameraRatio: 0.005,
        maxCameraRatio: 4,
        getDraggedNodes: (node: string) => (graph.getNodeAttribute(node, 'type') === 'snippet' ? [node] : []),
      },
      nodeReducer: (key, _data, attrs) => this.reduceNode(key, attrs),
      edgeReducer: (key, _data, attrs) => this.reduceEdge(key, attrs),
    });
    this.sigma.getCamera().setState(HOME);
    this.far = this.computeFar();
    this.placeNames();
    this.sigma.on('resize', () => this.placeNames());
    // Sigma only watches the window; panels next to the map change its size too.
    this.resizeObserver = new ResizeObserver(() => {
      if (container.clientWidth > 0 && container.clientHeight > 0) this.sigma.resize().scheduleRefresh(); // resizing clears the canvas
    });
    this.resizeObserver.observe(container);

    this.sigma.on('clickNode', ({ node, event }) => {
      const type = this.graph.getNodeAttribute(node, 'type');
      if (type === 'galaxy') this.cb.onGalaxy(this.graph.getNodeAttribute(node, 'galaxy')!);
      else if (type === 'snippet') this.cb.onSelect(node, Boolean(event.original.shiftKey));
    });
    this.sigma.on('clickStage', () => this.cb.onSelect(null, false));
    this.sigma.on('enterNode', ({ node }) => this.setHover(node));
    this.sigma.on('leaveNode', () => this.setHover(null));
    let dragOrigin: { x: number; y: number } | null = null;
    this.sigma.on('nodeDragStart', ({ node }) => {
      const a = this.graph.getNodeAttributes(node);
      dragOrigin = { x: a.x, y: a.y };
    });
    this.sigma.on('nodeDragEnd', ({ node, event }) => {
      const a = this.graph.getNodeAttributes(node);
      if (a.type !== 'snippet') return;
      const original = (event as { original?: MouseEvent } | undefined)?.original;
      if (original?.altKey && dragOrigin) {
        // A move proposal, not a re-arrangement: put the node back where it was.
        const drop = { x: a.x, y: a.y };
        this.graph.mergeNodeAttributes(node, dragOrigin);
        this.cb.onRefactor(node, drop.x, drop.y);
      } else this.cb.onPin(node, a.x, a.y);
      dragOrigin = null;
    });
    this.sigma.getCamera().on('updated', () => {
      const far = this.computeFar();
      if (far !== this.far) {
        this.far = far;
        this.sigma.refresh();
      }
      this.placeNames();
      this.cb.onCamera();
    });
  }

  private computeFar(): boolean {
    return this.lod && this.sigma.getCamera().ratio > FAR_RATIO;
  }

  /** Pick the galaxy names to show for the current view, and redraw the ones that changed. */
  private placeNames(): void {
    const box = this.sigma.getContainer();
    if (!this.far) {
      if (!this.near) return;
      // The open snippet's own name first, then its neighbours'.
      const keys = [this.selected!, ...this.near];
      const boxes = keys.map((key, i) => {
        const a = this.graph.getNodeAttributes(key);
        const p = this.sigma.graphToViewport(a);
        const width = a.label.length * 6.5 + 8;
        return { x: p.x + this.sigma.scaleSize(a.size) + width / 2, y: p.y + 8, width, height: 16, priority: -i };
      });
      const next = new Set(placeLabels(boxes, box.clientWidth, box.clientHeight, MAX_NAMED_NEIGHBOURS).map((i) => keys[i]!));
      const changed = keys.filter((k) => next.has(k) !== this.nearNamed.has(k));
      this.nearNamed = next;
      this.repaint(changed);
      return;
    }
    const candidates = this.galaxies.map((key, i) => {
      const a = this.graph.getNodeAttributes(key);
      const p = this.sigma.graphToViewport(a);
      const width = a.label.length * 7 + 8;
      // Names are drawn to the right of their galaxy.
      return { x: p.x + this.sigma.scaleSize(a.size) + width / 2, y: p.y + 9, width, height: 18, priority: -i };
    });
    const next = new Set(placeLabels(candidates, box.clientWidth, box.clientHeight, 40).map((i) => this.galaxies[i]!));
    const changed = this.galaxies.filter((k) => next.has(k) !== this.named.has(k));
    this.named = next;
    this.repaint(changed);
  }

  /** Redraw only these nodes. */
  private repaint(nodes: string[]): void {
    if (!nodes.length) return;
    try {
      this.sigma.refresh({ partialGraph: { nodes }, skipIndexation: true });
    } catch {
      // Between a full refresh and the frame that draws it, Sigma has no single nodes to repaint. Draw everything then.
      this.sigma.scheduleRefresh();
    }
  }

  get zoomedOut(): boolean {
    return this.far;
  }

  private emphasis(): Set<string> | null {
    return this.path ?? this.hoverSet ?? null;
  }

  private reduceNode(key: string, attrs: NodeAttrs) {
    const out: Record<string, unknown> = { labelColor: LABEL, labelFont: LABEL_FONT };
    if (attrs.type === 'origin') {
      out.labelVisibility = 'visible';
      out.zIndex = 3;
      return out;
    }
    if (attrs.type === 'galaxy') {
      if (!this.far) out.visibility = 'hidden';
      else {
        out.labelVisibility = this.named.has(key) ? 'visible' : 'hidden';
        out.opacity = 0.85;
      }
      return out;
    }
    if (this.far) {
      out.visibility = 'hidden';
      return out;
    }
    if (this.focus && !this.focus.has(key)) {
      out.visibility = 'hidden';
      return out;
    }
    const emph = this.emphasis();
    if (emph && !emph.has(key)) {
      out.color = DIM;
      out.labelVisibility = 'hidden';
      out.labelColor = LABEL_DIM;
      out.zIndex = 0;
    } else if (emph) {
      out.zIndex = 2;
      out.labelVisibility = 'visible';
    }
    const owner = this.owners.get(key);
    if (owner) {
      out.color = owner;
      out.size = attrs.size * 1.45;
      out.zIndex = Math.max(Number(out.zIndex ?? 0), 3);
      out.labelVisibility = 'visible';
      out.labelColor = owner;
    }
    const mark = this.marks.get(key);
    if (mark) {
      out.highlighted = true;
      out.size = Math.max(Number(out.size ?? attrs.size), attrs.size * 1.35);
      out.label = `${attrs.label}  ◂ ${mark.names}`;
      out.labelVisibility = 'visible';
      out.labelColor = mark.color;
      out.zIndex = Math.max(Number(out.zIndex ?? 0), 3);
    }
    if (this.near?.has(key)) out.labelVisibility = this.nearNamed.has(key) ? 'visible' : 'hidden';
    if (key === this.selected) {
      out.highlighted = true;
      out.size = attrs.size * 1.6;
      out.labelVisibility = 'visible';
      out.zIndex = 4;
    }
    return out;
  }

  private reduceEdge(key: string, attrs: EdgeAttrs) {
    const out: Record<string, unknown> = {};
    if (attrs.overview !== this.far) {
      out.visibility = 'hidden';
      return out;
    }
    if (this.far) return out;
    const [s, t] = this.graph.extremities(key);
    if (this.focus && (!this.focus.has(s) || !this.focus.has(t))) {
      out.visibility = 'hidden';
      return out;
    }
    if (this.pathEdges) {
      if (this.pathEdges.has(key)) {
        out.color = '#ffd27a';
        out.size = 2.5;
        out.zIndex = 3;
      } else out.visibility = 'hidden';
      return out;
    }
    const focal = this.hovered ?? this.selected;
    if (focal && (s === focal || t === focal)) {
      out.color = s === focal ? '#7cb0ff' : '#d0a5ee'; // outgoing blue, incoming violet
      out.size = Math.max(1.2, attrs.size * 1.5);
      out.zIndex = 2;
    } else if (this.hoverSet) {
      out.visibility = 'hidden';
    } else if (!this.dynamicLinks) {
      // With a snippet open, its own links are the subject.
      out.color = mix('#0c0e13', attrs.color, this.linkStrength * (focal ? 0.5 : 1));
    }
    return out;
  }

  private setHover(node: string | null) {
    if (node && this.graph.getNodeAttribute(node, 'type') !== 'snippet') node = null;
    this.hovered = node;
    this.hoverSet = node ? new Set([node, ...this.adjacency.neighbors(node)]) : null;
    this.syncLinks();
    this.sigma.refresh({ skipIndexation: true });
  }

  setSelected(id: string | null) {
    this.selected = id && this.graph.hasNode(id) ? id : null;
    const near = this.selected ? this.adjacency.neighbors(this.selected) : [];
    const list = [...near];
    this.near = list.length > 0 && list.length <= MAX_NAMED_NEIGHBOURS ? new Set(list) : null;
    this.nearNamed.clear();
    this.syncLinks();
    this.sigma.refresh({ skipIndexation: true });
    this.placeNames();
  }

  setPresence(marks: Map<string, TeamMark>) {
    this.marks = marks;
    this.sigma.refresh({ skipIndexation: true });
  }

  setOwnership(owners: Map<string, string>) {
    this.owners = owners;
    this.sigma.refresh({ skipIndexation: true });
  }

  setFocus(nodes: Set<string> | null) {
    this.focus = nodes;
    this.syncLinks();
    this.sigma.refresh({ skipIndexation: true });
  }

  setPath(path: string[] | null) {
    if (!path) {
      this.path = null;
      this.pathEdges = null;
      this.pathList = null;
      this.syncLinks();
    } else {
      this.path = new Set(path);
      this.pathEdges = new Set();
      this.pathList = path;
      this.syncLinks();
      for (let i = 0; i + 1 < path.length; i++) {
        const a = path[i]!;
        const b = path[i + 1]!;
        const e = this.graph.edge(a, b) ?? this.graph.edge(b, a);
        if (e) this.pathEdges.add(e);
      }
    }
    this.sigma.refresh({ skipIndexation: true });
  }

  /**
   * Large universes: make the render graph hold exactly the links worth drawing now
   * (around the hovered/selected snippet, inside the focus set, along a traced path).
   */
  private syncLinks() {
    if (!this.dynamicLinks) return;
    const want = new Map<string, LinkRecord>();
    const add = (l: LinkRecord) => want.set(`d:${l.from}>${l.to}`, l);
    for (const focal of new Set([this.hovered, this.selected])) {
      if (focal) this.adjacency.incident(focal, MAX_FOCAL_LINKS).forEach(add);
    }
    if (this.focus) {
      outer: for (const v of this.focus) {
        for (const l of this.adjacency.incident(v)) {
          if (want.size >= MAX_FOCUS_LINKS) break outer;
          if (this.focus.has(l.from) && this.focus.has(l.to)) add(l);
        }
      }
    }
    if (this.pathList) {
      for (let i = 0; i + 1 < this.pathList.length; i++) {
        const l = this.adjacency.between(this.pathList[i]!, this.pathList[i + 1]!);
        if (l) add(l);
      }
    }
    for (const key of [...this.drawn]) {
      if (!want.has(key)) {
        if (this.graph.hasEdge(key)) this.graph.dropEdge(key);
        this.drawn.delete(key);
      }
    }
    for (const [key, l] of want) {
      if (this.drawn.has(key) || this.graph.hasEdge(l.from, l.to)) continue;
      this.graph.addEdgeWithKey(key, l.from, l.to, linkAttrs(l.kind, l.weight));
      this.drawn.add(key);
    }
  }

  /** Smoothly centre the camera on a node (graph coordinates are converted to camera space). */
  flyTo(id: string, ratio = 0.18): Promise<void> {
    if (!this.graph.hasNode(id)) return Promise.resolve();
    const { x, y } = this.graph.getNodeAttributes(id);
    const target = this.sigma.graphToFramedGraph({ x, y });
    // Zooming in far enough also leaves the galaxy overview.
    return this.sigma.getCamera().animate({ ...target, ratio: Math.min(ratio, this.lod ? FAR_RATIO * 0.6 : ratio) }, { duration: 650 });
  }

  flyToGalaxy(id: number): Promise<void> {
    const key = galaxyKey(id);
    if (!this.graph.hasNode(key)) return Promise.resolve();
    const { x, y } = this.graph.getNodeAttributes(key);
    return this.flyToPoint(x, y, 0.25);
  }

  flyToPoint(x: number, y: number, ratio?: number): Promise<void> {
    const target = this.sigma.graphToFramedGraph({ x, y });
    const cam = this.sigma.getCamera();
    return cam.animate({ ...target, ratio: ratio ?? cam.ratio }, { duration: 400 });
  }

  resetView(): Promise<void> {
    return this.sigma.getCamera().animate(HOME, { duration: 500 });
  }

  /** Current viewport in graph coordinates (for the minimap). */
  viewportBounds(): ViewportBounds {
    const { width, height } = this.sigma.getDimensions();
    const a = this.sigma.viewportToGraph({ x: 0, y: 0 });
    const b = this.sigma.viewportToGraph({ x: width, y: height });
    // yUp: graph y grows towards the top of the screen
    return { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y), yUp: a.y > b.y };
  }

  refresh() {
    this.sigma.refresh();
  }

  getCameraState(): unknown {
    return this.sigma.getCamera().getState();
  }

  setCameraState(state: unknown) {
    const s = state as { x?: unknown; y?: unknown; ratio?: unknown; angle?: unknown } | null;
    if (s && typeof s.x === 'number' && typeof s.y === 'number' && typeof s.ratio === 'number') {
      this.sigma.getCamera().setState({ x: s.x, y: s.y, ratio: s.ratio, angle: typeof s.angle === 'number' ? s.angle : 0 });
    }
  }

  destroy() {
    this.resizeObserver.disconnect();
    this.sigma.kill();
    // The render graph outlives this renderer (the 3D view reuses it): take back the links we added.
    for (const key of this.drawn) if (this.graph.hasEdge(key)) this.graph.dropEdge(key);
    this.drawn.clear();
  }
}
