import { config } from 'zod';

// The page runs under a CSP without 'unsafe-eval'. Tell zod up front not to try
// compiling validators with Function() (it would fall back anyway, but its probe
// shows up as a CSP violation on every load).
config({ jitless: true });
