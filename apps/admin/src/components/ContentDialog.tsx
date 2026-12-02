// A window that opens over the page's white area (right of the sidebar, under the top bar) and centres itself there,
// not on the whole screen: it reads as part of the page you're on. The rest of the screen is dimmed behind it. On a
// phone (no sidebar) that area is the whole screen anyway.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { clsx } from './ui.tsx';

type Rect = { left: number; top: number; width: number; height: number };
const whole = (): Rect => ({ left: 0, top: 0, width: window.innerWidth, height: window.innerHeight });

// Where the white area is now, following the sidebar opening and closing and the window resizing.
export function useContentRect(): Rect {
  const [r, setR] = useState<Rect>(whole);
  useLayoutEffect(() => {
    const el = document.querySelector<HTMLElement>('[data-content-area]');
    const read = () => {
      const b = el?.getBoundingClientRect();
      setR(b && b.width > 320 ? { left: b.left, top: b.top, width: b.width, height: b.height } : whole());
    };
    read();
    const ro = el ? new ResizeObserver(read) : null;
    if (el) ro!.observe(el);
    window.addEventListener('resize', read);
    return () => { ro?.disconnect(); window.removeEventListener('resize', read); };
  }, []);
  return r;
}

export function ContentDialog({ label, onClose, children, maxWidth = 920, className }: {
  label: string; onClose?: () => void; children: ReactNode; maxWidth?: number; className?: string;
}) {
  const r = useContentRect();
  const ref = useRef<HTMLDivElement>(null);
  const gap = r.width < 700 ? 8 : 20;
  // Focused on open, so ⌘V and Esc work straight away.
  useEffect(() => { ref.current?.focus({ preventScroll: true }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="fixed inset-0 z-50 bg-obsidian/45 backdrop-blur-[1.5px]" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="absolute flex items-center justify-center" style={{ left: r.left + gap, top: r.top + gap, width: r.width - gap * 2, height: r.height - gap * 2 }}
        onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
        <div ref={ref} role="dialog" aria-modal aria-label={label} tabIndex={-1}
          className={clsx('relative flex max-h-full w-full flex-col overflow-hidden rounded-2xl bg-canvas shadow-2xl outline-none ring-1 ring-black/5', className)}
          style={{ maxWidth }}>
          {children}
        </div>
      </div>
    </div>
  );
}
