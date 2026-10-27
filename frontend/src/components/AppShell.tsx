import { Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { ChangePasswordDialog } from "@/components/ChangePasswordDialog";
import { ArrowLeft, BadgePercent, Calculator as CalcIcon, ClipboardList, SlidersHorizontal, BarChart3, ChevronDown, Landmark, Globe, FileStack, Gauge, KeyRound, LayoutDashboard, LogOut, Percent, ReceiptText, Scale, Search, ShieldCheck, UploadCloud, Users, Wallet } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Toaster } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ROLE_LABEL, useMe } from "@/lib/auth";
import { endSession, startIdleLogout } from "@/lib/session";
import { cn } from "@/lib/utils";
import type { Role } from "@/lib/types";

const NAV: { to: string; label: string; icon: typeof LayoutDashboard; roles: Role[]; testId: string }[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, roles: ["admin", "agent", "backoffice"], testId: "nav-dashboard" },
  { to: "/upload", label: "Upload & OCR", icon: UploadCloud, roles: ["admin", "agent", "backoffice"], testId: "nav-upload" },
  { to: "/policies", label: "Policy MIS", icon: FileStack, roles: ["admin", "agent", "backoffice"], testId: "nav-policies" },
  { to: "/portals", label: "Insurer Portals & OTP", icon: Globe, roles: ["admin", "agent", "backoffice"], testId: "nav-portals" },
  { to: "/outstanding", label: "Partner Outstanding", icon: Wallet, roles: ["admin", "agent", "backoffice"], testId: "nav-outstanding" },
  { to: "/calculator", label: "New Quotation", icon: CalcIcon, roles: ["admin", "agent", "backoffice"], testId: "nav-calculator" },
  { to: "/calculator/quotes", label: "Quote List", icon: ClipboardList, roles: ["admin", "agent", "backoffice"], testId: "nav-calc-quotes" },
  { to: "/calculator/analysis", label: "Quote Analysis", icon: BarChart3, roles: ["admin", "agent", "backoffice"], testId: "nav-calc-analysis" },
  { to: "/calculator/masters", label: "Calculator Masters", icon: SlidersHorizontal, roles: ["admin"], testId: "nav-calc-masters" },
  { to: "/recon", label: "Premium Recon", icon: Scale, roles: ["admin"], testId: "nav-recon" },
  { to: "/onspot", label: "On-Spot Bank Check", icon: Landmark, roles: ["admin"], testId: "nav-onspot" },
  { to: "/statements", label: "Commission Statements", icon: ReceiptText, roles: ["admin", "agent"], testId: "nav-statements" },
  { to: "/commission", label: "Commission Grid", icon: Percent, roles: ["admin"], testId: "nav-commission" },
  { to: "/my-rates", label: "My Commission Rates", icon: BadgePercent, roles: ["agent"], testId: "nav-my-rates" },
  { to: "/my-rates", label: "Partner Rate Card", icon: BadgePercent, roles: ["admin"], testId: "nav-agent-rate-card" },
  { to: "/usage", label: "Storage & OCR Usage", icon: Gauge, roles: ["admin"], testId: "nav-usage" },
  { to: "/users", label: "Users & Access", icon: Users, roles: ["admin"], testId: "nav-users" },
];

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
  [/^\/portals/, "Insurer Portals & OTP"],
  [/^\/onspot/, "On-Spot Bank Check"],
  [/^\/calculator\/quotes/, "Quote List"],
  [/^\/calculator\/masters/, "Calculator Masters"],
  [/^\/calculator\/analysis/, "Quote Analysis"],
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
    () => NAV.filter((n) => !me || (n.roles.includes(me.role) && !(n.to === "/portals" && me.role === "backoffice" && me.portal_access === false))),
    [me],
  );
  const [pwOpen, setPwOpen] = useState(false);

  if (isError) return <Navigate to="/login" replace state={{ from: location.pathname }} />;

  const title = TITLES.find(([rx]) => rx.test(location.pathname))?.[1] ?? "";

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {me && <ChangePasswordDialog open={pwOpen || me.must_change_password} onOpenChange={setPwOpen} forced={me.must_change_password} />}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex">
        <div className="flex items-center gap-3 px-5 py-5">
          <div className="grid size-10 place-items-center rounded-xl bg-[#16A34A] shadow-sm">
            <ShieldCheck className="size-5 text-white" />
          </div>
          <div className="leading-tight">
            <div className="font-heading text-[17px] font-extrabold tracking-tight text-[#0F2747]">GI-MIS</div>
            <div className="text-xs text-[#64748B]">General Insurance</div>
          </div>
        </div>
        <nav className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 py-2" data-testid="sidebar-nav">
          {navItems.map((n) => (
            <NavLink
              key={n.testId}
              to={n.to}
              end={n.to === "/" || n.to === "/calculator"}
              data-testid={n.testId}
              className={({ isActive }) =>
                cn(
                  "group relative flex items-center gap-3 rounded-lg px-3 py-2.5 text-[14px] transition-colors duration-150",
                  isActive ? "bg-sidebar-accent font-semibold text-[#166534]" : "text-[#0F2747] hover:bg-[#ECFDF3] hover:text-[#166534]",
                )
              }
            >
              {({ isActive }) => (
                <>
                  {isActive && <span className="absolute inset-y-1.5 left-0 w-1 rounded-r-full bg-[#16A34A]" />}
                  <n.icon className={cn("size-[18px] transition-colors duration-150", isActive ? "text-[#166534]" : "text-[#334155]")} />
                  {n.label}
                </>
              )}
            </NavLink>
          ))}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 min-w-0 items-center justify-between gap-2 overflow-x-clip border-b border-border bg-white/90 px-6 backdrop-blur-xl">
          <div className="flex items-center gap-3">
            {location.pathname !== "/" && (
              <button type="button" onClick={() => navigate(-1)} aria-label="Back" data-testid="header-back-button" className="hidden rounded p-1 text-[#0F2747] transition-colors duration-150 hover:bg-[#F0FDF4] sm:inline-flex">
                <ArrowLeft className="size-4" />
              </button>
            )}
            <span className="hidden text-sm text-[#64748B] sm:inline">General Insurance</span>
            <span className="hidden text-[#64748B] sm:inline">/</span>
            <h1 data-testid="page-title" className="max-w-24 truncate font-heading text-sm font-semibold text-[#0F2747] sm:max-w-none">{title}</h1>
          </div>
          <form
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
          </form>
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto md:hidden" data-testid="mobile-nav">
            {navItems.map((n) => (
              <NavLink key={n.testId} to={n.to} end={n.to === "/"} aria-label={n.label} className="shrink-0 rounded p-2 text-muted-foreground hover:text-foreground">
                <n.icon className="size-4" />
              </NavLink>
            ))}
            <button className="shrink-0 rounded p-2 text-muted-foreground" onClick={() => setPwOpen(true)} aria-label="Change password" data-testid="mobile-change-password-button">
              <KeyRound className="size-4" />
            </button>
          </div>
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
        <main className="min-w-0 flex-1 px-4 py-6 md:px-8">
          {isLoading || !me ? (
            <div className="space-y-4">
              <div className="h-8 w-64 animate-pulse rounded bg-muted" />
              <div className="h-40 animate-pulse rounded-xl bg-muted" />
            </div>
          ) : (
            <Outlet context={me} />
          )}
        </main>
      </div>
      <Toaster richColors />
    </div>
  );
}
