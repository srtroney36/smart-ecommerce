// The admin's small UI kit: consistent, quiet, readable. Tailwind only.
import clsx from 'clsx';
import { useEffect, useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { TopBarSlot, useCrumbs } from './pageChrome.tsx';

export { clsx };

type Variant = 'primary' | 'dark' | 'secondary' | 'ghost' | 'danger';
export function Button({ variant = 'secondary', size = 'md', loading, className, children, ...p }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md'; loading?: boolean }) {
  return (
    <button
      {...p}
      disabled={p.disabled || loading}
      className={clsx('inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap',
        size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3.5 py-2 text-sm',
        variant === 'primary' && 'bg-brand-lime text-brand-limeFg font-semibold hover:brightness-95 shadow-sm',
        variant === 'dark' && 'bg-obsidian text-obsidian-fg hover:opacity-90 shadow-sm',
        variant === 'secondary' && 'bg-white text-ink border border-line hover:bg-slate-100 shadow-sm',
        variant === 'ghost' && 'text-ink-soft hover:bg-slate-100',
        variant === 'danger' && 'bg-red-600 text-white hover:bg-red-700 shadow-sm', className)}
    >
      {loading && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />}
      {children}
    </button>
  );
}

const field = 'w-full rounded-lg border border-line bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand-lime/25 disabled:bg-slate-50';
export const Input = ({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={clsx(field, className)} />;
export const Textarea = ({ className, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className={clsx(field, 'min-h-[80px]', className)} />;
export const Select = ({ className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={clsx(field, 'pr-8', className)}>{children}</select>;

export function Field({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={clsx('block space-y-1', className)}>
      <span className="text-xs font-medium text-ink-soft">{label}</span>
      {children}
      {hint && <span className="block text-xs text-ink-mute">{hint}</span>}
    </label>
  );
}

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  return (
    <label className={clsx('flex items-start gap-3', disabled ? 'opacity-50' : 'cursor-pointer')}>
      <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
        className={clsx('mt-0.5 relative h-5 w-9 shrink-0 rounded-full transition', checked ? 'bg-brand-lime' : 'bg-slate-300')}>
        <span className={clsx('absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition', checked ? 'left-[18px]' : 'left-0.5')} />
      </button>
      {(label || hint) && <span><span className="block text-sm">{label}</span>{hint && <span className="block text-xs text-ink-mute">{hint}</span>}</span>}
    </label>
  );
}

export function Card({ title, actions, children, className, padded = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; padded?: boolean }) {
  return (
    <section className={clsx('rounded-xl border border-line bg-white shadow-sm', className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h3 className="text-sm font-semibold">{title}</h3>
          <div className="flex items-center gap-2">{actions}</div>
        </header>
      )}
      <div className={clsx(padded && 'p-4')}>{children}</div>
    </section>
  );
}

const TONES = {
  grey: 'bg-slate-100 text-slate-700', blue: 'bg-sky-50 text-sky-800', green: 'bg-[#EAF9D6] text-[#2F5B06]', orange: 'bg-amber-50 text-amber-800',
  red: 'bg-red-50 text-red-700', purple: 'bg-purple-50 text-purple-700', brand: 'bg-brand-soft text-brand-dark ring-1 ring-inset ring-brand-border/70',
} as const;
export type Tone = keyof typeof TONES;
export const Badge = ({ tone = 'grey', children, className }: { tone?: Tone; children: ReactNode; className?: string }) =>
  <span className={clsx('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap', TONES[tone], className)}>{children}</span>;

export function PageHeader({ title, subtitle, actions, back }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: ReactNode }) {
  const crumbs = useCrumbs();
  // A section's own page (Customers, Products, Home…), or a title that just repeats the bar's crumb (a customer's name):
  // the bar's bold crumb is the title, the subtitle and buttons go up beside it, and nothing is left to show here.
  if (crumbs.length === 1 || (typeof title === 'string' && title === crumbs[crumbs.length - 1]?.label)) {
    return (
      <TopBarSlot>
        {subtitle && <span className="mr-auto truncate text-[13px] text-zinc-400">{subtitle}</span>}
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </TopBarSlot>
    );
  }
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        {back}
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-ink-mute">{subtitle}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </div>
  );
}

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-obsidian/45 p-4 pt-[8vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal aria-labelledby={titleId} className={clsx('w-full rounded-xl bg-white shadow-xl', wide ? 'max-w-3xl' : 'max-w-lg')}>
        <header className="flex items-center justify-between border-b border-line px-5 py-3">
          <h3 id={titleId} className="font-semibold">{title}</h3>
          <button onClick={onClose} className="rounded p-1 text-ink-mute hover:bg-slate-100" aria-label="Close">✕</button>
        </header>
        <div className="max-h-[70vh] overflow-y-auto p-5">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: ReactNode; count?: number | null; hint?: ReactNode }[] }) {
  return (
    <div className="flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t) => (
        <button key={t.value} onClick={() => onChange(t.value)}
          className={clsx('-mb-px flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 text-sm transition',
            value === t.value ? 'border-brand-lime font-semibold text-ink' : 'border-transparent text-ink-mute hover:text-ink')}>
          {t.label}
          {t.count !== undefined && t.count !== null && <span className={clsx('rounded-full px-1.5 text-xs tabular-nums', value === t.value ? 'bg-brand-lime font-semibold text-brand-limeFg' : 'bg-slate-100 text-ink-soft')}>{t.count}</span>}
          {t.hint && <span className="text-xs text-ink-faint">{t.hint}</span>}
        </button>
      ))}
    </div>
  );
}

export const Spinner = ({ className }: { className?: string }) =>
  <div className={clsx('flex justify-center py-10', className)}><span className="h-6 w-6 animate-spin rounded-full border-2 border-brand-lime border-r-transparent" /></div>;

export const Empty = ({ title, children }: { title: ReactNode; children?: ReactNode }) =>
  <div className="py-12 text-center"><p className="font-medium">{title}</p>{children && <div className="mt-1 text-sm text-ink-mute">{children}</div>}</div>;

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{(error as Error).message}</div>;
}

export function Stat({ label, value, hint, tone }: { label: ReactNode; value: ReactNode; hint?: ReactNode; tone?: 'good' | 'bad' }) {
  return (
    <div className="rounded-xl border border-line bg-white p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wide text-ink-mute">{label}</div>
      <div className={clsx('mt-1 text-2xl font-semibold tabular-nums', tone === 'good' && 'text-brand', tone === 'bad' && 'text-red-600')}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-ink-mute">{hint}</div>}
    </div>
  );
}

export function Table({ head, children, className }: { head: ReactNode[]; children: ReactNode; className?: string }) {
  return (
    <div className={clsx('overflow-x-auto', className)}>
      <table className="w-full text-sm">
        <thead><tr className="border-b border-line text-left text-xs uppercase tracking-wide text-ink-mute">{head.map((h, i) => <th key={i} className="px-4 py-2.5 font-medium">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
    </div>
  );
}
export const Td = ({ children, className, ...p }: { children?: ReactNode; className?: string; colSpan?: number }) => <td {...p} className={clsx('px-4 py-2.5 align-middle', className)}>{children}</td>;
