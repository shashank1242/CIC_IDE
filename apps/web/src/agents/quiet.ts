import type { Terminal } from '@xterm/xterm';

/**
 * A browser terminal only passes on what a person does. Programs also ask their terminal questions, and xterm would
 * answer them as if someone had typed: taking the pane from a teammate, holding back text for the agent, and once per
 * open browser (again on every reload, because old output is replayed). CIC's daemon answers those instead.
 */
export function swallowQueries(t: Terminal): void {
  const swallow = () => true;
  const { parser } = t;
  for (const id of [
    { final: 'n' }, // status, cursor position
    { prefix: '?', final: 'n' },
    { final: 'c' }, // what kind of terminal
    { prefix: '>', final: 'c' },
    { prefix: '=', final: 'c' },
    { prefix: '>', final: 'q' }, // its version
    { intermediates: '$', final: 'p' }, // which modes are on
    { prefix: '?', intermediates: '$', final: 'p' },
    { prefix: '?', final: 'u' }, // keyboard protocol
  ]) {
    parser.registerCsiHandler(id, swallow);
  }
  parser.registerDcsHandler({ intermediates: '$', final: 'q' }, swallow); // current settings
  // Colours: setting one still works, asking for one is swallowed.
  for (const code of [4, 10, 11, 12]) parser.registerOscHandler(code, (data) => data.includes('?'));
}

/** Window focus reports, and the mouse passing over without a button: not somebody using the pane. */
const PASSING_BY = /^(\x1b\[[IO])+$|^\x1b\[<(3[5-9]|[45]\d|6[0-3]);\d+;\d+[Mm]$/;

export const isPassingBy = (data: string): boolean => PASSING_BY.test(data);
