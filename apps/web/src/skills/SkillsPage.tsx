import { useEffect, useMemo, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import { Topics, type Skill, type SkillVersion } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { useAgents } from '../agents/store';
import { loadMonaco } from '../universe/monaco';
import { renderMarkdown } from './markdown';

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

type Draft = { scope: 'global' | 'project'; name: string; description: string; body: string; previousName?: string; fromBuiltin?: boolean };

/** Skill Manager: make and maintain the instructions agents get, per project and globally. */
export function SkillsPage({ projectId }: { projectId: string }) {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [selected, setSelected] = useState<{ name: string; scope: Skill['scope'] } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tab, setTab] = useState<'edit' | 'preview'>('edit');
  const [history, setHistory] = useState<SkillVersion[]>([]);
  const [usage, setUsage] = useState<{ projectId: string; name: string }[]>([]);
  const [saved, setSaved] = useState(false);
  const profiles = useAgents((s) => s.profiles);
  const hasClaude = profiles.some((p) => p.id === 'claude' && p.command);
  const trusted = useApp((s) => s.projects.find((p) => p.id === projectId)?.trusted ?? false);

  const reload = () =>
    connection.request('skills.list', { projectId }).then(setSkills, (e) => useApp.getState().setError(message(e)));

  useEffect(() => {
    void reload();
    return connection.on(Topics.skillsChanged, () => void reload());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const current = selected ? skills.find((s) => s.name === selected.name && s.scope === selected.scope) ?? null : null;
  useEffect(() => {
    if (!current) return;
    setDraft(
      current.scope === 'builtin'
        ? { scope: 'global', name: current.name, description: current.description, body: current.body, fromBuiltin: true }
        : { scope: current.scope, name: current.name, description: current.description, body: current.body, previousName: current.name },
    );
    connection.request('skills.usage', { name: current.name }).then(setUsage, () => setUsage([]));
    if (current.scope === 'global') connection.request('skills.history', { name: current.name }).then(setHistory, () => setHistory([]));
    else setHistory([]);
    // Only when the selection changes, not on every list refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.name, selected?.scope]);

  const groups = useMemo(() => {
    const m = new Map<string, Skill[]>();
    for (const s of skills) m.set(s.name, [...(m.get(s.name) ?? []), s]);
    return [...m.values()];
  }, [skills]);

  async function save() {
    if (!draft) return;
    try {
      const s = await connection.request('skills.save', {
        projectId,
        scope: draft.scope,
        name: draft.name,
        description: draft.description,
        body: draft.body,
        ...(draft.previousName && draft.previousName !== draft.name ? { previousName: draft.previousName } : {}),
      });
      await reload();
      setSelected({ name: s.name, scope: s.scope });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      useApp.getState().setError(message(e));
    }
  }

  async function remove() {
    if (!current || current.scope === 'builtin') return;
    try {
      await connection.request('skills.delete', { projectId, scope: current.scope, name: current.name });
      setSelected(null);
      setDraft(null);
      await reload();
    } catch (e) {
      useApp.getState().setError(message(e));
    }
  }

  async function test() {
    if (!current) return;
    try {
      const { paneId } = await connection.request('skills.test', { projectId, name: current.name, agent: 'claude' });
      useAgents.getState().setActive(paneId);
    } catch (e) {
      useApp.getState().setError(message(e));
    }
  }

  const nameOk = draft ? NAME.test(draft.name) : false;
  return (
    <div className="skills">
      <aside className="skills-side">
        <div className="row">
          <h2>Skills</h2>
          <span className="grow" />
          <button
            className="btn small"
            onClick={() => {
              setSelected(null);
              setDraft({ scope: 'project', name: '', description: '', body: '# Instructions\n\n' });
            }}
          >
            ＋ New
          </button>
        </div>
        <p className="muted small">Claude panes load enabled skills natively; Codex and other agents with CIC tools read them through cic_skills.</p>
        <ul>
          {groups.map((versions) => {
            const winner = versions.find((v) => v.overriddenBy === null)!;
            return (
              <li key={winner.name}>
                <div className={`skill-row ${selected?.name === winner.name ? 'on' : ''}`}>
                  <input
                    type="checkbox"
                    checked={winner.enabled}
                    title={winner.enabled ? 'Enabled in this project' : 'Disabled in this project'}
                    onChange={(e) => void connection.request('skills.setEnabled', { projectId, name: winner.name, enabled: e.target.checked }).then(reload)}
                  />
                  <button className="skill-name" onClick={() => setSelected({ name: winner.name, scope: winner.scope })}>
                    <span>{winner.name}</span>
                    <span className="muted small">{winner.description}</span>
                  </button>
                </div>
                <div className="scopes">
                  {versions.map((v) => (
                    <button
                      key={v.scope}
                      className={`tag scope-${v.scope} ${selected?.name === v.name && selected.scope === v.scope ? 'on' : ''} ${v.overriddenBy ? 'shadowed' : ''}`}
                      title={v.overriddenBy ? `Overridden by the ${v.overriddenBy} version` : 'In effect'}
                      onClick={() => setSelected({ name: v.name, scope: v.scope })}
                    >
                      {v.scope}
                    </button>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      </aside>

      <section className="skills-main">
        {!draft ? (
          <div className="center muted">Pick a skill, or create one. Skills are SKILL.md folders: a name, a description agents use to decide when to apply it, and instructions.</div>
        ) : (
          <div className="skill-editor">
            {draft.fromBuiltin && (
              <p className="hint">This is a built-in skill. Saving creates your own global copy, which then overrides the built-in in every project.</p>
            )}
            <div className="row">
              <label className="small muted">
                Scope{' '}
                <select className="input" value={draft.scope} disabled={Boolean(draft.previousName) || draft.fromBuiltin} onChange={(e) => setDraft({ ...draft, scope: e.target.value as Draft['scope'] })}>
                  <option value="project">project (in the repo, shared with the team)</option>
                  <option value="global">global (all your projects)</option>
                </select>
              </label>
              <input className={`input mono ${draft.name && !nameOk ? 'invalid' : ''}`} placeholder="skill-name" value={draft.name} disabled={draft.fromBuiltin} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </div>
            <input className="input" placeholder="When should an agent use this skill? (shown to agents)" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            <div className="row tabs-inline">
              <button className={`tab ${tab === 'edit' ? 'active' : ''}`} onClick={() => setTab('edit')}>Instructions</button>
              <button className={`tab ${tab === 'preview' ? 'active' : ''}`} onClick={() => setTab('preview')}>Preview</button>
              <span className="grow" />
              {current?.files.length ? <span className="muted small">+ {current.files.length} other file(s) in the folder</span> : null}
            </div>
            {tab === 'edit' ? (
              <MarkdownEditor value={draft.body} onChange={(body) => setDraft((d) => (d ? { ...d, body } : d))} />
            ) : (
              <div className="md-preview" dangerouslySetInnerHTML={{ __html: renderMarkdown(draft.body) }} />
            )}
            <div className="row">
              <button className="btn primary" disabled={!nameOk || !draft.description.trim()} onClick={() => void save()}>
                {draft.fromBuiltin ? 'Save my version' : 'Save'}
              </button>
              {saved && <span className="ok small">Saved</span>}
              {current && current.scope !== 'builtin' && <button className="btn ghost danger" onClick={() => void remove()}>Delete</button>}
              <span className="grow" />
              {current && hasClaude && trusted && <button className="btn" onClick={() => void test()}>Try in Claude</button>}
            </div>
            {usage.length > 0 && <p className="muted small">Enabled in: {usage.map((u) => u.name).join(', ')}</p>}
            {history.length > 0 && (
              <section>
                <h3 className="small muted">History</h3>
                <ol className="timeline">
                  {history.map((h, i) => (
                    <li key={h.id} className="small">
                      <span className="mono muted">{new Date(h.at).toLocaleString()}</span> {h.message}
                      {i > 0 && (
                        <button className="link" onClick={() => void connection.request('skills.restore', { name: current!.name, versionId: h.id }).then(() => setSelected({ ...selected! }))}>
                          restore
                        </button>
                      )}
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function MarkdownEditor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;

  useEffect(() => {
    let disposed = false;
    void loadMonaco().then((monaco) => {
      if (disposed || !host.current) return;
      editor.current = monaco.editor.create(host.current, {
        value,
        language: 'markdown',
        theme: 'cic',
        automaticLayout: true,
        minimap: { enabled: false },
        wordWrap: 'on',
        fontSize: 13,
        scrollBeyondLastLine: false,
      });
      editor.current.onDidChangeModelContent(() => changeRef.current(editor.current!.getValue()));
    });
    return () => {
      disposed = true;
      editor.current?.getModel()?.dispose();
      editor.current?.dispose();
      editor.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Replace the text when a different skill is loaded (not on every keystroke).
  useEffect(() => {
    if (editor.current && editor.current.getValue() !== value) editor.current.setValue(value);
  }, [value]);

  return <div className="md-editor" ref={host} />;
}
