// An ⓘ that shows a short explanation on hover or focus (and tap on a phone): details for those who want them,
// out of the way for everyone else.
import { useState, type ReactNode } from 'react';
import { clsx } from './ui.tsx';

export function Info({ children, className, side = 'top', wide }: { children: ReactNode; className?: string; side?: 'top' | 'bottom'; wide?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <span className={clsx('relative inline-flex align-middle', className)} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button type="button" aria-label="More about this" aria-expanded={open} onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        className="inline-flex h-4 w-4 items-center justify-center rounded-full text-ink-faint transition hover:text-ink-soft focus-visible:text-ink-soft focus-visible:outline-none">
        <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden><circle cx="10" cy="10" r="7.5" /><path d="M10 9v5M10 6.2v.1" strokeLinecap="round" /></svg>
      </button>
      {open && (
        <span role="tooltip" className={clsx('absolute left-1/2 z-[60] -translate-x-1/2 rounded-lg bg-obsidian px-2.5 py-1.5 text-left text-xs font-normal normal-case leading-snug tracking-normal text-white shadow-lg',
          wide ? 'w-72' : 'w-56', side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5')}>{children}</span>
      )}
    </span>
  );
}
