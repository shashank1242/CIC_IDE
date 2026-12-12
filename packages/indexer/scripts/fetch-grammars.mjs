#!/usr/bin/env node
// Download the pinned tree-sitter grammars listed in grammars.lock.json.
//
//   node scripts/fetch-grammars.mjs               fetch missing grammars, verify sha256
//   node scripts/fetch-grammars.mjs --update-lock (maintainers) record sha256 of what npm serves
//
// Uses `npm pack`, which checks the tarball against the registry's integrity hash,
// then extracts only the needed .wasm and LICENSE files in-process (no install
// scripts run, no external tar). Each wasm must match the sha256 in the lock file.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lockPath = path.join(pkgDir, 'grammars.lock.json');
const outDir = path.join(pkgDir, 'grammars');
const licenseDir = path.join(outDir, 'licenses');
const updateLock = process.argv.includes('--update-lock');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function npmPack(spec, dest) {
  const args = ['pack', spec, '--pack-destination', dest, '--json', '--ignore-scripts'];
  // Run npm's JS entry with our own node binary: no shell, so no argument injection.
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  const npmCli = candidates.find((c) => c && c.endsWith('.js') && fs.existsSync(c));
  const res = npmCli
    ? spawnSync(process.execPath, [npmCli, ...args], { encoding: 'utf8' })
    : spawnSync('npm', args, { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`npm pack ${spec} failed:\n${res.stderr}`);
  const info = JSON.parse(res.stdout)[0];
  return path.join(dest, info.filename);
}

/** Minimal tar reader: returns Map<path, Buffer> of regular files matching `want`. */
function untar(gz, want) {
  const buf = zlib.gunzipSync(gz);
  const out = new Map();
  let off = 0;
  let paxPath = null;
  let longName = null;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const str = (a, b) => header.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(str(124, 136).trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 48);
    const prefix = str(345, 500);
    let name = prefix ? `${prefix}/${str(0, 100)}` : str(0, 100);
    const body = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      for (const rec of body.toString('utf8').split('\n')) {
        const m = /^\d+ path=(.*)$/.exec(rec);
        if (m) paxPath = m[1];
      }
      continue;
    }
    if (type === 'L') {
      longName = body.toString('utf8').replace(/\0.*$/s, '');
      continue;
    }
    if (paxPath) name = paxPath;
    if (longName) name = longName;
    paxPath = null;
    longName = null;
    if ((type === '0' || type === '\0') && want(name)) out.set(name, Buffer.from(body));
  }
  return out;
}

function main() {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  fs.mkdirSync(licenseDir, { recursive: true });

  const todo = lock.grammars.filter((g) => {
    const p = path.join(outDir, `${g.lang}.wasm`);
    if (updateLock || !g.sha256 || !fs.existsSync(p)) return true;
    return sha256(fs.readFileSync(p)) !== g.sha256;
  });
  if (todo.length === 0) {
    console.log(`grammars: all ${lock.grammars.length} present and verified`);
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-grammars-'));
  try {
    const bySpec = new Map();
    for (const g of todo) {
      const spec = `${g.package}@${g.version}`;
      if (!bySpec.has(spec)) bySpec.set(spec, []);
      bySpec.get(spec).push(g);
    }
    for (const [spec, entries] of bySpec) {
      process.stdout.write(`grammars: ${spec} … `);
      const tgz = npmPack(spec, tmp);
      const wanted = new Set(entries.map((g) => `package/${g.file}`));
      const files = untar(fs.readFileSync(tgz), (n) => wanted.has(n) || /^package\/LICEN[CS]E(\.\w+)?$/i.test(n));
      for (const g of entries) {
        const data = files.get(`package/${g.file}`);
        if (!data) throw new Error(`${spec} does not contain ${g.file}`);
        const digest = sha256(data);
        if (updateLock) g.sha256 = digest;
        else if (!g.sha256) throw new Error(`No sha256 pinned for ${g.lang}; run with --update-lock first`);
        else if (digest !== g.sha256) {
          throw new Error(`sha256 mismatch for ${g.lang} (${spec}): expected ${g.sha256}, got ${digest}`);
        }
        fs.writeFileSync(path.join(outDir, `${g.lang}.wasm`), data);
      }
      const license = [...files.keys()].find((n) => /LICEN[CS]E/i.test(n));
      if (license) {
        const safe = spec.replace(/[^a-zA-Z0-9.@-]+/g, '_');
        fs.writeFileSync(path.join(licenseDir, `${safe}.LICENSE`), files.get(license));
      }
      console.log('ok');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (updateLock) {
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
    console.log('grammars: lock file updated');
  }
}

try {
  main();
} catch (err) {
  console.error(`\ngrammars: ${err.message}`);
  process.exit(1);
}
