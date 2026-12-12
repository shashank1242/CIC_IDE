import { useEffect, useState } from 'react';
import type { MethodResult } from '@cic/protocol';
import { connection, message } from '../store';

type Listing = MethodResult<'fs.listDir'>;

/** Modal folder picker backed by the daemon (browsers cannot reveal real paths). */
export function FolderBrowser({ initial, onPick, onClose }: {
  initial: string | null;
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);

  const go = (path: string | null) => {
    setError(null);
    connection.request('fs.listDir', { path }).then(setListing, (err) => setError(message(err)));
  };

  useEffect(() => {
    go(initial);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal browser" role="dialog" aria-label="Choose a folder" onClick={(e) => e.stopPropagation()}>
        <div className="browser-head">
          <button className="btn ghost small" disabled={!listing?.path} onClick={() => go(listing?.parent ?? null)}>
            ↑ Up
          </button>
          <button className="btn ghost small" onClick={() => go(null)}>Drives</button>
          <button className="btn ghost small" onClick={() => go(listing?.home ?? null)}>Home</button>
          <span className="mono small browser-path">{listing?.path ?? 'Choose a drive'}</span>
        </div>
        {error && <p className="error pad">{error}</p>}
        <ul className="browser-list">
          {listing?.entries.map((e) => (
            <li key={e.path}>
              <button className="browser-entry" onDoubleClick={() => onPick(e.path)} onClick={() => go(e.path)}>
                <span>📁 {e.name}</span>
                {e.isGitRepo && <span className="badge">git</span>}
              </button>
            </li>
          ))}
          {listing && listing.entries.length === 0 && <li className="muted pad small">No sub-folders</li>}
        </ul>
        <div className="browser-foot">
          <span className="muted small">Click to open a folder, double-click to choose it.</span>
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!listing?.path} onClick={() => listing?.path && onPick(listing.path)}>
            Open this folder
          </button>
        </div>
      </div>
    </div>
  );
}
