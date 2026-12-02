// The dark bar across the top of every page, joined to the sidebar: where you are, in bold (breadcrumbs without
// Home), then the page's own controls (pages put them there with <TopBarSlot>). On phones it also holds the menu.
import { Link } from 'react-router-dom';
import { useCrumbs, useSetSlot } from './pageChrome.tsx';

export { CrumbProvider, TopBarSlot, useCrumb } from './pageChrome.tsx';

export function TopBar({ onMenu }: { onMenu: () => void }) {
  const crumbs = useCrumbs();
  const setSlot = useSetSlot();
  return (
    <header className="no-print flex min-h-[52px] shrink-0 flex-wrap items-center gap-x-4 gap-y-2 bg-[#151517] px-4 py-2 text-white md:px-6">
      <button onClick={onMenu} className="rounded-lg p-1.5 text-zinc-300 hover:bg-white/10 md:hidden" aria-label="Menu">☰</button>
      <nav aria-label="Breadcrumb" className="min-w-0 shrink-0">
        <ol className="flex min-w-0 items-center gap-2 text-[17px] tracking-tight">
          {crumbs.map((c, i) => {
            const last = i === crumbs.length - 1;
            return (
              <li key={i} className="flex min-w-0 items-center gap-2">
                {i > 0 && <span className="text-zinc-600" aria-hidden>/</span>}
                {last || !c.to
                  ? <span className="truncate font-bold text-zinc-100" aria-current="page">{c.label}</span>
                  : <Link to={c.to} className="truncate font-semibold text-zinc-500 transition hover:text-zinc-200">{c.label}</Link>}
              </li>
            );
          })}
        </ol>
      </nav>
      {/* The page's own controls land here. Ordinary (outlined) buttons take a dark style up here; the green ones stay green. */}
      <div ref={setSlot} className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-2 gap-y-2
        [&_button.border-line:hover]:bg-white/20 [&_button.border-line]:border-white/15 [&_button.border-line]:bg-white/10 [&_button.border-line]:text-white [&_button.border-line]:shadow-none" />
    </header>
  );
}
