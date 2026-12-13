import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type Graph from 'graphology';
import type { UniverseGraph } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { Inspector } from './Inspector';
import { Minimap } from './Minimap';
import type { Adjacency } from './adjacency';
import { LENSES, applyFindings, applyLens, buildGraph, categorical, galaxyName, languageColours, ramp, type EdgeAttrs, type Lens, type NodeAttrs } from './model';
import { RefactorDialog, type RefactorProposal } from './RefactorDialog';
import { LABEL_FONT, UniverseRenderer } from './renderer';
import type { UniverseRenderer3D } from './renderer3d';
import type { UniverseViewport, ViewMode } from './viewport';
import { setSnippetDrag, useAgents } from '../agents/store';
import { useTeam } from '../team/store';
import type { TeamMark } from './viewport';
import { ViewSwitch, type UniverseMode } from './ViewSwitch';
import { loadUniverse } from '../lib/universe';
import { Icon } from '../ui/Icon';
import { Splitter, usePanelWidth } from '../ui/Splitter';

const MAX_CRUMBS = 10;
const LEGEND_KEY = 'cic.universe.legend';
const MIN_INSPECTOR = 340;
const MIN_MAP = 300;

export function UniverseView({ projectId, mode, onView }: { projectId: string; mode: ViewMode; onView: (v: UniverseMode) => void }) {
  const version = useApp((s) => s.indexStatus[projectId]?.stats?.indexedAt ?? 0);
  const indexing = useApp((s) => s.indexStatus[projectId]?.state === 'indexing');
  const [data, setData] = useState<UniverseGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lens, setLens] = useState<Lens>('galaxy');
  const [selected, setSelected] = useState<string | null>(() => useApp.getState().snippet);
  const [crumbs, setCrumbs] = useState<string[]>(() => (selected ? [selected] : []));
  const [focusHops, setFocusHops] = useState<number | null>(null);
  const [path, setPath] = useState<{ ids: string[] | null; from: string; to: string } | null>(null);
  const [refactor, setRefactor] = useState<RefactorProposal | null>(null);
  const [tick, setTick] = useState(0);
  const [viewError, setViewError] = useState<string | null>(null);
  /** The 3D renderer is large, so it is only fetched when someone switches to 3D. */
  const [renderer3d, setRenderer3d] = useState<{ create: typeof UniverseRenderer3D } | null>(null);
  useEffect(() => {
    if (mode !== '3d' || renderer3d) return;
    import('./renderer3d').then(
      (m) => setRenderer3d({ create: m.UniverseRenderer3D }),
      (e) => {
        setViewError(`3D view unavailable: ${message(e)}`);
        onView('2d');
      },
    );
  }, [mode, renderer3d, onView]);
  const root = useRef<HTMLDivElement>(null);
  const defaultInspector = () => Math.max(MIN_INSPECTOR, Math.min(540, (root.current?.clientWidth ?? 1000) * 0.48));
  const [inspectorWidth, setInspectorWidth] = usePanelWidth('cic.inspector.width', defaultInspector);
  const container = useRef<HTMLDivElement>(null);
  const renderer = useRef<UniverseViewport | null>(null);
  /** Last camera per mode, so switching 2D <-> 3D or reloading data keeps your place. */
  const cameras = useRef<Partial<Record<ViewMode, unknown>>>({});
  const graph = useRef<Graph<NodeAttrs, EdgeAttrs> | null>(null);
  const adjacency = useRef<Adjacency | null>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const lensRef = useRef(lens);
  lensRef.current = lens;
  const flyOnLoad = useRef(Boolean(selected));

  // Load the universe; reload when the index version changes.
  useEffect(() => {
    let cancelled = false;
    // The map draws its names in the app's typeface, so that has to be there first (or fail: then a fallback is fine).
    const font = document.fonts.load(`13px ${LABEL_FONT}`).catch(() => []);
    Promise.all([loadUniverse(projectId), font]).then(
      ([g]) => !cancelled && (setData(g), setError(null)),
      (e) => !cancelled && setError(message(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, version]);

  const nodeName = useCallback(
    (id: string) => graph.current?.hasNode(id) ? graph.current.getNodeAttribute(id, 'label') : id,
    [],
  );

  const select = useCallback((id: string | null, opts: { fly?: boolean } = {}) => {
    setSelected(id);
    setPath(null);
    if (id) {
      setCrumbs((c) => [...c.filter((x) => x !== id), id].slice(-MAX_CRUMBS));
      if (opts.fly) void renderer.current?.flyTo(id);
    } else {
      setFocusHops(null);
    }
    useApp.getState().setSnippet(id);
  }, []);

  // The render graph and link index depend only on the data, so switching 2D <-> 3D reuses them.
  const built = useMemo(() => (data ? buildGraph(data, lensRef.current) : null), [data]);

  // (Re)create the renderer whenever the data or view mode changes, keeping the camera.
  useEffect(() => {
    if (!data || data.nodes.length === 0 || !built || !container.current || (mode === '3d' && !renderer3d)) return;
    const g = built.graph;
    adjacency.current = built.adjacency;
    if (renderer.current) cameras.current[renderer.current.mode] = renderer.current.getCameraState();
    renderer.current?.destroy();
    renderer.current = null;
    graph.current = g;
    const callbacks = {
      onSelect: (id: string | null, additive: boolean) => {
        const current = selectedRef.current;
        if (additive && id && current && id !== current) {
          setPath({ ids: built.adjacency.shortestPath(current, id), from: current, to: id });
        } else select(id);
      },
      onGalaxy: (gid: number) => void renderer.current?.flyToGalaxy(gid),
      onPin: (id: string, x: number, y: number) => {
        void connection.request('graph.pin', { projectId, positions: [{ id, x, y }] }).catch(() => undefined);
      },
      onRefactor: (id: string, x: number, y: number) => {
        const node = data.nodes.find((n) => n.id === id);
        if (!node || data.galaxies.length < 2) return;
        const target = data.galaxies
          .map((g) => ({ g, d: Math.hypot(g.x - x, g.y - y) }))
          .sort((a, b) => a.d - b.d)[0]!.g;
        if (target.id === node.galaxy) return;
        setRefactor({ node, galaxy: target, members: data.nodes.filter((n) => n.galaxy === target.id) });
      },
      onCamera: () => setTick((t) => t + 1),
    };
    let r: UniverseViewport;
    try {
      r = mode === '3d' ? new renderer3d!.create(container.current, built, data, callbacks) : new UniverseRenderer(container.current, built, callbacks);
      if (mode === '3d') setViewError(null);
    } catch (e) {
      // Most likely no WebGL for three.js (e.g. GPU blocklisted): fall back to 2D rather than a blank screen.
      container.current.replaceChildren();
      if (mode === '3d') {
        setViewError(`3D view unavailable: ${message(e)}`);
        onView('2d');
      } else setError(message(e));
      return;
    }
    renderer.current = r;
    // Debug/test handle (read-only use): lets automated UI tests find node screen positions.
    (window as unknown as { __cicUniverse?: UniverseViewport }).__cicUniverse = r;
    const camera = cameras.current[mode];
    if (camera) r.setCameraState(camera);
    const sel = selectedRef.current;
    if (sel && g.hasNode(sel)) {
      r.setSelected(sel);
      if (flyOnLoad.current) {
        flyOnLoad.current = false;
        void r.flyTo(sel);
      }
    } else if (sel) select(null);
    setTick((t) => t + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, mode, renderer3d]);

  useEffect(() => () => renderer.current?.destroy(), []);

  // Push UI state into the renderer.
  useEffect(() => renderer.current?.setSelected(selected), [selected, data, mode]);
  useEffect(() => {
    const adj = adjacency.current;
    renderer.current?.setFocus(selected && focusHops && adj ? adj.neighbourhood(selected, focusHops) : null);
  }, [selected, focusHops, data, mode]);
  useEffect(() => renderer.current?.setPath(path?.ids ?? null), [path, data, mode]);

  // Presence: tell teammates what I'm looking at, and show what they're looking at.
  useEffect(() => {
    useTeam.getState().setMySnippet(selected);
  }, [selected]);
  useEffect(() => () => useTeam.getState().setMySnippet(null), []);
  // Asked for from elsewhere: the palette, a task, a report, or following a teammate.
  const goTo = useApp((s) => s.goTo);
  useEffect(() => {
    if (!goTo || !data) return;
    useApp.setState({ goTo: null });
    if (graph.current?.hasNode(goTo)) select(goTo, { fly: true });
    else if (data.nodes.length) useApp.getState().setError('That snippet is no longer in the code: it was removed or renamed.');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goTo, data]);
  const presence = useTeam((s) => s.presence);
  const meId = useTeam((s) => s.me?.id);
  useEffect(() => {
    const marks = new Map<string, TeamMark>();
    for (const p of presence) {
      if (p.userId === meId || p.projectId !== projectId || !p.snippetId) continue;
      const m = marks.get(p.snippetId);
      marks.set(p.snippetId, m ? { color: m.color, names: `${m.names}, ${p.name}` } : { color: p.color, names: p.name });
    }
    renderer.current?.setPresence(marks);
  }, [presence, meId, projectId, data, mode]);

  // Ownership glow: snippets agents are touching or have claimed take the pane's colour.
  const activity = useAgents((s) => s.activity);
  const agentPanes = useAgents((s) => s.panes);
  useEffect(() => {
    const owners = new Map<string, string>();
    for (const a of Object.values(activity)) {
      const pane = agentPanes.find((p) => p.id === a.paneId && p.status === 'running');
      if (!pane) continue;
      for (const id of [...a.claimed, ...a.touched]) owners.set(id, pane.color);
    }
    renderer.current?.setOwnership(owners);
  }, [activity, agentPanes, data, mode]);
  // Findings lens: worst verifier/reviewer finding per snippet, plus failing-check locations.
  const reports = useAgents((s) => s.reports);
  const runs = useAgents((s) => s.runs);
  const worst = useMemo(() => {
    const rank: Record<string, number> = { check: -1, blocker: 0, major: 1, minor: 2, info: 3 };
    const m = new Map<string, string>();
    const put = (id: string | null, sev: string) => {
      if (!id) return;
      const cur = m.get(id);
      if (!cur || rank[sev]! < rank[cur]!) m.set(id, sev);
    };
    for (const r of reports) for (const f of r.findings) put(f.snippetId, f.severity);
    for (const run of Object.values(runs)) {
      if (run.status !== 'failed') continue;
      for (const res of run.results) for (const l of res.locations) put(l.snippetId, 'check');
    }
    return m;
  }, [reports, runs]);
  useEffect(() => {
    if (!graph.current || !data) return;
    applyLens(graph.current, data, lens);
    if (lens === 'findings') applyFindings(graph.current, worst);
    renderer.current?.refresh();
  }, [lens, data, worst, mode]);

  // Keyboard: F focus, Esc to back out, Home to reset the view.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest('input, textarea, select, .monaco-editor, .xterm') !== null;
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') {
        if (path) setPath(null);
        else if (focusHops) setFocusHops(null);
        else if (selected) select(null);
      } else if (e.key.toLowerCase() === 'f' && selected) {
        setFocusHops((h) => (h ? null : 1));
      } else if (e.key === 'Home') {
        void renderer.current?.resetView();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [path, focusHops, selected, select]);

  const stats = useMemo(() => {
    if (!data) return null;
    return {
      entries: data.nodes.filter((n) => n.entry).length,
      dark: data.nodes.filter((n) => n.dark).length,
      cycles: data.nodes.filter((n) => n.cycle).length,
      pinned: data.nodes.filter((n) => n.pinned).length,
    };
  }, [data]);

  const mapping = indexing || (data !== null && data.version !== version);
  const empty = data !== null && data.nodes.length === 0;
  return (
    <div className={`universe ${selected ? 'inspecting' : ''}`} ref={root} style={{ '--inspector': `min(${inspectorWidth}px, calc(100% - ${MIN_MAP}px))` } as React.CSSProperties}>
      <div className="map">
        <div className="universe-canvas" ref={container} />

        {((!data && !error) || (empty && mapping)) && (
          <div className="universe-loading muted" role="status">
            <Orbit />
            {mapping ? 'Mapping the code. A large project takes a minute the first time.' : 'Loading the map…'}
          </div>
        )}
        {error && (
          <div className="universe-loading">
            <p className="error">{error}</p>
            <button className="btn" onClick={() => { setError(null); loadUniverse(projectId, true).then(setData, (e) => setError(message(e))); }}>Try again</button>
          </div>
        )}
        {empty && !mapping && (
          <div className="universe-loading">
            <p>No code found in this project yet.</p>
            <p className="hint">The map fills in by itself as files appear.</p>
          </div>
        )}

        <div className="u-toolbar">
          <ViewSwitch view={mode} onView={onView} />
          <div className="segmented lens-group" role="radiogroup" aria-label="Colour by">
            {LENSES.map((l) => (
              <button key={l.id} role="radio" aria-checked={lens === l.id} title={l.hint} onClick={() => setLens(l.id)}>
                {l.label}
              </button>
            ))}
          </div>
          <select className="input lens-select" aria-label="Colour by" value={lens} onChange={(e) => setLens(e.target.value as Lens)}>
            {LENSES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
          </select>
          <span className="grow" />
          <button className="btn small icon-only" onClick={() => void renderer.current?.resetView()} aria-label="Show everything" title="Show everything (Home)">
            <Icon name="home" />
          </button>
          {stats && stats.pinned > 0 && (
            <button
              className="btn small"
              title="Return dragged snippets to their computed place"
              onClick={() => void connection.request('graph.unpin', { projectId, ids: null }).then(() => loadUniverse(projectId, true)).then(setData, (e) => setError(message(e)))}
            >
              <Icon name="undo" /> Unpin {stats.pinned}
            </button>
          )}
        </div>

        <div className="trail">
          {crumbs.length > 0 && (
            <nav className="crumbs" aria-label="Visited snippets">
              {crumbs.map((id) => (
                <button
                  key={id}
                  className={`chip ${id === selected ? 'on' : ''}`}
                  aria-current={id === selected ? 'true' : undefined}
                  onClick={() => select(id, { fly: true })}
                  draggable
                  onDragStart={(e) => setSnippetDrag(e, { ids: [id], labels: [nodeName(id)] })}
                  title={`${nodeName(id)}: click to fly there, or drag onto an agent to give it a task`}
                >
                  <span className="clip">{nodeName(id)}</span>
                </button>
              ))}
            </nav>
          )}
          {path && (
            <div className="path-bar" role="status">
              {path.ids ? (
                <>
                  <span className="muted">{path.ids.length - 1} {path.ids.length === 2 ? 'step' : 'steps'}</span>
                  {path.ids.map((id, i) => (
                    <span key={id} className="row">
                      {i > 0 && <Icon name="right" size={12} />}
                      <button className="chip" onClick={() => void renderer.current?.flyTo(id)}>{nodeName(id)}</button>
                    </span>
                  ))}
                </>
              ) : (
                <span>Nothing connects <b>{nodeName(path.from)}</b> and <b>{nodeName(path.to)}</b>.</span>
              )}
              <button className="btn ghost small" onClick={() => setPath(null)}>Clear</button>
            </div>
          )}
        </div>

        {data && !empty && (
          <LegendBox title={LENSES.find((l) => l.id === lens)!.label}>
            {/* Zoomed out, the galaxies carry their names on the map itself. */}
            {!(lens === 'galaxy' && renderer.current?.zoomedOut) && <Legend lens={lens} data={data} onGalaxy={(id) => void renderer.current?.flyToGalaxy(id)} />}
            {stats && (
              <div className="meta">
                {data.nodes.length.toLocaleString()} snippets in {data.galaxies.length} galaxies, {stats.entries} entry points, {stats.dark} unlinked
                {stats.cycles ? `, ${stats.cycles} in cycles` : ''}
              </div>
            )}
            <div className="meta">
              {mode === '3d'
                ? `Drag to orbit, right-drag to pan, scroll to zoom. Shift+click traces a path, F focuses.${renderer.current?.zoomedOut ? ' Click a galaxy name to fly there.' : ''}`
                : renderer.current?.zoomedOut
                  ? 'Scroll to zoom in, or click a galaxy.'
                  : 'Drag to pin, Alt+drag onto another galaxy to propose a move. Shift+click traces a path, F focuses.'}
            </div>
          </LegendBox>
        )}
        {viewError && <div className="notice warn" role="status" style={{ position: 'absolute', right: 10, top: 52 }}><Icon name="alert" />{viewError}</div>}

        {data && !empty && <Minimap data={data} renderer={renderer.current} tick={tick} />}
      </div>

      {selected && (
        <Inspector
          key={projectId}
          projectId={projectId}
          nodeId={selected}
          version={version}
          focusHops={focusHops}
          onNavigate={(id) => select(id, { fly: true })}
          onClose={() => select(null)}
          onFocus={setFocusHops}
          onRenamed={(id) => select(id)}
        >
          <Splitter
            label="Snippet panel width"
            width={inspectorWidth}
            min={MIN_INSPECTOR}
            max={() => Math.max(MIN_INSPECTOR, (root.current?.clientWidth ?? 1000) - MIN_MAP)}
            reset={defaultInspector}
            onChange={setInspectorWidth}
          />
        </Inspector>
      )}

      {refactor && <RefactorDialog proposal={refactor} onClose={() => setRefactor(null)} />}
    </div>
  );
}

/** CIC is working: a snippet circling its origin. */
function Orbit() {
  return (
    <svg className="orbit" viewBox="0 0 56 56" fill="none" aria-hidden="true">
      <circle cx="28" cy="28" r="22" stroke="var(--line-2)" strokeWidth="1.5" />
      <circle cx="28" cy="28" r="4" fill="var(--text)" />
      <circle cx="28" cy="6" r="4" fill="var(--accent)" />
    </svg>
  );
}

function LegendBox({ title, children }: { title: string; children: React.ReactNode }) {
  const [open] = useState(() => {
    try {
      return localStorage.getItem(LEGEND_KEY) !== 'closed';
    } catch {
      return true;
    }
  });
  return (
    <details
      className="u-legend"
      open={open}
      onToggle={(e) => {
        try {
          localStorage.setItem(LEGEND_KEY, e.currentTarget.open ? 'open' : 'closed');
        } catch {
          /* private mode */
        }
      }}
    >
      <summary><Icon name="down" size={12} /> {title}</summary>
      <div className="legend-body">{children}</div>
    </details>
  );
}

const LEGEND: Record<Exclude<Lens, 'galaxy'>, [string, string][]> = {
  language: [],
  kind: [['#7aa2ff', 'functions'], ['#c792ea', 'classes'], ['#6fdc9b', 'types'], ['#f0b35a', 'modules'], ['#ff9e64', 'constants'], ['#6b7390', 'other text']],
  depth: [[ramp(0), 'near the entry points'], [ramp(0.5), 'further in'], [ramp(1), 'deepest'], ['#5a6078', 'unlinked']],
  hotspots: [[ramp(1), 'used a lot and large: change with care'], [ramp(0.5), 'busy'], [ramp(0), 'quiet']],
  dead: [['#ff6b7a', 'nothing links to it: unused, or only used from outside']],
  cycles: [['#ffb454', 'part of a loop of dependencies']],
  findings: [['#ff4d5e', 'blocker, major or failing check'], ['#f0b35a', 'minor'], ['#7aa2ff', 'info']],
};

function Legend({ lens, data, onGalaxy }: { lens: Lens; data: UniverseGraph; onGalaxy: (id: number) => void }) {
  if (lens === 'galaxy') {
    return (
      <div className="legend-items">
        {data.galaxies.slice(0, 8).map((g) => (
          <button key={g.id} className="legend-item" title={`${g.size} snippets, mostly in ${g.area}. Click to fly there.`} onClick={() => onGalaxy(g.id)}>
            <i className="swatch" style={{ background: categorical(g.id) }} />
            <span className="clip">{galaxyName(g)}</span>
          </button>
        ))}
        {data.galaxies.length > 8 && <span className="legend-item">and {data.galaxies.length - 8} more</span>}
      </div>
    );
  }
  const items = lens === 'language' ? languageColours(data) : LEGEND[lens];
  return (
    <div className="legend-items">
      {items.map(([color, label]) => (
        <span key={label} className="legend-item"><i className="swatch" style={{ background: color }} />{label}</span>
      ))}
    </div>
  );
}
