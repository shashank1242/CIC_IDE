import type * as Monaco from 'monaco-editor';

let loading: Promise<typeof Monaco> | null = null;

/**
 * Load Monaco on first use (it is several MB). Every worker is bundled by Vite
 * via `?worker` and handed out by label: Monaco 0.58's own `new URL(..., import.meta.url)`
 * worker loading does not survive Vite 8 bundling (unresolved relative imports).
 */
export function loadMonaco(): Promise<typeof Monaco> {
  loading ??= (async () => {
    const [monaco, editorWorker, jsonWorker, cssWorker, htmlWorker, tsWorker] = await Promise.all([
      import('monaco-editor'),
      import('monaco-editor/editor/editor.worker?worker'),
      import('monaco-editor/language/json/json.worker?worker'),
      import('monaco-editor/language/css/css.worker?worker'),
      import('monaco-editor/language/html/html.worker?worker'),
      import('monaco-editor/language/typescript/ts.worker?worker'),
    ]);
    (self as unknown as { MonacoEnvironment: Monaco.Environment }).MonacoEnvironment = {
      getWorker(_moduleId: string, label: string) {
        if (label === 'json') return new jsonWorker.default();
        if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker.default();
        if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker.default();
        if (label === 'typescript' || label === 'javascript') return new tsWorker.default();
        return new editorWorker.default();
      },
    };
    monaco.editor.defineTheme('cic', {
      base: 'vs-dark',
      inherit: true,
      rules: [],
      colors: {
        'editor.background': '#08090d',
        'editor.lineHighlightBackground': '#12151c',
        'editorLineNumber.foreground': '#6d768a',
        'editorLineNumber.activeForeground': '#b3bac9',
        'editorCursor.foreground': '#7cb0ff',
        'editor.selectionBackground': '#2b4468',
        'diffEditor.insertedTextBackground': '#62d29626',
        'diffEditor.removedTextBackground': '#ff7f8526',
        'diffEditor.insertedLineBackground': '#62d29614',
        'diffEditor.removedLineBackground': '#ff7f8514',
        'scrollbarSlider.background': '#3d445588',
        'scrollbarSlider.hoverBackground': '#525b70aa',
        'editorGutter.background': '#08090d',
      },
    });
    monaco.editor.setTheme('cic'); // also for code coloured without an editor (the list view)
    // A snippet shown on its own lacks its imports and enclosing class, so both
    // semantic and syntax diagnostics would be noise (a method alone is not valid
    // top-level code). The verifier agent and checks own correctness instead.
    for (const defaults of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
      defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: true });
    }
    return monaco;
  })();
  return loading;
}

/** CIC language id -> Monaco language id (Monaco ships tokenizers for all of these). */
const MONACO_LANG: Record<string, string> = {
  javascript: 'javascript', typescript: 'typescript', tsx: 'typescript', python: 'python', go: 'go',
  rust: 'rust', java: 'java', c: 'cpp', cpp: 'cpp', objc: 'objective-c', c_sharp: 'csharp', ruby: 'ruby',
  php: 'php', scala: 'scala', groovy: 'java', bash: 'shell', elixir: 'elixir', julia: 'julia', lua: 'lua',
  powershell: 'powershell', css: 'css', json: 'json', yaml: 'yaml', toml: 'ini', kotlin: 'kotlin',
  swift: 'swift', dart: 'dart', sql: 'sql', r: 'r', perl: 'perl', markdown: 'markdown', html: 'html',
  xml: 'xml', scss: 'scss', ini: 'ini', batch: 'bat', clojure: 'clojure', fsharp: 'fsharp', vb: 'vb',
  graphql: 'graphql', dockerfile: 'dockerfile', terraform: 'hcl', pascal: 'pascal', solidity: 'sol',
  proto: 'proto', haskell: 'plaintext', ocaml: 'plaintext', zig: 'plaintext', vue: 'html', svelte: 'html',
};

export function monacoLanguage(lang: string): string {
  return MONACO_LANG[lang] ?? 'plaintext';
}
