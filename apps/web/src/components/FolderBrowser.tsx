import { useEffect, useState } from 'react';
import type { MethodResult } from '@cic/protocol';
import { connection, message } from '../store';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Dialog title="Choose a folder" className="browser" onClose={onClose}>
      <div className="browser-path">
        <button className="btn ghost small icon-only" aria-label="Up one folder" title="Up one folder" disabled={!listing?.path} onClick={() => go(listing?.parent ?? null)}><Icon name="up" /></button>
        <button className="btn ghost small icon-only" aria-label="Home folder" title="Home folder" onClick={() => go(listing?.home ?? null)}><Icon name="home" /></button>
        <button className="btn ghost small icon-only" aria-label="Drives" title="Drives" onClick={() => go(null)}><Icon name="drive" /></button>
        <span className="path-end mono small"><bdi>{listing?.path ?? 'Drives'}</bdi></span>
      </div>
      {error && <p className="error small" role="alert">{error}</p>}
      <ul className="browser-list">
        {listing?.entries.map((e) => (
          <li key={e.path}>
            <button className="browser-entry" onClick={() => go(e.path)}>
              <Icon name={listing.path ? 'folder' : 'drive'} />
              <span className="clip grow">{e.name}</span>
              {e.isGitRepo && <span className="tag">git</span>}
            </button>
          </li>
        ))}
        {listing && listing.entries.length === 0 && <li className="hint" style={{ padding: 8 }}>No folders in here.</li>}
      </ul>
      <div className="dialog-foot">
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!listing?.path} onClick={() => listing?.path && onPick(listing.path)}>
          Open {listing?.path ? `“${listing.path.split(/[\\/]/).filter(Boolean).at(-1)}”` : 'folder'}
        </button>
      </div>
    </Dialog>
  );
}
