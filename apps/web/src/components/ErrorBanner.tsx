import { useApp } from '../store';
import { Icon } from '../ui/Icon';

export function ErrorBanner() {
  const error = useApp((s) => s.error);
  if (!error) return null;
  return (
    <div className="notice bad flat" role="alert">
      <Icon name="alert" />
      <span className="grow">{error}</span>
      <button className="btn ghost small icon-only" aria-label="Dismiss" title="Dismiss" onClick={() => useApp.getState().setError(null)}>
        <Icon name="close" />
      </button>
    </div>
  );
}
