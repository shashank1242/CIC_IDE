import { useEffect, useRef } from 'react';
import type { UniverseGraph } from '@cic/protocol';
import { categorical } from './model';
import type { UniverseViewport } from './viewport';

const SIZE = 168;

/** Overview of all galaxies with the current viewport; click to jump there. */
export function Minimap({ data, renderer, tick }: { data: UniverseGraph; renderer: UniverseViewport | null; tick: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const extent = (data.maxDepth + 1.2) * data.ringGap;

  useEffect(() => {
    const c = canvas.current;
    if (!c || !renderer) return;
    const ctx = c.getContext('2d')!;
    const dpr = window.devicePixelRatio || 1;
    c.width = SIZE * dpr;
    c.height = SIZE * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    const view = renderer.viewportBounds();
    // Everything is on screen already: a small copy of it would only cover things.
    const all = view !== null && data.galaxies.every((g) => g.x >= view.x0 && g.x <= view.x1 && g.y >= view.y0 && g.y <= view.y1);
    c.style.display = all ? 'none' : '';
    const sx = (x: number) => SIZE / 2 + (x / extent) * (SIZE / 2);
    const yUp = view?.yUp ?? true;
    const sy = (y: number) => SIZE / 2 + ((yUp ? -y : y) / extent) * (SIZE / 2);

    ctx.strokeStyle = '#262b37';
    for (let d = 1; d <= data.maxDepth; d++) {
      ctx.beginPath();
      ctx.arc(SIZE / 2, SIZE / 2, ((d * data.ringGap) / extent) * (SIZE / 2), 0, Math.PI * 2);
      ctx.stroke();
    }
    // In a very large project the biggest galaxies would otherwise cover everything.
    const scale = Math.min(0.7, 13 / Math.sqrt(Math.max(1, ...data.galaxies.map((g) => g.size))));
    for (const g of data.galaxies) {
      ctx.fillStyle = categorical(g.id);
      ctx.globalAlpha = 0.75;
      ctx.beginPath();
      ctx.arc(sx(g.x), sy(g.y), Math.max(1.5, Math.sqrt(g.size) * scale), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(SIZE / 2, SIZE / 2, 2.5, 0, Math.PI * 2);
    ctx.fill();

    if (!view) return; // 3D: no flat viewport to outline
    const x0 = sx(view.x0);
    const x1 = sx(view.x1);
    const y0 = sy(view.yUp ? view.y1 : view.y0);
    const y1 = sy(view.yUp ? view.y0 : view.y1);
    ctx.strokeStyle = '#7cb0ff';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(Math.max(0, x0), Math.max(0, y0), Math.min(SIZE, x1) - Math.max(0, x0), Math.min(SIZE, y1) - Math.max(0, y0));
  }, [data, renderer, tick, extent]);

  function onClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!renderer) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left - SIZE / 2) / (SIZE / 2)) * extent;
    const pyScreen = ((e.clientY - rect.top - SIZE / 2) / (SIZE / 2)) * extent;
    const py = renderer.viewportBounds()?.yUp ?? true ? -pyScreen : pyScreen;
    void renderer.flyToPoint(px, py);
  }

  return <canvas className="minimap" ref={canvas} style={{ width: SIZE, height: SIZE }} onClick={onClick} title="Click to jump there" role="img" aria-label="Map overview" />;
}
