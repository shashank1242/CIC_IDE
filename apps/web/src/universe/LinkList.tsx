import type { SnippetDetail } from '@cic/protocol';
import { displayName } from '../lib/universe';

/** How many different snippets these links lead to. */
export const neighbours = (links: SnippetDetail['outgoing']) => new Set(links.map((l) => l.snippet.id)).size;

/** Snippets on the other end of a snippet's links. */
export function LinkList({ links, empty, onNavigate }: { links: SnippetDetail['outgoing']; empty: string; onNavigate: (id: string) => void }) {
  if (links.length === 0) return <p className="hint" style={{ padding: '2px 8px 12px' }}>{empty}</p>;
  // A function can be both called and passed along: that is still one neighbour.
  const rows = new Map<string, { snippet: SnippetDetail['outgoing'][number]['snippet']; kinds: string[] }>();
  for (const l of links) {
    const row = rows.get(l.snippet.id);
    if (row) row.kinds.push(l.kind);
    else rows.set(l.snippet.id, { snippet: l.snippet, kinds: [l.kind] });
  }
  return (
    <ul className="link-list">
      {[...rows.values()].map(({ snippet, kinds }) => (
        <li key={snippet.id}>
          <button className="link-row" title={`${kinds.join(', ')} · ${snippet.file}:${snippet.startLine + 1}`} onClick={() => onNavigate(snippet.id)}>
            <span className="meta clip">{kinds[0]}{kinds.length > 1 ? ' +' : ''}</span>
            <span className="clip">{displayName(snippet)}</span>
            <span className="path-end meta"><bdi>{snippet.file}</bdi></span>
          </button>
        </li>
      ))}
    </ul>
  );
}
