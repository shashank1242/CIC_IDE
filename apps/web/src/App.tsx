import { useEffect } from 'react';
import { bootstrapSession } from './lib/session';
import { startConnection, useApp } from './store';
import { wireTeam } from './team/store';
import { SignIn } from './components/SignIn';
import { StartScreen } from './components/StartScreen';
import { Shell } from './components/Shell';

let started = false;

export function App() {
  const auth = useApp((s) => s.auth);
  const currentProjectId = useApp((s) => s.currentProjectId);

  useEffect(() => {
    if (started) return; // StrictMode runs effects twice in dev
    started = true;
    bootstrapSession()
      .then((ok) => {
        useApp.getState().setAuth(ok ? 'signed-in' : 'signed-out');
        if (ok) startConnection();
        wireTeam();
      })
      .catch(() => useApp.getState().setAuth('signed-out'));
  }, []);

  if (auth === 'checking') return <div className="center muted" role="status">Connecting to CIC…</div>;
  if (auth === 'signed-out') return <SignIn />;
  return currentProjectId ? <Shell /> : <StartScreen />;
}
