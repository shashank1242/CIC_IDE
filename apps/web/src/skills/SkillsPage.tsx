import { useEffect, useMemo, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import { Topics, type Skill, type SkillVersion } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { useAgents } from '../agents/store';
import { loadMonaco } from '../universe/monaco';
import { renderMarkdown } from './markdown';
import { Icon } from '../ui/Icon';
import { tabKeys } from '../ui/tabs';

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
  const [deleting, setDeleting] = useState(false);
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
    setDeleting(false);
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
      useAgents.getState().show(paneId);
    } catch (e) {
      useApp.getState().setError(message(e));
    }
  }

  const nameOk = draft ? NAME.test(draft.name) : false;
  return (
    <div className="skills">
      <aside className="skills-side">
        <div className="side-head">
          <h1 style={{ fontSize: 'var(--t-4)' }}>Skills</h1>
          <span className="grow" />
          <button
            className="btn small"
            onClick={() => {
              setSelected(null);
              setDraft({ scope: 'project', name: '', description: '', body: '# Instructions\n\n' });
            }}
          >
            <Icon name="plus" size={14} /> New
          </button>
        </div>
        <p className="hint">Instructions agents pick up when they fit the work. Ticked ones are on in this project.</p>
        <ul>
          {groups.map((versions) => {
            const winner = versions.find((v) => v.overriddenBy === null)!;
            return (
              <li key={winner.name} className={`skill-row ${selected?.name === winner.name ? 'on' : ''} ${winner.enabled ? '' : 'off'}`}>
                <label className="skill-toggle" title={winner.enabled ? 'On in this project' : 'Off in this project'}>
                  <input
                    type="checkbox"
                    checked={winner.enabled}
                    aria-label={`Use ${winner.name} in this project`}
                    onChange={(e) => void connection.request('skills.setEnabled', { projectId, name: winner.name, enabled: e.target.checked }).then(reload, (err) => useApp.getState().setError(message(err)))}
                  />
                </label>
                <button className="skill-name" aria-current={selected?.name === winner.name} onClick={() => setSelected({ name: winner.name, scope: winner.scope })}>
                  <span className="clip">{winner.name}</span>
                  <span className="meta">{winner.description}</span>
                </button>
                {(versions.length > 1 || winner.scope !== 'builtin') && (
                  <div className="scopes">
                    {versions.map((v) => (
                      <button
                        key={v.scope}
                        className={`tag ${selected?.name === v.name && selected.scope === v.scope ? 'on' : ''} ${v.overriddenBy ? 'shadowed' : ''}`}
                        title={v.overriddenBy ? `Not used: your ${v.overriddenBy} version replaces it` : 'This version is used'}
                        onClick={() => setSelected({ name: v.name, scope: v.scope })}
                      >
                        {SCOPE_TEXT[v.scope]}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </aside>

      <section className="skills-main" aria-label="Skill">
        {!draft ? (
          <div className="empty">
            <h2>Teach your agents how you work</h2>
            <p>A skill is a short set of instructions with a description of when to use it: how you write tests, how you review, how you release. Agents read the description and load the rest when it fits.</p>
            <p className="hint">Claude Code loads them directly. Codex and other agents with CIC tools ask CIC for them.</p>
          </div>
        ) : (
          <div className="skill-editor">
            {draft.fromBuiltin && (
              <div className="notice"><Icon name="lock" /><span>This one comes with CIC. Saving makes your own copy, which then replaces it in all your projects.</span></div>
            )}
            <div className="skill-fields">
              <label className="field">
                <span className="label">Name</span>
                <input className={`input mono ${draft.name && !nameOk ? 'invalid' : ''}`} aria-invalid={Boolean(draft.name && !nameOk)} placeholder="e.g. write-tests" value={draft.name} disabled={draft.fromBuiltin} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                {draft.name && !nameOk && <span className="error small">Use lowercase letters, numbers and dashes.</span>}
              </label>
              <label className="field">
                <span className="label">For</span>
                <select className="input" style={{ width: '100%' }} value={draft.scope} disabled={Boolean(draft.previousName) || draft.fromBuiltin} onChange={(e) => setDraft({ ...draft, scope: e.target.value as Draft['scope'] })}>
                  <option value="project">This project (kept in the repository, shared with the team)</option>
                  <option value="global">All my projects</option>
                </select>
              </label>
            </div>
            <label className="field">
              <span className="label">When should an agent use it?</span>
              <input className="input" placeholder="e.g. Use when adding or changing tests" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </label>
            <div className="field">
              <div className="row">
                <div className="segmented" role="tablist" aria-label="Instructions" onKeyDown={tabKeys}>
                  <button role="tab" aria-selected={tab === 'edit'} onClick={() => setTab('edit')}>Instructions</button>
                  <button role="tab" aria-selected={tab === 'preview'} onClick={() => setTab('preview')}>Preview</button>
                </div>
                <span className="grow" />
                {current?.files.length ? <span className="meta">and {current.files.length} other file{current.files.length === 1 ? '' : 's'} in its folder</span> : null}
              </div>
              {tab === 'edit' ? (
                <MarkdownEditor value={draft.body} onChange={(body) => setDraft((d) => (d ? { ...d, body } : d))} />
              ) : (
                <div className="md-preview" dangerouslySetInnerHTML={{ __html: renderMarkdown(draft.body) }} />
              )}
            </div>
            <div className="row wrap">
              <button className="btn primary" disabled={!nameOk || !draft.description.trim()} onClick={() => void save()}>
                {draft.fromBuiltin ? 'Save my version' : 'Save'}
              </button>
              <span className="ok small" role="status">{saved && 'Saved'}</span>
              <span className="grow" />
              {current && hasClaude && trusted && <button className="btn" title="Opens a Claude pane with this skill loaded" onClick={() => void test()}>Try in Claude</button>}
              {current && current.scope !== 'builtin' && (deleting ? (
                <>
                  <span className="small">{current.scope === 'global' ? 'Delete it from all your projects?' : 'Delete it from this project?'}</span>
                  <button className="btn danger" onClick={() => void remove()}>Delete {current.name}</button>
                  <button className="btn ghost" onClick={() => setDeleting(false)}>Keep</button>
                </>
              ) : (
                <button className="btn ghost danger" onClick={() => setDeleting(true)}>Delete…</button>
              ))}
            </div>
            {usage.length > 0 && <p className="hint">On in {usage.map((u) => u.name).join(', ')}.</p>}
            {history.length > 0 && (
              <section className="stack">
                <h3>Earlier versions</h3>
                <ol className="timeline">
                  {history.map((h, i) => (
                    <li key={h.id}>
                      <span className="meta">{new Date(h.at).toLocaleString()}</span> {h.message}
                      {i > 0 && (
                        <button className="link" onClick={() => void connection.request('skills.restore', { name: current!.name, versionId: h.id }).then(() => setSelected({ ...selected! }), (e) => useApp.getState().setError(message(e)))}>
                          Restore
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

const SCOPE_TEXT: Record<Skill['scope'], string> = { builtin: 'comes with CIC', global: 'all my projects', project: 'this project' };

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
        // This is a text field in a form: Tab goes on to the next one, as everywhere else.
        tabFocusMode: true,
        ariaLabel: 'Instructions, in Markdown',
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
