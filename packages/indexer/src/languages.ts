/**
 * Language registry: which files are code, which grammar parses them, and
 * which languages can reference each other's symbols.
 */

export interface LanguageSpec {
  /** Stable id, also the snippet's `lang`. */
  id: string;
  /** Human name for the UI. */
  label: string;
  /** Grammar wasm (grammars/<grammar>.wasm) or null for the fallback chunker. */
  grammar: string | null;
  /** Query files (queries/<name>.scm), concatenated. */
  queries: string[];
  /** Languages in one family resolve each other's symbols (e.g. JS <-> TS). */
  family: string;
  /** Markdown-style documents are chunked by headings. */
  prose?: boolean;
}

const L = (
  id: string,
  label: string,
  grammar: string | null,
  queries: string[] = grammar ? [grammar] : [],
  family: string = id,
  extra: Partial<LanguageSpec> = {},
): LanguageSpec => ({ id, label, grammar, queries, family, ...extra });

export const LANGUAGES: Record<string, LanguageSpec> = Object.fromEntries(
  [
    // tree-sitter grammars
    L('javascript', 'JavaScript', 'javascript', ['javascript', 'jsx'], 'ecmascript'),
    L('typescript', 'TypeScript', 'typescript', ['typescript'], 'ecmascript'),
    L('tsx', 'TSX', 'tsx', ['typescript', 'jsx'], 'ecmascript'),
    L('python', 'Python', 'python'),
    L('go', 'Go', 'go'),
    L('rust', 'Rust', 'rust'),
    L('java', 'Java', 'java', ['java'], 'jvm'),
    L('c', 'C', 'c', ['c'], 'c'),
    L('cpp', 'C++', 'cpp', ['cpp'], 'c'),
    L('objc', 'Objective-C', 'objc', ['objc'], 'c'),
    L('c_sharp', 'C#', 'c_sharp', ['c_sharp'], 'dotnet'),
    L('ruby', 'Ruby', 'ruby'),
    L('php', 'PHP', 'php'),
    L('scala', 'Scala', 'scala', ['scala'], 'jvm'),
    L('groovy', 'Groovy', 'groovy', ['groovy'], 'jvm'),
    L('bash', 'Shell', 'bash'),
    L('elixir', 'Elixir', 'elixir'),
    L('haskell', 'Haskell', 'haskell'),
    L('julia', 'Julia', 'julia'),
    L('lua', 'Lua', 'lua'),
    L('ocaml', 'OCaml', 'ocaml'),
    L('zig', 'Zig', 'zig'),
    L('powershell', 'PowerShell', 'powershell'),
    L('css', 'CSS', 'css', ['css'], 'style'),
    L('json', 'JSON', 'json', ['json'], 'data'),
    L('yaml', 'YAML', 'yaml', ['yaml'], 'data'),
    L('toml', 'TOML', 'toml', ['toml'], 'data'),
    // fallback chunker (no reliable grammar available)
    L('kotlin', 'Kotlin', null, [], 'jvm'),
    L('swift', 'Swift', null),
    L('dart', 'Dart', null),
    L('sql', 'SQL', null),
    L('r', 'R', null),
    L('perl', 'Perl', null),
    L('matlab', 'MATLAB', null),
    L('fortran', 'Fortran', null),
    L('pascal', 'Pascal', null),
    L('vb', 'Visual Basic', null, [], 'dotnet'),
    L('fsharp', 'F#', null, [], 'dotnet'),
    L('clojure', 'Clojure', null, [], 'jvm'),
    L('erlang', 'Erlang', null),
    L('nim', 'Nim', null),
    L('crystal', 'Crystal', null),
    L('d', 'D', null),
    L('verilog', 'Verilog', null),
    L('vhdl', 'VHDL', null),
    L('solidity', 'Solidity', null),
    L('proto', 'Protocol Buffers', null),
    L('graphql', 'GraphQL', null),
    L('terraform', 'Terraform/HCL', null),
    L('dockerfile', 'Dockerfile', null),
    L('makefile', 'Makefile', null),
    L('cmake', 'CMake', null),
    L('nix', 'Nix', null),
    L('elm', 'Elm', null),
    L('purescript', 'PureScript', null),
    L('rescript', 'ReScript', null),
    L('vue', 'Vue', null, [], 'ecmascript'),
    L('svelte', 'Svelte', null, [], 'ecmascript'),
    L('astro', 'Astro', null, [], 'ecmascript'),
    L('html', 'HTML', null, [], 'markup'),
    L('xml', 'XML', null, [], 'markup'),
    L('scss', 'SCSS/Sass/Less', null, [], 'style'),
    L('ini', 'INI/Config', null, [], 'data'),
    L('batch', 'Batch', null),
    L('assembly', 'Assembly', null),
    L('cobol', 'COBOL', null),
    L('ada', 'Ada', null),
    L('lisp', 'Lisp/Scheme', null),
    L('tcl', 'Tcl', null),
    L('awk', 'AWK', null),
    L('prisma', 'Prisma', null),
    L('gleam', 'Gleam', null),
    L('odin', 'Odin', null),
    L('mojo', 'Mojo', null),
    L('markdown', 'Markdown', null, [], 'prose', { prose: true }),
    L('rst', 'reStructuredText', null, [], 'prose', { prose: true }),
    L('asciidoc', 'AsciiDoc', null, [], 'prose', { prose: true }),
    L('tex', 'LaTeX', null, [], 'prose', { prose: true }),
  ].map((l) => [l.id, l]),
);

const EXTENSIONS: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  py: 'python', pyi: 'python', pyw: 'python',
  go: 'go', rs: 'rust', java: 'java',
  c: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', 'c++': 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', ipp: 'cpp', inl: 'cpp',
  mm: 'objc',
  cs: 'c_sharp', csx: 'c_sharp',
  rb: 'ruby', rake: 'ruby', gemspec: 'ruby', ru: 'ruby',
  php: 'php', phtml: 'php',
  scala: 'scala', sc: 'scala', sbt: 'scala',
  groovy: 'groovy', gradle: 'groovy', gvy: 'groovy',
  sh: 'bash', bash: 'bash', zsh: 'bash', ksh: 'bash',
  ex: 'elixir', exs: 'elixir',
  hs: 'haskell', lhs: 'haskell',
  jl: 'julia', lua: 'lua', ml: 'ocaml', mli: 'ocaml', zig: 'zig',
  ps1: 'powershell', psm1: 'powershell', psd1: 'powershell',
  css: 'css',
  json: 'json', jsonc: 'json',
  yml: 'yaml', yaml: 'yaml', toml: 'toml',
  kt: 'kotlin', kts: 'kotlin', swift: 'swift', dart: 'dart', sql: 'sql', r: 'r',
  pl: 'perl', pm: 'perl', t: 'perl',
  f: 'fortran', for: 'fortran', f90: 'fortran', f95: 'fortran', f03: 'fortran', f08: 'fortran',
  pas: 'pascal', pp: 'pascal', vb: 'vb', vbs: 'vb', bas: 'vb',
  fs: 'fsharp', fsi: 'fsharp', fsx: 'fsharp',
  clj: 'clojure', cljs: 'clojure', cljc: 'clojure', edn: 'clojure',
  erl: 'erlang', hrl: 'erlang', nim: 'nim', cr: 'crystal', d: 'd',
  v: 'verilog', sv: 'verilog', svh: 'verilog', vhd: 'vhdl', vhdl: 'vhdl',
  sol: 'solidity', proto: 'proto', graphql: 'graphql', gql: 'graphql',
  tf: 'terraform', tfvars: 'terraform', hcl: 'terraform',
  mk: 'makefile', cmake: 'cmake', nix: 'nix', elm: 'elm', purs: 'purescript',
  res: 'rescript', resi: 'rescript',
  vue: 'vue', svelte: 'svelte', astro: 'astro',
  html: 'html', htm: 'html', xhtml: 'html',
  xml: 'xml', xsd: 'xml', xsl: 'xml', xslt: 'xml', csproj: 'xml', fsproj: 'xml', vbproj: 'xml', props: 'xml', targets: 'xml',
  scss: 'scss', sass: 'scss', less: 'scss',
  ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'ini', editorconfig: 'ini',
  bat: 'batch', cmd: 'batch',
  asm: 'assembly', s: 'assembly', nasm: 'assembly',
  cob: 'cobol', cbl: 'cobol', adb: 'ada', ads: 'ada',
  lisp: 'lisp', lsp: 'lisp', el: 'lisp', scm: 'lisp', ss: 'lisp', rkt: 'lisp',
  tcl: 'tcl', awk: 'awk', prisma: 'prisma', gleam: 'gleam', odin: 'odin', mojo: 'mojo',
  md: 'markdown', mdx: 'markdown', markdown: 'markdown', rst: 'rst', adoc: 'asciidoc', tex: 'tex',
};

const FILENAMES: Record<string, string> = {
  dockerfile: 'dockerfile', containerfile: 'dockerfile',
  makefile: 'makefile', gnumakefile: 'makefile',
  'cmakelists.txt': 'cmake',
  gemfile: 'ruby', rakefile: 'ruby', podfile: 'ruby', vagrantfile: 'ruby', brewfile: 'ruby',
  jenkinsfile: 'groovy',
  justfile: 'makefile',
  '.bashrc': 'bash', '.zshrc': 'bash', '.profile': 'bash', '.bash_profile': 'bash',
};

/**
 * Pick the language for a file, or null when it is not something we index.
 * `head` is the start of the file's text, used to disambiguate .h and .m.
 */
export function detectLanguage(relPath: string, head = ''): LanguageSpec | null {
  const base = relPath.slice(relPath.lastIndexOf('/') + 1);
  const lower = base.toLowerCase();
  const byName = FILENAMES[lower] ?? (lower.startsWith('dockerfile.') ? 'dockerfile' : undefined);
  if (byName) return LANGUAGES[byName] ?? null;

  const dot = base.lastIndexOf('.');
  if (dot <= 0 && !lower.startsWith('.')) {
    // Extensionless: treat as shell when it has a shell shebang.
    return /^#!.*\b(ba|z|k)?sh\b/.test(head) ? LANGUAGES.bash! : null;
  }
  const ext = base.slice(dot + 1);
  const extLower = ext.toLowerCase();

  if (extLower === 'h') {
    if (/@(interface|implementation|protocol)\b/.test(head)) return LANGUAGES.objc!;
    if (/\b(class|namespace|template\s*<|public:|private:)\b/.test(head)) return LANGUAGES.cpp!;
    return LANGUAGES.c!;
  }
  if (extLower === 'm') {
    return /@(interface|implementation|protocol)\b|#import\b/.test(head) ? LANGUAGES.objc! : LANGUAGES.matlab!;
  }
  // `.R` and `.r` are both R; keep `.S` (assembly) case-insensitive too.
  const id = EXTENSIONS[ext] ?? EXTENSIONS[extLower];
  return id ? (LANGUAGES[id] ?? null) : null;
}
