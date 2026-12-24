import { useEffect, useRef } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";

const REPO = "https://github.com/sibrahimpa1/ai-fintech-platform";
const NAV: [string, string][] = [
  ["/", "Queue"], ["/networks", "Networks"], ["/customers", "Customers"], ["/fraud-policy", "Fraud policy"],
  ["/documents", "Documents"], ["/settings", "Settings"],
];

/** Work fills the screen; navigation is a command bar at the foot of it, driven by the keys 1 to 6. */
export default function Shell() {
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const menu = useRef<HTMLDetailsElement>(null);
  const isOn = (to: string) => (to === "/" ? pathname === "/" || pathname.startsWith("/cases") : pathname.startsWith(to));
  useEffect(() => {
    menu.current?.removeAttribute("open");
    document.title = `${NAV.find(([to]) => (to === "/" ? pathname === "/" || pathname.startsWith("/cases") : pathname.startsWith(to)))?.[1] ?? "Queue"} · Ledgerline`;
  }, [pathname]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") menu.current?.removeAttribute("open");
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select")) return;
      const to = NAV[Number(e.key) - 1]?.[0];
      if (to) navigate(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);
  return (
    <div className="flex h-full flex-col">
      <a href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }} className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-mark focus:p-2">Skip to content</a>
      <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto"><Outlet /></main>
      <footer className="night relative flex shrink-0 flex-wrap items-stretch">
        <div className="flex items-center gap-2 px-3 font-semibold max-md:py-1.5"><img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="size-5" />Ledgerline</div>
        <nav aria-label="Main" className="flex max-md:order-last max-md:w-full max-md:justify-between">
          {NAV.map(([to, text], i) => (
            <NavLink key={to} to={to} aria-current={isOn(to) ? "page" : undefined} aria-keyshortcuts={String(i + 1)}
              className={`flex h-10 shrink-0 items-center gap-2 px-3 -outline-offset-2 max-md:px-1.5 max-md:text-[13px] ${isOn(to) ? "marked font-medium" : "hover:bg-sheet"}`}>
              <kbd className="font-mono text-sm text-mute max-md:hidden">{i + 1}</kbd>{text}
            </NavLink>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3 pr-1">
          {user?.demo && <a href={REPO} target="_blank" rel="noreferrer" className="text-sm text-mute underline underline-offset-2 hover:text-ink">Demo data</a>}
          <details ref={menu}>
            <summary className="flex h-10 list-none items-center px-2 hover:bg-sheet max-md:h-8 [&::-webkit-details-marker]:hidden">{user?.name}</summary>
            <div className="absolute bottom-full right-0 z-40 w-60 bg-sheet">
              <div className="px-3 py-2 text-sm text-mute"><span className="capitalize">{user?.role}</span><br /><span className="break-all">{user?.email}</span></div>
              <button className="h-10 w-full px-3 text-left hover:bg-mark hover:text-page" onClick={logout}>Switch user</button>
              {__DEMO__ && <button className="h-10 w-full px-3 text-left hover:bg-mark hover:text-page" onClick={() => void import("../demo/index.ts").then((d) => d.reset())}>Reset demo</button>}
            </div>
          </details>
        </div>
      </footer>
    </div>
  );
}
