// Stands in for the `claude` CLI in tests. It draws the same screens as the real one
// (a folder-trust question, then an input box) and records what it was told.
const fs = require('fs');
const log = (kind, value) => fs.appendFileSync(process.env.FAKE_AGENT_LOG, `${JSON.stringify({ kind, value, cwd: process.cwd(), pid: process.pid })}\n`);
const draw = (lines) => process.stdout.write(`\x1b[2J\x1b[H${lines.join('\r\n')}`);
const box = '─'.repeat(60);
const composer = (text = '') => draw([' Claude Code (fake)', '', box, `❯ ${text}`, box, '  ? for shortcuts']);
const question = () => draw(['Do you trust the files in this folder?', '', '❯ No, exit', '  Yes, I trust this folder', '', 'enter to confirm · esc to cancel']);

log('start', process.argv.slice(2));
if (process.env.FAKE_AGENT_LOST === '1' && process.argv.includes('--resume')) {
  process.stdout.write('No conversation found with session ID: x\r\n', () => process.exit(1));
  return;
}
let asking = process.env.FAKE_AGENT_ASK === '1';
let pasted = '';
let pasting = false;
// Like real CLIs, flash the input box before the start-up question appears.
composer();
if (asking) setTimeout(question, 60);
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
// A long paste arrives in pieces (on macOS, about 1 KB each), and a marker can be cut between two of them:
// keep an unfinished escape sequence until the rest of it arrives.
let carry = '';
process.stdin.on('data', (chunk) => {
  let data = carry + chunk;
  carry = '';
  const esc = data.lastIndexOf('\x1b');
  if (esc >= 0 && data.length - esc < 6 && !/^\x1b\[(20[01]~|B)/.test(data.slice(esc))) {
    carry = data.slice(esc);
    data = data.slice(0, esc);
  }
  for (const part of data.split(/(\x1b\[200~|\x1b\[201~|\x1b\[B|\r)/)) {
    if (part === '\x1b[200~') pasting = true;
    else if (part === '\x1b[201~') pasting = false;
    else if (pasting) pasted += part;
    else if (part === '\r') {
      if (asking) {
        log('answer', 'enter');
        process.exit(1); // "No, exit" was preselected
      }
      if (pasted) log('prompt', pasted);
      const print = /Print: (.*)/.exec(pasted)?.[1];
      if (print) process.stdout.write(`\r\n${print}\r\n`);
      // Like a real CLI that hit a usage limit: it says so, and stays there until someone presses Enter again.
      const limit = /Limit: (.*)/.exec(pasted)?.[1];
      pasted = '';
      if (limit) draw([' Claude Code (fake)', '', `  ⎿  ${limit}`]);
      else composer();
    } else if (asking && part.includes('y')) {
      asking = false;
      composer();
    } else if (part.includes('Q')) {
      asking = true;
      question();
    }
  }
});
