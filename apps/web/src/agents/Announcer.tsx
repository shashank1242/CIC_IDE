import { useEffect, useState } from 'react';
import type { Pane } from '@cic/protocol';
import { partName } from '../universe/HandoffDialog';
import { stateOf } from '../universe/level';
import { useAgents } from './store';
import { News, sentence, type Moment } from './news';

const where = (p: Pane) => (p.role === 'worker' ? partName(p.part, '') : p.title);

function look(here: Moment['here']): Moment {
  const s = useAgents.getState();
  return {
    agents: s.panes.filter((p) => p.status === 'running' && p.agent !== 'shell').map((p) => ({ id: p.id, where: where(p), state: stateOf(p, s.screens[p.id], s.notices[p.id]) })),
    handoffs: s.handoffs,
    runs: Object.values(s.runs),
    tasks: s.tasks,
    reports: s.reports,
    here,
  };
}

/** Says what changed, for people who can't see it change. Polite: it waits for a pause. */
export function Announcer() {
  const projectId = useAgents((s) => s.projectId);
  const [text, setText] = useState('');
  useEffect(() => {
    const news = new News((part) => (part === null ? 'you' : partName(part, '')));
    let typedAt = 0;
    let said = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.target instanceof HTMLElement && e.target.closest('.xterm')) typedAt = Date.now();
    };
    window.addEventListener('keydown', onKey, true);
    const t = setInterval(() => {
      const { loaded, activePane } = useAgents.getState();
      if (!loaded) return;
      const out = news.next(look(activePane ? { id: activePane, typing: Date.now() - typedAt < 1500 } : null));
      if (out.length) {
        said = Date.now();
        setText(sentence(out));
      } else if (said && Date.now() - said > 8000) {
        // Not left behind in the page to be read again later; and the same words can be news twice.
        said = 0;
        setText('');
      }
    }, 1000);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      clearInterval(t);
    };
  }, [projectId]);
  return <p className="sr-only" role="status">{text}</p>;
}
