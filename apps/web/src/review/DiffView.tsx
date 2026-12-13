import { useEffect, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import { connection, message } from '../store';
import { loadMonaco, monacoLanguage } from '../universe/monaco';

const LANG_BY_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'tsx', js: 'javascript', jsx: 'javascript', mjs: 'javascript', py: 'python', go: 'go', rs: 'rust',
  java: 'java', cs: 'c_sharp', rb: 'ruby', php: 'php', c: 'c', h: 'c', cpp: 'cpp', css: 'css', json: 'json', md: 'markdown',
  yml: 'yaml', yaml: 'yaml', kt: 'kotlin', swift: 'swift', sql: 'sql', sh: 'bash', lua: 'lua', scala: 'scala',
};

/** Side-by-side diff of one file: base commit vs the pane's working tree. */
export function DiffView({ paneId, file, version }: { paneId: string; file: string; version: number }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Monaco.editor.IStandaloneDiffEditor | null>(null);
  const sized = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [height, setHeight] = useState(240);

  useEffect(() => {
    let disposed = false;
    Promise.all([loadMonaco(), connection.request('review.file', { paneId, file })]).then(
      ([monaco, v]) => {
        if (disposed || !host.current) return;
        const lang = monacoLanguage(LANG_BY_EXT[file.slice(file.lastIndexOf('.') + 1).toLowerCase()] ?? '');
        editor.current ??= monaco.editor.createDiffEditor(host.current, {
          theme: 'cic',
          readOnly: true,
          automaticLayout: true,
          renderSideBySide: true,
          minimap: { enabled: false },
          fontSize: 12.5,
          scrollBeyondLastLine: false,
          renderOverviewRuler: false,
          // Only the changes and a few lines around them; the rest unfolds on click.
          hideUnchangedRegions: { enabled: true, contextLineCount: 4, minimumLineCount: 6, revealLineCount: 30 },
        });
        if (!sized.current) {
          sized.current = true;
          const sides = [editor.current.getOriginalEditor(), editor.current.getModifiedEditor()];
          const fit = () => setHeight(Math.max(...sides.map((e) => e.getContentHeight())) + 4);
          for (const side of sides) side.onDidContentSizeChange(fit);
        }
        const old = editor.current.getModel();
        editor.current.setModel({
          original: monaco.editor.createModel(v.before ?? '', lang),
          modified: monaco.editor.createModel(v.after ?? '', lang),
        });
        const first = editor.current.onDidUpdateDiff(() => {
          first.dispose();
          editor.current?.revealFirstDiff();
        });
        old?.original.dispose();
        old?.modified.dispose();
        setError(v.before === null && v.after === null ? 'File not found in either version' : null);
      },
      (e) => !disposed && setError(message(e)),
    );
    return () => {
      disposed = true;
    };
  }, [paneId, file, version]);

  useEffect(
    () => () => {
      const m = editor.current?.getModel();
      editor.current?.dispose();
      m?.original.dispose();
      m?.modified.dispose();
      editor.current = null;
      sized.current = false;
    },
    [],
  );

  return (
    <div className="diff-wrap" style={{ height }}>
      {error && <p className="error small" style={{ padding: 12 }}>{error}</p>}
      <div className="diff-host" ref={host} />
    </div>
  );
}
