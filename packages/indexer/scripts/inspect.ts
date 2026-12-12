import fs from 'node:fs';
import path from 'node:path';
import { extractFile } from '../src/index.js';
// Dev tool: print the snippets, refs and imports the indexer extracts.
// Usage: npx tsx scripts/inspect.ts <dir> <file...>
const dir = process.argv[2]!;
for (const f of process.argv.slice(3)) {
  const text = fs.readFileSync(path.join(dir, f), 'utf8');
  const r = await extractFile(f, text);
  if (!r) { console.log(`#### ${f}: not indexed`); continue; }
  console.log(`#### ${f} [${r.lang}/${r.parser}]`);
  for (const s of r.snippets) {
    const par = s.parentId ? r.snippets.find(p => p.id === s.parentId)?.qualifiedName : '';
    const code = text.slice(s.startIndex, s.endIndex);
    console.log(`  ${s.kind.padEnd(9)} ${s.qualifiedName.padEnd(28)} L${s.startLine + 1}-${s.endLine + 1}${par ? '  ^' + par : ''}${s.receiver ? '  recv=' + s.receiver : ''}  | ${JSON.stringify(code.slice(0, 40))}`);
  }
  const byS = (id: string) => r.snippets.find(s => s.id === id)?.qualifiedName;
  console.log('  refs:', r.refs.map(x => `${byS(x.snippetId)}->${x.name}${x.kind === 'type' ? ':T' : ''}`).join(' '));
  console.log('  imports:', r.imports.map(x => `${byS(x.snippetId)}<-${x.source}`).join(' '));
}
