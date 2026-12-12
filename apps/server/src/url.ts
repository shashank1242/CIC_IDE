/** `npm run url`: print the sign-in link of the running daemon again (e.g. after losing the SSH session). */
import { loadConfig } from './config.js';
import { isRunning, readDaemonInfo, signInMessage } from './remote.js';

const config = loadConfig();
const info = readDaemonInfo(config.cicHome);
if (!info || !isRunning(info.pid)) {
  console.error(`No running CIC daemon found (looked in ${config.cicHome}). Start it with: npm start`);
  process.exit(1);
}
console.log(signInMessage({ port: info.port, token: info.token, remote: config.remote ?? false, forwardedPorts: config.forwardedPorts ?? [] }));
