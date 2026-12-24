import {
  BookOpenText, ChevronsUpDown, Ellipsis, LayoutDashboard, ListChecks, LogOut, RotateCcw, Settings, SlidersHorizontal, Users, Waypoints, X, type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, type CaseList } from "../api";
import { useAuth, type DemoUser } from "../auth";
import { useAction, useApi } from "../hooks";
import { ErrorNote, initials, useToast } from "./ui";

export const REPO = "https://github.com/sibrahimpa1/ai-fintech-platform";
const NAV: [string, string, LucideIcon][] = [
  ["/", "Overview", LayoutDashboard], ["/cases", "Cases", ListChecks], ["/networks", "Networks", Waypoints], ["/customers", "Customers", Users],
  ["/fraud-policy", "Fraud policy", SlidersHorizontal], ["/documents", "Documents", BookOpenText], ["/settings", "Settings", Settings],
];
const ON_PHONE = 4;

export function Logo() {
  return <span className="flex items-center gap-3 text-[17px] font-semibold tracking-tight"><img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="size-10 rounded-xl shadow-[0_8px_18px_-8px_#10b981]" />Ledgerline</span>;
}

/** A floating sidebar; on a phone, a bar at the bottom. The keys 1 to 7 switch section. */
export default function Shell() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const isOn = (to: string) => (to === "/" ? pathname === "/" : pathname.startsWith(to));
  const here = NAV.find(([to]) => isOn(to))?.[1] ?? "Overview";
  const cases = useApi<CaseList>("/api/cases?view=mine&limit=1");
  const { reload } = cases;
  useEffect(() => {
    setMenu(false);
    window.scrollTo(0, 0);
    document.title = `${here} · Ledgerline`;
    void reload();
  }, [pathname, here, reload]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(false);
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select")) return;
      const to = NAV[Number(e.key) - 1]?.[0];
      if (to) navigate(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);
  const item = ([to, text, Icon]: (typeof NAV)[number], i: number) => {
    const on = isOn(to), count = to === "/cases" ? cases.data?.counts.mine : 0;
    return (
      <Link key={to} to={to} aria-current={on ? "page" : undefined} aria-keyshortcuts={String(i + 1)}
        className={`relative flex items-center gap-3 rounded-[14px] font-medium transition outline-offset-[-2px] focus-visible:outline-white max-md:min-w-0 max-md:flex-1 max-md:flex-col max-md:gap-1 max-md:px-1 max-md:py-1.5 max-md:text-xs md:min-h-11 md:px-2.5 ${on ? "bg-(image:--fill) text-white shadow-[0_10px_20px_-12px_#10b981]" : "text-[#cfe0d8] hover:bg-white/8"}`}>
        <span className={`grid size-8 place-items-center rounded-[10px] ${on ? "bg-white/18" : "bg-white/7"}`}><Icon className="size-4.5" aria-hidden /></span>{text}
        {!!count && <span className="rounded-full bg-white/18 px-2 py-0.5 text-xs font-semibold text-white max-md:absolute max-md:top-0.5 max-md:left-1/2 max-md:ml-1.5 max-md:bg-[#0f8f68] max-md:px-1.5 max-md:py-0 md:ml-auto" aria-label={`${count} to sign`}>{count}</span>}
      </Link>
    );
  };
  return (
    <div className="md:grid md:grid-cols-[224px_minmax(0,1fr)] lg:grid-cols-[264px_minmax(0,1fr)]">
      <a href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }} className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-xl focus:bg-card focus:px-4 focus:py-2">Skip to content</a>
      <aside className="night sticky top-2.5 z-30 m-2.5 mr-0 flex h-[calc(100dvh-20px)] flex-col gap-1 rounded-[22px] p-3.5 max-md:hidden">
        <Link to="/" className="mb-3 rounded-xl p-1.5 focus-visible:outline-white"><Logo /></Link>
        <nav aria-label="Main" className="flex flex-1 flex-col gap-1 pb-2 [&>:last-child]:mt-auto">{NAV.map(item)}</nav>
        <div className="relative grid gap-2.5">
          {menu && <div className="enter absolute inset-x-0 bottom-full mb-2 rounded-[18px] bg-card p-2 text-ink shadow-pop"><People close={() => setMenu(false)} /></div>}
          <button aria-expanded={menu} onClick={() => setMenu(!menu)} className="flex items-center gap-3 rounded-[14px] bg-white/8 p-2.5 text-left transition hover:bg-white/12 focus-visible:outline-white">
            <span className="avatar bg-white/15 text-white">{initials(user!.name)}</span>
            <span className="min-w-0 flex-1"><span className="block truncate font-medium">{user!.name}</span><span className="block text-xs text-[#a9c4b9] capitalize">{user!.role}</span></span>
            <ChevronsUpDown className="size-4 text-[#a9c4b9]" aria-hidden />
          </button>
          {user!.demo && <a href={REPO} target="_blank" rel="noreferrer" className="px-2 text-xs text-[#a9c4b9] underline underline-offset-4 hover:text-white focus-visible:outline-white">Demo data</a>}
        </div>
      </aside>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1440px] min-w-0 p-8 pb-14 outline-none max-lg:p-6 max-md:px-4 max-md:pt-5 max-md:pb-32"><Outlet /></main>
      <nav aria-label="Main" className="night fixed inset-x-2 bottom-2 z-30 flex gap-0.5 rounded-[22px] p-1.5 shadow-pop md:hidden">
        {NAV.slice(0, ON_PHONE).map(item)}
        <button aria-expanded={menu} onClick={() => setMenu(!menu)} className={`flex min-w-0 flex-1 flex-col items-center gap-1 rounded-[14px] px-1 py-1.5 text-xs font-medium text-[#cfe0d8] focus-visible:outline-white ${menu ? "bg-white/12" : NAV.slice(ON_PHONE).some(([to]) => isOn(to)) ? "bg-(image:--fill) text-white" : ""}`}>
          <span className="grid size-8 place-items-center rounded-[10px] bg-white/7">{menu ? <X className="size-4.5" aria-hidden /> : <Ellipsis className="size-4.5" aria-hidden />}</span>More
        </button>
      </nav>
      {menu && (
        <section aria-label="More" className="enter fixed inset-x-2 bottom-24 z-30 max-h-[calc(100dvh-120px)] overflow-y-auto rounded-[22px] border border-line bg-card p-3 shadow-pop md:hidden">
          <div className="mb-2 grid grid-cols-3 gap-2 border-b border-line pb-3">
            {NAV.slice(ON_PHONE).map(([to, text, Icon]) => <Link key={to} to={to} className="well grid justify-items-center gap-1.5 p-3 text-center text-xs font-medium"><Icon className="size-5 text-accent" aria-hidden />{text}</Link>)}
          </div>
          <People close={() => setMenu(false)} />
          {user!.demo && <a href={REPO} target="_blank" rel="noreferrer" className="link mt-2 inline-block px-2 py-1 text-xs">Demo data</a>}
        </section>
      )}
    </div>
  );
}

/** Who is signed in. In a demo, everyone who could be. */
function People({ close }: { close: () => void }) {
  const { user, login, logout } = useAuth();
  const [people, setPeople] = useState<DemoUser[]>([]);
  const { busy, error, run } = useAction();
  const toast = useToast();
  useEffect(() => { if (user!.demo) api<DemoUser[]>("/api/auth/demo-users").then(setPeople).catch(() => undefined); }, [user]);
  const change = (p: DemoUser) => run(async () => { await login(p.email, p.password); toast(`Signed in as ${p.name}`); close(); });
  return (
    <div>
      {!people.length && <p className="px-2 py-1.5 text-xs break-all text-mute">{user!.email}</p>}
      {people.map((p) => (
        <button key={p.email} disabled={busy || p.email === user!.email} aria-current={p.email === user!.email ? "true" : undefined} onClick={() => change(p)}
          className={`flex w-full items-center gap-2.5 rounded-xl p-2 text-left transition ${p.email === user!.email ? "bg-soft" : "hover:bg-well"}`}>
          <span className="avatar size-8">{initials(p.name)}</span><span className="min-w-0"><span className="block truncate text-sm font-medium">{p.name}</span><span className="block text-xs text-mute capitalize">{p.role}</span></span>
        </button>
      ))}
      <ErrorNote error={error} />
      <div className="mt-1.5 border-t border-line pt-1.5">
        {__DEMO__
          ? <button className="flex min-h-10 w-full items-center gap-2.5 rounded-xl px-3 text-sm font-medium hover:bg-well" onClick={() => void import("../demo/index.ts").then((d) => d.reset())}><RotateCcw className="size-4 text-mute" aria-hidden />Reset demo</button>
          : <button className="flex min-h-10 w-full items-center gap-2.5 rounded-xl px-3 text-sm font-medium hover:bg-well" onClick={logout}><LogOut className="size-4 text-mute" aria-hidden />Sign out</button>}
      </div>
    </div>
  );
}
