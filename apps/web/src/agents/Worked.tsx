import { useEffect, useState } from 'react';
import type { Task } from '@cic/protocol';
import { Icon } from '../ui/Icon';
import { workedFor } from './duration';

/** How long agents have worked on a task. Counts up while one is at it. */
export function Worked({ task }: { task: Task }) {
  const { workingSince } = task;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (workingSince === null) return;
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, [workingSince]);
  const time = workedFor(task, now);
  if (!time) return null;
  return (
    <span className="worked meta" title="How long agents have worked on this task">
      <Icon name="clock" size={12} /><span className="sr">Worked on for </span>{time}
    </span>
  );
}
