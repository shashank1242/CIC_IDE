import { useLayoutEffect, useRef } from 'react';
import { cut } from '@cic/protocol';

/** Words in the room there is (set by the class): as many as fit, up to the end of a sentence or a word, never to the middle of one. */
export function Fit({ text, className }: { text: string; className: string }) {
  const el = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const p = el.current!;
    let width = -1;
    const fit = () => {
      width = p.clientWidth;
      p.textContent = cut(text, text.length);
      const over = () => p.scrollHeight > p.clientHeight + 1;
      if (!width || !over()) return;
      let fits = 0;
      for (let no = text.length; no - fits > 1; ) {
        const n = (fits + no) >> 1;
        p.textContent = cut(text, n);
        if (over()) no = n;
        else fits = n;
      }
      p.textContent = cut(text, fits);
    };
    fit();
    const o = new ResizeObserver(() => p.clientWidth !== width && fit());
    o.observe(p);
    // Measured with the wrong letters if the app's own weren't there yet.
    if (document.fonts.status !== 'loaded') void document.fonts.ready.then(fit);
    return () => o.disconnect();
  }, [text]);
  // A span, so it can stand inside a button or a line of text.
  return <span className={`fit ${className}`} ref={el} />;
}
