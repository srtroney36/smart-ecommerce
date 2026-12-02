// A grid of cards whose contents shrink with the cards: more columns (or a smaller screen) make narrower cards, and
// everything in them (text, spacing, badges, buttons) is drawn a little smaller to match, so a narrow card isn't a
// tall one. The grid is drawn at a scale fitted to its cards' width (CSS zoom): full size from `base` px wide, never
// below `min`. The scale follows the page's width as it changes.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export function FitGrid({ className, base = 320, min = 0.84, children }: { className: string; base?: number; min?: number; children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  useLayoutEffect(() => {
    const measure = () => {
      const o = outer.current, g = grid.current;
      if (!o || !g) return;
      const cs = getComputedStyle(g);
      const cols = cs.gridTemplateColumns.split(' ').filter(Boolean).length || 1;
      const gap = 12; // the cards' gap, as it looks
      const card = (o.clientWidth - gap * (cols - 1)) / cols;
      const z = Math.round(Math.min(1, Math.max(min, card / base)) * 100) / 100;
      setZoom((cur) => (cur === z ? cur : z));
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (outer.current) ro.observe(outer.current);
    return () => ro.disconnect();
  }, [className, base, min]);
  return (
    <div ref={outer}>
      <div ref={grid} className={className} style={zoom < 1 ? { zoom } : undefined}>{children}</div>
    </div>
  );
}
