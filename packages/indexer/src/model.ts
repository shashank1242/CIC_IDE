export type SnippetKind =
  | 'function'
  | 'method'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'module'
  | 'impl'
  | 'constant'
  | 'macro'
  | 'rule'
  | 'section'
  | 'block';

export const SNIPPET_KINDS: readonly SnippetKind[] = [
  'function', 'method', 'class', 'interface', 'type', 'enum', 'module',
  'impl', 'constant', 'macro', 'rule', 'section', 'block',
];

/** Kinds whose children become their own snippets. */
export const CONTAINER_KINDS: ReadonlySet<SnippetKind> = new Set([
  'class', 'interface', 'impl', 'module', 'enum',
]);

/** Kinds that may live inside a container as their own snippet. */
export const MEMBER_KINDS: ReadonlySet<SnippetKind> = new Set([
  'function', 'method', 'class', 'interface', 'type', 'enum', 'module', 'impl', 'macro',
]);

export interface Range {
  /** 0-based line of the first character. */
  startLine: number;
  /** 0-based line of the last character (inclusive). */
  endLine: number;
  /** UTF-16 offsets into the file text, end exclusive. */
  startIndex: number;
  endIndex: number;
}

export interface ExtractedSnippet extends Range {
  id: string;
  kind: SnippetKind;
  name: string;
  /** Container-qualified name, e.g. `Parser.parse`. Unique within the file. */
  qualifiedName: string;
  /** Enclosing snippet in the same file. */
  parentId: string | null;
  /** Out-of-line owner type name (Go receiver, C++ `A::m`), resolved to a contains edge. */
  receiver: string | null;
}

export interface ExtractedRef {
  snippetId: string;
  name: string;
  /** call: bare call; member: obj.name() (resolved only locally); type: type use; value: a constant or function passed around */
  kind: 'call' | 'member' | 'type' | 'value';
  count: number;
  /** The name comes from an import: it can only be defined in an imported file. */
  imported?: true;
}

export interface ExtractedImport {
  snippetId: string;
  source: string;
}

export interface FileExtract {
  /** Path relative to the project root, with forward slashes. */
  path: string;
  lang: string;
  /** How the file was split. */
  parser: 'tree-sitter' | 'fallback';
  snippets: ExtractedSnippet[];
  refs: ExtractedRef[];
  imports: ExtractedImport[];
}

/**
 * Bump whenever extraction output changes (queries, chunking, ids): cached
 * per-file results from an older version are then re-extracted.
 */
export const EXTRACTOR_VERSION = 4;

export type EdgeKind = 'calls' | 'references' | 'imports' | 'tests' | 'contains';

export interface Edge {
  from: string;
  to: string;
  kind: EdgeKind;
  weight: number;
}
