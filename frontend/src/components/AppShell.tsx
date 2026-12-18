import { Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { ChangePasswordDialog } from "@/components/ChangePasswordDialog";
import { NotificationBell } from "@/components/NotificationBell";
import { MobileRequiredDialog } from "@/components/PasswordOtp";
import { MonthExtBanner } from "@/components/MonthExtBanner";
import { ArrowLeft, Inbox, ListChecks, BadgePercent, Bot, CalendarClock, Database, Calculator as CalcIcon, ClipboardList, SlidersHorizontal, BarChart3, ChevronDown, FileText, FolderOpen, Landmark, Globe, FileStack, Gauge, KeyRound, LayoutDashboard, LayoutGrid, LogOut, Menu, Percent, ReceiptText, Scale, Search, Settings, ShieldCheck, UploadCloud, Users, Wallet, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Toaster } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ROLE_LABEL, canPartnerStatements, canPremiumRecon, useMe } from "@/lib/auth";
import { endSession, startIdleLogout } from "@/lib/session";
import { cn } from "@/lib/utils";
import type { Role } from "@/lib/types";

type NavItem = { to: string; label: string; icon: typeof LayoutDashboard; roles: Role[]; testId: string; group: string; noActive?: boolean };
const GROUPS: { key: string; label: string; icon: typeof LayoutDashboard }[] = [
  { key: "overview", label: "Overview", icon: LayoutGrid },
  { key: "policy", label: "Policy Operations", icon: FileText },
  { key: "quotes", label: "Quotations", icon: CalcIcon },
  { key: "commission", label: "Commission & Payments", icon: Percent },
  { key: "admin", label: "Administration", icon: Settings },
  { key: "reports", label: "Reports & Storage", icon: FolderOpen },
];
const NAV_GROUP: Record<string, string> = {
  "nav-dashboard": "overview", "nav-upload": "policy", "nav-policies": "policy", "nav-portals": "policy",
  "nav-calculator": "quotes", "nav-calc-compare": "quotes", "nav-quote-requests": "quotes", "nav-policy-queue": "quotes", "nav-calc-quotes": "quotes", "nav-calc-analysis": "quotes", "nav-ai": "quotes",
  "nav-commission": "commission", "nav-agent-rate-card": "commission", "nav-my-rates": "commission", "nav-outstanding": "commission", "nav-cheques": "commission", "nav-recon": "commission",
  "nav-onspot": "commission", "nav-statements": "commission", "nav-partner-statements": "commission", "nav-calc-masters": "admin", "nav-inspection-rules": "admin", "nav-rate-memory": "admin", "nav-users": "admin", "nav-login-activity": "admin", "nav-month-ext": "admin", "nav-reports": "reports", "nav-usage": "reports",
};
const NAV_ORDER = ["nav-dashboard", "nav-upload", "nav-policies", "nav-portals", "nav-calculator", "nav-calc-compare", "nav-quote-requests", "nav-policy-queue", "nav-calc-quotes", "nav-calc-analysis", "nav-ai", "nav-commission", "nav-agent-rate-card",
  "nav-my-rates", "nav-outstanding", "nav-cheques", "nav-recon", "nav-partner-statements", "nav-onspot", "nav-statements", "nav-calc-masters", "nav-inspection-rules", "nav-rate-memory", "nav-users", "nav-login-activity", "nav-month-ext", "nav-reports", "nav-usage"];
const NAV_RAW: Omit<NavItem, "group">[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, roles: ["admin", "agent", "backoffice"], testId: "nav-dashboard" },
  { to: "/upload", label: "Upload & OCR", icon: UploadCloud, roles: ["admin", "agent", "backoffice"], testId: "nav-upload" },
  { to: "/policies", label: "Policy MIS", icon: FileStack, roles: ["admin", "agent", "backoffice"], testId: "nav-policies" },
  { to: "/portals", label: "Insurer Portals & OTP", icon: Globe, roles: ["admin", "agent", "backoffice"], testId: "nav-portals" },
  { to: "/outstanding", label: "Partner Outstanding", icon: Wallet, roles: ["admin", "agent", "backoffice"], testId: "nav-outstanding" },
  { to: "/cheques", label: "Cheque Status", icon: Wallet, roles: ["admin", "agent", "backoffice", "accounts"], testId: "nav-cheques" },
  { to: "/calculator", label: "Quick Quote Request", icon: CalcIcon, roles: ["admin", "agent", "backoffice"], testId: "nav-calculator" },
  { to: "/calculator/compare", label: "Motor Insurance Calculator", icon: CalcIcon, roles: ["admin", "agent", "backoffice"], testId: "nav-calc-compare" },
  { to: "/quote-requests", label: "Quote Requests", icon: Inbox, roles: ["admin", "agent", "backoffice"], testId: "nav-quote-requests" },
  { to: "/policy-queue", label: "Policy Queue", icon: ListChecks, roles: ["admin", "agent", "backoffice"], testId: "nav-policy-queue" },
  { to: "/inspection-rules", label: "Inspection Rules", icon: ShieldCheck, roles: ["admin"], testId: "nav-inspection-rules" },
  { to: "/calculator/quotes", label: "Quote List", icon: ClipboardList, roles: ["admin", "agent", "backoffice"], testId: "nav-calc-quotes" },
  { to: "/calculator/analysis", label: "Quote Analysis", icon: BarChart3, roles: ["admin", "agent", "backoffice"], testId: "nav-calc-analysis" },
  { to: "/calculator/masters", label: "Calculator Masters", icon: SlidersHorizontal, roles: ["admin"], testId: "nav-calc-masters" },
  { to: "/calculator/memory", label: "Quote Memory Manager", icon: Database, roles: ["admin"], testId: "nav-calc-memory" },
  { to: "/recon", label: "Premium Recon", icon: Scale, roles: ["admin", "accounts"], testId: "nav-recon" },
  { to: "/partner-statements", label: "Partner Statements", icon: Wallet, roles: ["admin", "accounts"], testId: "nav-partner-statements" },
  { to: "/onspot", label: "On-Spot Bank Check", icon: Landmark, roles: ["admin"], testId: "nav-onspot" },
  { to: "/statements", label: "Commission Statements", icon: ReceiptText, roles: ["admin", "agent"], testId: "nav-statements" },
  { to: "/commission", label: "Commission Grid", icon: Percent, roles: ["admin"], testId: "nav-commission" },
  { to: "/my-rates", label: "My Commission Rates", icon: BadgePercent, roles: ["agent"], testId: "nav-my-rates" },
  { to: "/my-rates", label: "Partner Rate Card", icon: BadgePercent, roles: ["admin"], testId: "nav-agent-rate-card" },
  { to: "/usage", label: "Storage & OCR Usage", icon: Gauge, roles: ["admin"], testId: "nav-usage" },
  { to: "/users", label: "Users & Access", icon: Users, roles: ["admin"], testId: "nav-users" },
  { to: "/rate-memory", label: "Insurer Quote Memory", icon: Database, roles: ["admin", "backoffice"], testId: "nav-rate-memory" },
  { to: "/ai", label: "AI Assistant", icon: Bot, roles: ["admin", "agent", "backoffice"], testId: "nav-ai" },
  { to: "/login-activity", label: "Login Activity", icon: ShieldCheck, roles: ["admin"], testId: "nav-login-activity" },
  { to: "/month-extension", label: "Month Extension", icon: CalendarClock, roles: ["admin"], testId: "nav-month-ext" },
  // "Reports" = the dashboard's Reports shortcut (commission statements); not highlighted so Commission Statements stays the active entry
  { to: "/statements", label: "Reports", icon: ReceiptText, roles: ["admin", "agent"], testId: "nav-reports", noActive: true },
];
const NAV: NavItem[] = NAV_RAW.map((n) => ({ ...n, group: NAV_GROUP[n.testId] })).sort((a, b) => NAV_ORDER.indexOf(a.testId) - NAV_ORDER.indexOf(b.testId));

const TITLES: [RegExp, string][] = [
  [/^\/$/, "Dashboard"],
  [/^\/upload/, "Upload & OCR"],
  [/^\/policies\/.+/, "Verification"],
  [/^\/policies/, "Policy MIS"],
  [/^\/users/, "Users & Access"],
  [/^\/outstanding/, "Partner Outstanding"],
  [/^\/usage/, "Storage & OCR Usage"],
  [/^\/commission/, "Commission Grid"],
  [/^\/statements/, "Commission Statements"],
  [/^\/recon/, "Premium Recon"],
  [/^\/partner-statements/, "Partner Statements"],
  [/^\/portals/, "Insurer Portals & OTP"],
  [/^\/onspot/, "On-Spot Bank Check"],
  [/^\/calculator\/quotes/, "Quote List"],
  [/^\/calculator\/masters/, "Calculator Masters"],
  [/^\/calculator\/analysis/, "Quote Analysis"],
  [/^\/calculator$/, "Quick Quote Request"],
  [/^\/calculator/, "Motor Insurance Calculator"],
  [/^\/my-rates/, "Commission Rates"],
];

export default function AppShell() {
  const { data: me, isLoading, isError } = useMe();
  const location = useLocation();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const meId = me?.id;
  useEffect(() => (meId ? startIdleLogout() : undefined), [meId]); // auto sign-out after 15 min idle (startIdleLogout is a module import)
  // sidebar + mobile nav share one role-filtered list
  const navItems = useMemo(
    () => NAV.filter((n) => !me || (n.roles.includes(me.role) && !(n.to === "/portals" && me.role === "backoffice" && me.portal_access === false)
      && !(me.role === "accounts" && n.to !== "/cheques" && ((n.to === "/recon" && !canPremiumRecon(me)) || (n.to === "/partner-statements" && !canPartnerStatements(me)))))),
    [me],
  );
  const [pwOpen, setPwOpen] = useState(false);
  // one section open at a time; every section starts collapsed and closes again after a page is picked
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const scrollFrom = useRef<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false); // mobile
  useEffect(() => { setMenuOpen(false); setOpenGroup(null); scrollFrom.current = null; }, [location.pathname]);
  // Tree-view groups: opening may scroll down to reveal the expanded list; closing smoothly restores the scroll position
  // the user started from. Pure UI — no route change, reload or page-state reset (destination links inside stay links).
  const toggle = (k: string) => {
    const closing = openGroup === k;
    if (closing) {
      setOpenGroup(null);
      if (scrollFrom.current != null) { const y = scrollFrom.current; scrollFrom.current = null; requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "smooth" })); }
      return;
    }
    if (scrollFrom.current == null) scrollFrom.current = window.scrollY;
    setOpenGroup(k);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-testid="nav-group-items-${k}"]`);
      if (el && el.getBoundingClientRect().bottom > window.innerHeight) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }));
  };
  const groups = GROUPS.map((g) => ({ ...g, items: navItems.filter((n) => n.group === g.key) })).filter((g) => g.items.length);
  const link = (n: NavItem) => (
    <NavLink key={n.testId} to={n.to} end={n.to === "/" || n.to === "/calculator"} data-testid={n.testId}
      className={({ isActive }) => cn("relative flex items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13.5px] transition-colors duration-150",
        isActive && !n.noActive ? "bg-[#ECFDF3] font-semibold text-[#166534]" : "text-[#334155] hover:bg-[#F0FDF4] hover:text-[#166534]")}>
      {({ isActive }) => (
        <>
          {isActive && !n.noActive && <span className="absolute inset-y-1 left-0 w-1 rounded-r-full bg-[#16A34A]" />}
          <n.icon className={cn("size-[17px] shrink-0", isActive && !n.noActive ? "text-[#166534]" : "text-[#475569]")} strokeWidth={1.8} />
          {n.label}
        </>
      )}
    </NavLink>
  );

  if (isError) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  // Accounts users only reach the areas Admin granted (Partner Statements / Premium Recon)
  const accountsHome = me?.role === "accounts" ? (navItems.find((n) => n.to === "/partner-statements") ?? navItems[0])?.to ?? null : undefined;
  const accountsBlocked = me?.role === "accounts" && !navItems.some((n) => location.pathname.startsWith(n.to));
  if (accountsBlocked && accountsHome) return <Navigate to={accountsHome} replace />;

  const title = TITLES.find(([rx]) => rx.test(location.pathname))?.[1] ?? "";

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {me && <MobileRequiredDialog me={me} />}
      {me && <ChangePasswordDialog open={pwOpen || me.must_change_password} onOpenChange={setPwOpen} forced={me.must_change_password} />}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 min-w-0 items-center justify-between gap-2 overflow-x-clip border-b border-border bg-white/90 px-6 backdrop-blur-xl">
          <div className="flex min-w-0 items-center gap-3">
            <button type="button" className="rounded p-1.5 text-[#0F2747] md:hidden" onClick={() => setMenuOpen((o) => !o)} aria-label="Menu" data-testid="mobile-menu-button">
              {menuOpen ? <X className="size-5" /> : <Menu className="size-5" />}
            </button>
            <NavLink to="/" className="flex shrink-0 items-center gap-2.5" data-testid="header-logo">
              <span className="grid size-9 place-items-center rounded-xl bg-[#16A34A] shadow-sm"><ShieldCheck className="size-5 text-white" /></span>
              <span className="font-heading text-[18px] font-extrabold tracking-tight text-[#0F2747]">GI-MIS</span>
              <span className="hidden border-l border-[#CBD5E1] pl-2.5 text-[13px] text-[#64748B] lg:inline">General Insurance</span>
            </NavLink>
            <span className="ml-4 hidden h-5 w-px bg-[#E2E8F0] lg:inline" />
            {location.pathname !== "/" && (
              <button type="button" onClick={() => navigate(-1)} aria-label="Back" data-testid="header-back-button" className="hidden rounded p-1 text-[#0F2747] transition-colors duration-150 hover:bg-[#F0FDF4] sm:inline-flex">
                <ArrowLeft className="size-4" />
              </button>
            )}
            <span className="hidden text-sm text-[#64748B] xl:inline">General Insurance</span>
            <span className="hidden text-[#64748B] xl:inline">/</span>
            <h1 data-testid="page-title" className="max-w-24 truncate font-heading text-sm font-semibold text-[#0F2747] sm:max-w-none">{title}</h1>
          </div>
          {me?.role !== "accounts" && <form
            data-testid="global-policy-search-form"
            className="relative ml-auto mr-3 hidden w-full min-w-0 max-w-sm sm:block"
            onSubmit={(e) => {
              e.preventDefault();
              const q = search.trim();
              if (q) navigate(`/policies?q=${encodeURIComponent(q)}`);
            }}
          >
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              data-testid="global-policy-search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search policy no., customer, vehicle… ↵"
              className="h-10 rounded-lg border-[#E2E8F0] bg-white pl-8 text-[13px]"
            />
          </form>}
          {me && <NotificationBell />}
          {me && (
            <DropdownMenu>
              <DropdownMenuTrigger
                data-testid="header-user-menu"
                className="ml-1 flex shrink-0 items-center gap-2 rounded-full border border-border bg-card/60 py-1 pl-1 pr-2.5 text-sm transition-colors duration-150 hover:border-[#16A34A]/50 hover:bg-card"
              >
                <span className="grid size-8 place-items-center rounded-full bg-[#0F5B4B] font-heading text-[11px] font-bold text-white">
                  {me.full_name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase()}
                </span>
                <span className="hidden max-w-32 truncate font-medium lg:inline">{me.full_name}</span>
                <ChevronDown className="size-3.5 text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <div className="px-2 py-2">
                  <div className="truncate text-sm font-semibold">{me.full_name}</div>
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                    <Badge variant="outline" className="border-sky-500/30 text-sky-300">{ROLE_LABEL[me.role]}</Badge>
                    <span className="font-mono">{me.username.toUpperCase()}</span>
                  </div>
                  {me.branch && <div className="mt-1 text-[11px] text-muted-foreground">Branch · {me.branch}</div>}
                </div>
                <DropdownMenuSeparator />
                <DropdownMenuItem data-testid="header-change-password" onClick={() => setPwOpen(true)}>
                  <KeyRound className="size-3.5" /> Change password
                </DropdownMenuItem>
                <DropdownMenuItem data-testid="header-logout-button" variant="destructive" onClick={() => endSession("/login")}>
                  <LogOut className="size-3.5" /> Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </header>
        <nav data-testid="top-nav" className={cn("z-10 border-b border-border bg-white", menuOpen ? "block" : "hidden md:block")}>
          <div className="flex flex-col divide-y divide-[#EEF2F6] overflow-x-auto px-3 md:flex-row md:divide-x md:divide-y-0 md:px-4" data-testid="mobile-nav">
            {groups.map((g) => {
              const shut = openGroup !== g.key;
              const active = g.items.some((n) => !n.noActive && (n.to === "/" || n.to === "/calculator" ? location.pathname === n.to : location.pathname.startsWith(n.to)));
              return (
                <section key={g.key} data-testid={`nav-group-${g.key}`} data-active={active || undefined} className="min-w-0 shrink-0 py-2 md:min-w-[190px] md:px-3 md:first:pl-0 lg:flex-[1_0_auto]">
                  <button type="button" onClick={() => toggle(g.key)} data-testid={`nav-group-toggle-${g.key}`} aria-expanded={!shut}
                    className={cn("relative flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[14.5px] font-semibold transition-colors duration-150",
                      !shut && "mb-1", active ? "bg-[#ECFDF3] text-[#166534]" : "text-[#0F2747] hover:bg-[#F8FAFC]")}>
                    {active && <span className="absolute inset-y-1 left-0 w-1 rounded-r-full bg-[#16A34A]" />}
                    <g.icon className={cn("size-5 shrink-0", active ? "text-[#16A34A]" : "text-[#0F2747]")} strokeWidth={1.8} />
                    <span className="flex-1 whitespace-nowrap">{g.label}</span>
                    <ChevronDown className={cn("size-4 shrink-0 text-[#64748B] transition-transform duration-200", shut && "-rotate-90")} />
                  </button>
                  {!shut && <div className="flex flex-col gap-0.5" data-testid={`nav-group-items-${g.key}`}>{g.items.map(link)}</div>}
                </section>
              );
            })}
          </div>
        </nav>
        <main className="min-w-0 flex-1 px-4 py-6 md:px-8">
          {isLoading || !me ? (
            <div className="space-y-4">
              <div className="h-8 w-64 animate-pulse rounded bg-muted" />
              <div className="h-40 animate-pulse rounded-xl bg-muted" />
            </div>
          ) : (
            <>
              {(me.role === "agent" || me.role === "backoffice") && <MonthExtBanner />}
              {accountsBlocked ? (
                <p className="rounded-lg border border-[#FCD34D] bg-[#FFFBEB] p-4 text-sm text-[#92400E]" data-testid="accounts-no-rights">No area has been given to your Accounts login yet — ask Admin to grant Partner Statements or Premium Recon access.</p>
              ) : <Outlet context={me} />}
            </>
          )}
        </main>
      </div>
      <Toaster richColors />
    </div>
  );
}
