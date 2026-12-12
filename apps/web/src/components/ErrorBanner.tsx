import { useApp } from '../store';

export function ErrorBanner() {
  const error = useApp((s) => s.error);
  if (!error) return null;
  return (
    <div className="error-banner" role="alert">
      <span>{error}</span>
      <button className="btn ghost small" onClick={() => useApp.getState().setError(null)}>
        Dismiss
      </button>
    </div>
  );
}
