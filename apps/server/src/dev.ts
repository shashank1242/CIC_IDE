// Development entry: also trust the Vite dev server's origin (it proxies /api and /ws to us).
process.env.CIC_DEV_PORT ??= '5173';
await import('./index.js');
