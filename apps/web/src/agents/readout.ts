import type { IBuffer } from '@xterm/xterm';

/** Lines and corners programs draw: noise when read aloud. */
const DRAWN = /[─━═│┃║╭╮╰╯┌┐└┘├┤┬┴┼╔╗╚╝▔▁]+/g;

/** The last lines of a terminal as plain text: what wrapped is one line again, and frames are left out. */
export function readable(b: Pick<IBuffer, 'length' | 'getLine'>, max: number): string[] {
  const out: string[] = [];
  for (let y = Math.max(0, b.length - max); y < b.length; y++) {
    const line = b.getLine(y);
    if (!line) continue;
    const text = line.translateToString(true);
    if (line.isWrapped && out.length) out[out.length - 1] += text;
    else out.push(text);
  }
  const lines = out.map((l) => ({ text: l.replace(DRAWN, ' ').trimEnd(), frame: l.trim() !== '' && l.replace(DRAWN, '').trim() === '' })).filter((l) => !l.frame).map((l) => l.text);
  while (lines.length && !lines.at(-1)) lines.pop();
  // Never two empty lines in a row, and none at the start.
  return lines.filter((l, i) => l !== '' || (i > 0 && lines[i - 1] !== ''));
}

/** Shows `lines` in `el`, touching only those that changed, so that reading along is not thrown off. */
export function show(el: HTMLElement, lines: string[]): void {
  lines.forEach((text, i) => {
    const row = el.children[i] ?? el.appendChild(document.createElement('div'));
    const want = text || ' ';
    if (row.textContent !== want) row.textContent = want;
  });
  while (el.children.length > lines.length) el.lastElementChild!.remove();
}
