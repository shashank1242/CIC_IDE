/**
 * `npm run url`: ask the running daemon to print its sign-in link again. The link appears in
 * the terminal CIC runs in, not here: anything that can run this command (an agent, say)
 * must not be able to sign in as the owner with it.
 */
import { loadConfig } from './config.js';
import { requestLink, runningDaemon } from './remote.js';

const config = loadConfig();
const info = await runningDaemon(config.cicHome);
if (!info) {
  console.error(`No running CIC found (looked in ${config.cicHome}). Start it with: npm start`);
  process.exit(1);
}
if (!(await requestLink(info.port))) {
  console.error('CIC is running but did not print its link. Wait a few seconds and try again.');
  process.exit(1);
}
console.log('The sign-in link is now in the terminal (or log file) where CIC is running.');
