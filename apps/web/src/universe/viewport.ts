/** What the universe view needs from a renderer, implemented by both the 2D (Sigma) and 3D (three.js) views. */

export type ViewMode = '2d' | '3d';

export interface RendererCallbacks {
  onSelect(id: string | null, additive: boolean): void;
  onGalaxy(id: number): void;
  onPin(id: string, x: number, y: number): void;
  /** Alt+drag: the snippet was dropped at (x, y) to propose moving it (the node snaps back). */
  onRefactor(id: string, x: number, y: number): void;
  onCamera(): void;
}

export interface TeamMark {
  color: string;
  names: string;
}

export interface ViewportBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** graph y grows towards the top of the screen */
  yUp: boolean;
}

export interface UniverseViewport {
  readonly mode: ViewMode;
  /** Zoomed out to the galaxy overview. */
  readonly zoomedOut: boolean;
  setSelected(id: string | null): void;
  setFocus(nodes: Set<string> | null): void;
  setPath(path: string[] | null): void;
  setOwnership(owners: Map<string, string>): void;
  /** Teammates' selected snippets: snippet id -> their colour and names. */
  setPresence(marks: Map<string, TeamMark>): void;
  /** Node attributes (lens colours) changed. */
  refresh(): void;
  flyTo(id: string): Promise<void>;
  flyToGalaxy(id: number): Promise<void>;
  /** Centre on a point of the 2D layout (minimap clicks). */
  flyToPoint(x: number, y: number): Promise<void>;
  resetView(): Promise<void>;
  /** The visible part of the 2D layout, or null when that has no meaning (3D). */
  viewportBounds(): ViewportBounds | null;
  getCameraState(): unknown;
  setCameraState(state: unknown): void;
  destroy(): void;
}
