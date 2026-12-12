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
  const [error, setError] = useState<string | null>(null);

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
        });
        const old = editor.current.getModel();
        editor.current.setModel({
          original: monaco.editor.createModel(v.before ?? '', lang),
          modified: monaco.editor.createModel(v.after ?? '', lang),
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
    },
    [],
  );

  return (
    <div className="diff-wrap">
      {error && <p className="error small pad">{error}</p>}
      <div className="diff-host" ref={host} />
    </div>
  );
}
