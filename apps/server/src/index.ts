import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from './app.js';
import { loadConfig } from './config.js';
import { signInMessage } from './remote.js';

async function main() {
  const config = loadConfig();
  if (config.remote) {
    // Nobody can answer a credential window on a headless machine: let git fail fast
    // with a clear message instead (this also applies to agents' git in the panes).
    process.env.GCM_INTERACTIVE ??= 'never';
    process.env.GIT_TERMINAL_PROMPT ??= '0';
  }
  if (config.webDist === null) {
    // Serve the built UI when it exists next to us (production layout).
    const builtWeb = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
    if (fs.existsSync(path.join(builtWeb, 'index.html'))) config.webDist = builtWeb;
  }

  const server = await createServer(config);
  const port = await server.listen();

  // Local tools (the MCP proxy, CLI) find the running daemon through this file.
  const daemonFile = path.join(config.cicHome, 'daemon.json');
  fs.writeFileSync(
    daemonFile,
    JSON.stringify({ pid: process.pid, port, token: server.token }, null, 2),
    { mode: 0o600 },
  );
  // A file left by a crashed run keeps its old mode: make sure it's private now.
  if (process.platform !== 'win32') fs.chmodSync(daemonFile, 0o600);

  const uiPort = config.webDist ? port : (config.extraAllowedPorts[0] ?? port);
  // Printed to the terminal only. Opening this URL signs the browser in.
  console.log(signInMessage({ port: uiPort, token: server.token, remote: config.remote ?? false, forwardedPorts: config.forwardedPorts ?? [] }));

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    try {
      fs.rmSync(daemonFile, { force: true });
      await server.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
