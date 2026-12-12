import { UniqueNames, snippetId } from './ids.js';
import type { LanguageSpec } from './languages.js';
import type { ExtractedImport, ExtractedRef, ExtractedSnippet, FileExtract, SnippetKind } from './model.js';

const MODIFIERS =
  '(?:(?:public|private|protected|internal|open|override|abstract|final|static|async|export|default|inline|suspend|data|sealed|pub(?:\\([^)]*\\))?|extern|virtual|mutating|fileprivate|tailrec|operator|infix|const|unsafe|local|global|partial|readonly|lazy|@\\w+(?:\\([^)]*\\))?)\\s+)*';
const KEYWORDS =
  '(fun|func|function|def|defn|defp|fn|sub|proc|procedure|method|macro|class|struct|interface|protocol|extension|object|trait|enum|module|impl|type|record|union|namespace|actor|message|service|resource|data|module|entity|component|table|view|trigger|index)';
const DEF_RE = new RegExp(`^\\s*${MODIFIERS}${KEYWORDS}\\b[\\s:]*([A-Za-z_$][\\w$.:-]*)?`);
const SQL_RE = /^\s*create\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(table|view|function|procedure|trigger|index|type|materialized\s+view)\s+(?:if\s+not\s+exists\s+)?([\w."`[\]]+)/i;
const HCL_RE = /^\s*(resource|data|module|variable|output|provider|locals)\s+("[^"]*"\s*)*("[^"]*")?/;
const MAKE_RE = /^([A-Za-z0-9_.%/-]+)\s*:(?!=)/;
const DOCKER_RE = /^\s*FROM\s+(\S+)(?:\s+AS\s+(\S+))?/i;

const KIND_OF: Record<string, SnippetKind> = {
  fun: 'function', func: 'function', function: 'function', def: 'function', defn: 'function', defp: 'function',
  fn: 'function', sub: 'function', proc: 'function', procedure: 'function', method: 'method', macro: 'macro',
  class: 'class', struct: 'class', object: 'class', record: 'class', union: 'class', actor: 'class',
  entity: 'class', component: 'class', data: 'class',
  interface: 'interface', protocol: 'interface', trait: 'interface', service: 'interface',
  enum: 'enum', module: 'module', namespace: 'module', impl: 'impl', extension: 'impl',
  type: 'type', message: 'type', resource: 'type', table: 'type', view: 'type',
  trigger: 'function', index: 'type',
};

const NOT_CALLS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'fun', 'func', 'def', 'fn', 'sizeof',
  'typeof', 'match', 'when', 'elif', 'and', 'or', 'not', 'in', 'is', 'new', 'await', 'yield', 'print',
  'super', 'this', 'self', 'guard', 'repeat', 'until', 'unless', 'foreach', 'elseif', 'else', 'do',
  'select', 'from', 'where', 'values', 'into', 'exists', 'case', 'then', 'end', 'begin',
]);
const CALL_RE = /(\.\s*)?\b([A-Za-z_][\w]*)\s*\(/g;
const IMPORT_RE = /^\s*(?:import|using|use|require|include|#include|#import|from|load|library|source)\b\s*(?:static\s+)?(?:\(?\s*)?["'<]?([\w@./:\-]+)/;

interface Chunk {
  start: number; // line
  end: number; // line, inclusive
  kind: SnippetKind;
  name: string;
  parent: Chunk | null;
}

function indentOf(line: string): number {
  const m = /^[ \t]*/.exec(line)![0];
  return m.replace(/\t/g, '    ').length;
}

function matchDef(line: string, spec: LanguageSpec): { kind: SnippetKind; name: string } | null {
  if (spec.id === 'sql') {
    const m = SQL_RE.exec(line);
    if (m) {
      const k = m[1]!.toLowerCase();
      return { kind: k === 'function' || k === 'procedure' || k === 'trigger' ? 'function' : 'type', name: m[2]!.replace(/["`[\]]/g, '') };
    }
    return null;
  }
  if (spec.id === 'terraform') {
    const m = HCL_RE.exec(line);
    if (m) return { kind: 'type', name: line.trim().replace(/\s*\{\s*$/, '').replace(/"/g, '').replace(/\s+/g, ' ').slice(0, 80) };
    return null;
  }
  if (spec.id === 'makefile') {
    const m = MAKE_RE.exec(line);
    return m && !line.startsWith('\t') ? { kind: 'function', name: m[1]! } : null;
  }
  if (spec.id === 'dockerfile') {
    const m = DOCKER_RE.exec(line);
    return m ? { kind: 'block', name: `stage ${m[2] ?? m[1]}` } : null;
  }
  const m = DEF_RE.exec(line);
  if (!m) return null;
  const keyword = m[1]!;
  const name = (m[2] ?? '').replace(/[.:]+$/, '');
  // "type" / "data" / "index" etc. are too common as plain words without a name.
  if (!name) return null;
  return { kind: KIND_OF[keyword] ?? 'function', name };
}

function isComment(line: string): boolean {
  return /^\s*(\/\/|#(?!include|import|define|\[)|--|;|%|\*|\/\*|'|rem\b|!)/i.test(line);
}

/** Comments and attribute lines (@MainActor, #[derive(..)]) that belong to the definition below. */
function isPrelude(line: string): boolean {
  return isComment(line) || /^\s*@[\w.]+(\(.*\))?\s*$/.test(line) || /^\s*#\[.*\]\s*$/.test(line);
}

function proseChunks(lines: string[]): Chunk[] {
  const chunks: Chunk[] = [];
  let fence = false;
  let current: Chunk | null = null;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const md = !fence && /^(#{1,2})\s+(.+?)\s*#*\s*$/.exec(line);
    const underlined = !fence && i + 1 < lines.length && line.trim() && /^(=+|-+)\s*$/.test(lines[i + 1]!) && !/^\s*[-*]/.test(line);
    const latex = /^\\(section|chapter)\*?\{(.+?)\}/.exec(line);
    const heading = md ? md[2]! : underlined ? line.trim() : latex ? latex[2]! : null;
    if (heading !== null) {
      if (current) current.end = i - 1;
      current = { start: i, end: lines.length - 1, kind: 'section', name: heading.slice(0, 80), parent: null };
      chunks.push(current);
    } else if (!current && line.trim()) {
      current = { start: i, end: lines.length - 1, kind: 'section', name: 'preamble', parent: null };
      chunks.push(current);
    }
  });
  return chunks;
}

function codeChunks(lines: string[], spec: LanguageSpec): Chunk[] {
  const nonBlank = lines.filter((l) => l.trim());
  const base = nonBlank.length ? Math.min(...nonBlank.map(indentOf)) : 0;
  const top: Chunk[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    if (indentOf(line) > base) {
      // Continuation of the previous chunk.
      if (top.length) top.at(-1)!.end = i;
      i++;
      continue;
    }
    const def = isComment(line) ? null : matchDef(line, spec);
    const prev = top.at(-1);
    const afterBlank = i > 0 && !lines[i - 1]!.trim();
    if (def || !prev || afterBlank || (prev.kind !== 'block' && !isClosing(line))) {
      // Leading comments directly above a definition belong to it.
      let start = i;
      if (def && prev && prev.kind === 'block') {
        while (start > prev.start && isPrelude(lines[start - 1]!) && lines[start - 1]!.trim()) start--;
        if (start === prev.start) top.pop();
        else prev.end = start - 1;
      }
      top.push({ start, end: i, kind: def?.kind ?? 'block', name: def?.name ?? '', parent: null });
    } else {
      prev.end = i;
    }
    i++;
  }
  // Merge tiny unnamed blocks into the next chunk, name the rest.
  const merged: Chunk[] = [];
  for (const c of top) {
    const prev = merged.at(-1);
    if (prev && prev.kind === 'block' && c.kind === 'block' && prev.end - prev.start < 2) {
      prev.end = c.end;
      continue;
    }
    merged.push(c);
  }
  const out: Chunk[] = [];
  for (const c of merged) {
    if (c.kind === 'block') {
      const meaningful = lines.slice(c.start, c.end + 1).filter((l) => l.trim() && !isComment(l));
      if (meaningful.length === 0) continue; // comment-only
      const imports = meaningful.every((l) => IMPORT_RE.test(l) || /^\s*package\b/.test(l));
      c.name = imports ? 'imports' : meaningful[0]!.trim().slice(0, 60);
    }
    // Long blocks are split at blank lines so no chunk is enormous.
    if (c.end - c.start > 150 && c.kind === 'block') {
      let s = c.start;
      for (let j = c.start + 1; j <= c.end; j++) {
        if (j - s >= 80 && !lines[j]!.trim()) {
          out.push({ ...c, start: s, end: j - 1 });
          s = j + 1;
        }
      }
      if (s <= c.end) out.push({ ...c, start: s, end: c.end });
    } else out.push(c);
    // Members one indent level inside a class-like chunk.
    if (c.kind === 'class' || c.kind === 'interface' || c.kind === 'impl' || c.kind === 'module' || c.kind === 'enum') {
      const members: Chunk[] = [];
      let memberIndent = -1;
      for (let j = c.start + 1; j <= c.end; j++) {
        const l = lines[j]!;
        if (!l.trim() || isComment(l)) continue;
        const d = matchDef(l, spec);
        if (!d || (d.kind !== 'function' && d.kind !== 'method')) continue;
        const ind = indentOf(l);
        if (memberIndent === -1) memberIndent = ind;
        if (ind !== memberIndent) continue;
        if (members.length) members.at(-1)!.end = lastCode(lines, members.at(-1)!.start, j - 1);
        members.push({ start: j, end: c.end, kind: 'method', name: d.name, parent: c });
      }
      if (members.length) {
        const last = members.at(-1)!;
        // The class's closing line(s) are not part of the last member.
        let end = c.end;
        while (end > last.start && (isClosing(lines[end]!) || !lines[end]!.trim()) && indentOf(lines[end]!) <= indentOf(lines[c.start]!)) end--;
        last.end = end;
      }
      out.push(...members);
    }
  }
  return out;
}

function isClosing(line: string): boolean {
  return /^\s*(\}|\]|\)|end\b|fi\b|done\b|esac\b|endif\b|endfunction\b|endmodule\b)/.test(line);
}

function lastCode(lines: string[], from: number, to: number): number {
  let end = to;
  while (end > from && !lines[end]!.trim()) end--;
  return end;
}

/** Split a file without a grammar into snippets using indentation and definition keywords. */
export function extractWithFallback(spec: LanguageSpec, path: string, text: string): FileExtract {
  const lines = text.split(/\r?\n/);
  const lineStarts: number[] = [];
  {
    let offset = 0;
    const re = /\r?\n/g;
    lineStarts.push(0);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      offset = m.index + m[0].length;
      lineStarts.push(offset);
    }
  }
  const lineEnd = (l: number) => (l + 1 < lineStarts.length ? lineStarts[l + 1]! : text.length);

  const chunks = spec.prose ? proseChunks(lines) : codeChunks(lines, spec);
  const unique = new UniqueNames();
  const ids = new Map<Chunk, ExtractedSnippet>();
  const snippets: ExtractedSnippet[] = [];
  for (const c of chunks) {
    const end = lastCode(lines, c.start, c.end);
    const parent = c.parent ? ids.get(c.parent) ?? null : null;
    const base = c.kind === 'block' || c.kind === 'section' ? `#${c.kind}:${c.name}` : c.name;
    const qualifiedName = unique.take(parent && c.kind !== 'block' ? `${parent.qualifiedName.replace(/#\d+$/, '')}.${base}` : base);
    const s: ExtractedSnippet = {
      id: snippetId(spec.id, path, qualifiedName),
      kind: c.kind,
      name: c.name || 'block',
      qualifiedName,
      parentId: parent?.id ?? null,
      receiver: null,
      startLine: c.start,
      endLine: end,
      startIndex: lineStarts[c.start] ?? 0,
      endIndex: Math.min(text.length, lineEnd(end)),
    };
    // Don't include the trailing newline in the range.
    while (s.endIndex > s.startIndex && /[\r\n]/.test(text[s.endIndex - 1]!)) s.endIndex--;
    ids.set(c, s);
    snippets.push(s);
  }

  const owner = (line: number): ExtractedSnippet | null => {
    let best: ExtractedSnippet | null = null;
    for (const s of snippets) {
      if (s.startLine <= line && line <= s.endLine && (!best || s.endLine - s.startLine < best.endLine - best.startLine)) best = s;
    }
    return best;
  };

  const refMap = new Map<string, ExtractedRef>();
  const imports: ExtractedImport[] = [];
  if (!spec.prose) {
    lines.forEach((line, i) => {
      const s = owner(i);
      if (!s || isComment(line)) return;
      const imp = IMPORT_RE.exec(line);
      if (imp && imp[1]) {
        imports.push({ snippetId: s.id, source: imp[1] });
        return;
      }
      for (const m of line.matchAll(CALL_RE)) {
        const name = m[2]!;
        if (NOT_CALLS.has(name.toLowerCase()) || name === s.name) continue;
        const kind = m[1] ? 'member' : 'call';
        const key = `${s.id}\0${name}\0${kind}`;
        const r = refMap.get(key);
        if (r) r.count++;
        else refMap.set(key, { snippetId: s.id, name, kind, count: 1 });
      }
    });
  }

  return { path, lang: spec.id, parser: 'fallback', snippets, refs: [...refMap.values()], imports };
}
