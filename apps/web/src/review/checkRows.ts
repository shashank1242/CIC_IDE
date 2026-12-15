/** Why these checks can't be saved: the first with only a name or only a command. Empty rows are fine. */
export function incompleteCheck(rows: { name: string; command: string }[]): string | null {
  for (const [i, r] of rows.entries()) {
    const name = r.name.trim();
    const command = r.command.trim();
    if (Boolean(name) !== Boolean(command)) return `Not saved: check ${i + 1} (${name || command}) has no ${name ? 'command' : 'name'}.`;
  }
  return null;
}
