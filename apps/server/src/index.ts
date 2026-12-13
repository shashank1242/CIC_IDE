import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from './app.js';
import { loadConfig } from './config.js';
import { cicAnswers, runningDaemon, signInMessage } from './remote.js';

async function main() {
  const config = loadConfig();
  // Read once; nothing CIC starts (git hooks, checks, agents) should inherit the sign-in token.
  delete process.env.CIC_TOKEN;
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

  // A second daemon on the same state folder would fight the first over it.
  const other = await runningDaemon(config.cicHome);
  if (other) {
    console.error(`\n  CIC is already running at http://127.0.0.1:${other.port}/ (process ${other.pid}).\n  Open that address, or run "npm run url" to see its sign-in link again.\n`);
    process.exit(1);
  }

  let printLink = () => {};
  config.printLink = () => printLink();
  const server = await createServer(config);
  let port: number;
  try {
    port = await server.listen();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    const who = (await cicAnswers(config.port)) ? 'another CIC (with a different CIC_HOME)' : 'another program';
    console.error(`\n  Port ${config.port} is already used by ${who}.\n  Stop it, or start CIC on another port by setting CIC_PORT, for example CIC_PORT=${config.port + 1}.\n`);
    process.exit(1);
  }

  // `npm run url` and a second start find the running daemon through this file. The token stays out of it.
  const daemonFile = path.join(config.cicHome, 'daemon.json');
  fs.writeFileSync(
    daemonFile,
    JSON.stringify({ pid: process.pid, port }, null, 2),
    { mode: 0o600 },
  );
  // A file left by a crashed run keeps its old mode: make sure it's private now.
  if (process.platform !== 'win32') fs.chmodSync(daemonFile, 0o600);

  const uiPort = config.webDist ? port : (config.extraAllowedPorts[0] ?? port);
  // Printed to the terminal only. Opening this URL signs the browser in.
  printLink = () => console.log(signInMessage({ port: uiPort, token: server.token, remote: config.remote ?? false, forwardedPorts: config.forwardedPorts ?? [] }));
  printLink();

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
  // Say why, instead of just disappearing with everyone's agents.
  process.on('uncaughtException', (err) => {
    console.error('\n  CIC stopped because of an unexpected error. Please report this:\n', err);
    try {
      fs.rmSync(daemonFile, { force: true });
    } finally {
      process.exit(1);
    }
  });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
