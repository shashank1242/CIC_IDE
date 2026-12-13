import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type Graph from 'graphology';
import type { UniverseGraph } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { CommandPalette } from './CommandPalette';
import { Inspector } from './Inspector';
import { Minimap } from './Minimap';
import type { Adjacency } from './adjacency';
import { LENSES, applyFindings, applyLens, buildGraph, categorical, galaxyName, type EdgeAttrs, type Lens, type NodeAttrs } from './model';
import { RefactorDialog, type RefactorProposal } from './RefactorDialog';
import { UniverseRenderer } from './renderer';
import type { UniverseRenderer3D } from './renderer3d';
import type { UniverseViewport, ViewMode } from './viewport';
import { setSnippetDrag, useAgents } from '../agents/store';
import { useTeam } from '../team/store';
import type { TeamMark } from './viewport';

const MAX_CRUMBS = 10;
const MODE_KEY = 'cic.universe.mode';

function readMode(): ViewMode {
  try {
    return localStorage.getItem(MODE_KEY) === '3d' ? '3d' : '2d';
  } catch {
    return '2d';
  }
}

function readLinkedNode(): string | null {
  return /^#\/p\/[\w-]+\/n\/([0-9a-f]{16})$/.exec(location.hash)?.[1] ?? null;
}

export function UniverseView({ projectId, onShowList }: { projectId: string; onShowList: () => void }) {
  const version = useApp((s) => s.indexStatus[projectId]?.stats?.indexedAt ?? 0);
  const indexing = useApp((s) => s.indexStatus[projectId]?.state === 'indexing');
  const [data, setData] = useState<UniverseGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lens, setLens] = useState<Lens>('galaxy');
  const [selected, setSelected] = useState<string | null>(readLinkedNode());
  const [crumbs, setCrumbs] = useState<string[]>(() => (selected ? [selected] : []));
  const [focusHops, setFocusHops] = useState<number | null>(null);
  const [path, setPath] = useState<{ ids: string[] | null; from: string; to: string } | null>(null);
  const [palette, setPalette] = useState(false);
  const [refactor, setRefactor] = useState<RefactorProposal | null>(null);
  const [tick, setTick] = useState(0);
  const [mode, setMode] = useState<ViewMode>(readMode);
  const [viewError, setViewError] = useState<string | null>(null);
  /** The 3D renderer is large, so it is only fetched when someone switches to 3D. */
  const [renderer3d, setRenderer3d] = useState<{ create: typeof UniverseRenderer3D } | null>(null);
  useEffect(() => {
    if (mode !== '3d' || renderer3d) return;
    import('./renderer3d').then(
      (m) => setRenderer3d({ create: m.UniverseRenderer3D }),
      (e) => {
        setViewError(`3D view unavailable: ${message(e)}`);
        setMode('2d');
      },
    );
  }, [mode, renderer3d]);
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
    connection.request('graph.get', { projectId }).then(
      (g) => !cancelled && (setData(g), setError(null)),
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
      history.replaceState(null, '', `#/p/${projectId}/n/${id}`);
      if (opts.fly) void renderer.current?.flyTo(id);
    } else {
      setFocusHops(null);
      history.replaceState(null, '', `#/p/${projectId}`);
    }
  }, [projectId]);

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
        setMode('2d');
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
    } else if (sel) setSelected(null);
    setTick((t) => t + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, mode, renderer3d]);

  const switchMode = useCallback((m: ViewMode) => {
    setMode(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* private mode: the choice just isn't remembered */
    }
  }, []);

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
  const followTarget = useTeam((s) => s.followTarget);
  useEffect(() => {
    if (followTarget && graph.current?.hasNode(followTarget.snippetId)) select(followTarget.snippetId, { fly: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followTarget, data]);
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

  // Keyboard: Ctrl+K palette, F focus, Esc to back out, Home to reset the view.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.closest('input, textarea, select, .monaco-editor') !== null);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette(true);
        return;
      }
      if (typing) return;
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

  return (
    <div className="universe">
      <div className="universe-canvas" ref={container} />

      {!data && !error && <div className="universe-loading muted">{indexing ? 'Mapping your universe…' : 'Loading…'}</div>}
      {error && <div className="universe-loading error">{error}</div>}
      {data && data.nodes.length === 0 && (
        <div className="universe-loading muted">{indexing || data.version !== version ? 'Mapping your universe…' : 'No code found in this project yet.'}</div>
      )}

      <div className="u-toolbar">
        <div className="lens-group" role="radiogroup" aria-label="Lens">
          {LENSES.map((l) => (
            <button key={l.id} role="radio" aria-checked={lens === l.id} className={`lens ${lens === l.id ? 'on' : ''}`} title={l.hint} onClick={() => setLens(l.id)}>
              {l.label}
            </button>
          ))}
        </div>
        <div className="row">
          <div className="lens-group" role="radiogroup" aria-label="View">
            {(['2d', '3d'] as const).map((m) => (
              <button
                key={m}
                role="radio"
                aria-checked={mode === m}
                className={`lens ${mode === m ? 'on' : ''}`}
                title={m === '2d' ? 'Flat map: drag to pin, Alt+drag to propose a move' : 'Universe in depth: entry points in front, deep code behind'}
                onClick={() => switchMode(m)}
              >
                {m.toUpperCase()}
              </button>
            ))}
          </div>
          <button className="btn small" onClick={() => setPalette(true)} title="Find a snippet (Ctrl+K)">⌕ Go to… <span className="kbd">Ctrl K</span></button>
          <button className="btn small" onClick={() => void renderer.current?.resetView()} title="Show the whole universe (Home)">Whole universe</button>
          <button className="btn small" onClick={onShowList} title="Searchable list of snippets">List</button>
          {stats && stats.pinned > 0 && (
            <button
              className="btn ghost small"
              title="Return dragged snippets to their computed place"
              onClick={() => void connection.request('graph.unpin', { projectId, ids: null }).then(() => connection.request('graph.get', { projectId }).then(setData))}
            >
              Unpin {stats.pinned}
            </button>
          )}
        </div>
      </div>

      {crumbs.length > 0 && (
        <nav className="crumbs" aria-label="Visited snippets">
          {crumbs.map((id) => (
            <button
              key={id}
              className={`crumb ${id === selected ? 'on' : ''}`}
              onClick={() => select(id, { fly: true })}
              draggable
              onDragStart={(e) => setSnippetDrag(e, { ids: [id], labels: [nodeName(id)] })}
              title="Click to fly there · drag onto an agent pane to give it a task"
            >
              {nodeName(id)}
            </button>
          ))}
        </nav>
      )}

      {path && (
        <div className="path-bar">
          {path.ids ? (
            <>
              <span className="muted small">Path ({path.ids.length - 1} hops):</span>
              {path.ids.map((id, i) => (
                <span key={id} className="row">
                  {i > 0 && <span className="muted">→</span>}
                  <button className="crumb" onClick={() => void renderer.current?.flyTo(id)}>{nodeName(id)}</button>
                </span>
              ))}
            </>
          ) : (
            <span className="small">No connection between <b>{nodeName(path.from)}</b> and <b>{nodeName(path.to)}</b>.</span>
          )}
          <button className="btn ghost small" onClick={() => setPath(null)}>Clear (Esc)</button>
        </div>
      )}

      {data && data.nodes.length > 0 && (
        <div className="u-legend small">
          <Legend lens={lens} data={data} />
          {stats && (
            <div className="muted">
              {data.nodes.length.toLocaleString()} snippets · {data.galaxies.length} galaxies · {stats.entries} entry points ·{' '}
              {stats.dark} unlinked{stats.cycles ? ` · ${stats.cycles} in cycles` : ''}
            </div>
          )}
          <div className="muted">
            {mode === '3d'
              ? `Drag to orbit · right-drag to pan · scroll to zoom · Shift+click to trace a path · F to focus${renderer.current?.zoomedOut ? ' · click a galaxy name to fly there' : ''}`
              : renderer.current?.zoomedOut
                ? 'Galaxy view: zoom in or click a galaxy'
                : 'Drag to pin · Alt+drag onto another galaxy to propose a move · Shift+click to trace a path · F to focus'}
          </div>
          {viewError && <div className="error">{viewError}</div>}
        </div>
      )}

      {data && data.nodes.length > 0 && <Minimap data={data} renderer={renderer.current} tick={tick} />}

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
        />
      )}

      {refactor && <RefactorDialog proposal={refactor} onClose={() => setRefactor(null)} />}

      {palette && data && (
        <CommandPalette
          nodes={data.nodes}
          onClose={() => setPalette(false)}
          onPick={(id) => {
            setPalette(false);
            select(id, { fly: true });
          }}
        />
      )}
    </div>
  );
}

function Legend({ lens, data }: { lens: Lens; data: UniverseGraph }) {
  if (lens === 'galaxy') {
    return (
      <div className="legend-items">
        {data.galaxies.slice(0, 8).map((g) => (
          <span key={g.id} className="legend-item" title={`${g.size} snippets, mostly in ${g.area}`}>
            <i style={{ background: categorical(g.id) }} />
            {galaxyName(g)}
          </span>
        ))}
        {data.galaxies.length > 8 && <span className="muted">+{data.galaxies.length - 8} more</span>}
      </div>
    );
  }
  const text: Record<Lens, string> = {
    galaxy: '',
    language: 'Colour = language',
    kind: 'Blue functions · violet classes · green types · orange modules/constants',
    depth: 'Blue = near the entry points → warm = deep in the call graph · grey = unlinked',
    hotspots: 'Warm = heavily used and large: change with care',
    dead: 'Red = nothing links to it (possibly dead, or only used from outside)',
    cycles: 'Orange = part of a dependency cycle',
    findings: `Red = blocker/major finding or failing check · amber = minor · blue = info`,
  };
  return <div>{text[lens]}</div>;
}
