import { lazy, Suspense } from "react";
import { Routes, Route, Navigate, useOutletContext } from "react-router-dom";
import AppShell from "@/components/AppShell";
import Login from "@/pages/Login";
import type { ReactNode } from "react";
import type { User } from "@/lib/types";
import { canPartnerStatements, canPremiumRecon } from "@/lib/auth";

const Dashboard = lazy(() => import("@/pages/Dashboard"));
const ReceivablesUpdate = lazy(() => import("@/pages/ReceivablesUpdate"));
const PayablesUpdate = lazy(() => import("@/pages/PayablesUpdate"));
const Upload = lazy(() => import("@/pages/Upload"));
const Policies = lazy(() => import("@/pages/Policies"));
const PolicyDetail = lazy(() => import("@/pages/PolicyDetail"));
const Users = lazy(() => import("@/pages/Users"));
const LoginActivity = lazy(() => import("@/pages/LoginActivity"));
const MonthExtension = lazy(() => import("@/pages/MonthExtension"));
const StatementRegister = lazy(() => import("@/pages/StatementRegister"));
const AiAssistant = lazy(() => import("@/pages/AiAssistant"));
const RateMemoryPage = lazy(() => import("@/pages/RateMemory"));
const Outstanding = lazy(() => import("@/pages/Outstanding"));
const UsagePage = lazy(() => import("@/pages/Usage"));
const Commission = lazy(() => import("@/pages/Commission"));
const Statements = lazy(() => import("@/pages/Statements"));
const Recon = lazy(() => import("@/pages/Recon"));
const Cheques = lazy(() => import("@/pages/Cheques"));
const PartnerStatements = lazy(() => import("@/pages/PartnerStatements"));
const Portals = lazy(() => import("@/pages/Portals"));
const MyRates = lazy(() => import("@/pages/MyRates"));
const OnSpot = lazy(() => import("@/pages/OnSpot"));
const QuickQuote = lazy(() => import("@/pages/QuickQuote"));
const Calculator = lazy(() => import("@/pages/Calculator"));  // App Quote (Compare & Generate)
const QuoteRequests = lazy(() => import("@/pages/QuoteRequests"));
const IssuanceDetail = lazy(() => import("@/pages/IssuanceDetail"));
const PolicyQueue = lazy(() => import("@/pages/PolicyQueue"));
const InspectionRules = lazy(() => import("@/pages/InspectionRules"));
const ProductMaster = lazy(() => import("@/pages/ProductMaster"));
const QuoteRequestDetail = lazy(() => import("@/pages/QuoteRequestDetail"));
const Track = lazy(() => import("@/pages/Track"));  // public customer tracking link (no login)
const CalcQuotes = lazy(() => import("@/pages/CalcQuotes"));
const CalcMasters = lazy(() => import("@/pages/CalcMasters"));
const CalcMemory = lazy(() => import("@/pages/CalcMemory"));
const QuoteAnalysis = lazy(() => import("@/pages/QuoteAnalysis"));

function NotBackoffice({ children }: { children: ReactNode }) {
  const me = useOutletContext<User>();
  return me.role !== "backoffice" ? <>{children}</> : <Navigate to="/" replace />;
}

function AdminOnly({ children }: { children: ReactNode }) {
  const me = useOutletContext<User>();
  return me.role === "admin" ? <>{children}</> : <Navigate to="/" replace />;
}

function Allowed({ ok, children }: { ok: (u: User) => boolean; children: ReactNode }) {
  const me = useOutletContext<User>();
  return ok(me) ? <>{children}</> : <Navigate to="/" replace />;
}

function Page({ children }: { children: ReactNode }) {
  return <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading…</div>}>{children}</Suspense>;
}

// One <Route> per page in src/pages; BrowserRouter already wraps this in main.tsx.
export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/track/:token" element={<Suspense fallback={null}><Track /></Suspense>} />
      <Route element={<AppShell />}>
        <Route path="/" element={<Page><Dashboard /></Page>} />
        <Route path="/upload" element={<Page><Upload /></Page>} />
        <Route path="/policies" element={<Page><Policies /></Page>} />
        <Route path="/policies/:id" element={<Page><PolicyDetail /></Page>} />
        <Route path="/outstanding" element={<Page><Outstanding /></Page>} />
        <Route path="/cheques" element={<Page><Cheques /></Page>} />
        <Route path="/users" element={<AdminOnly><Page><Users /></Page></AdminOnly>} />
        <Route path="/rate-memory" element={<Page><RateMemoryPage /></Page>} />
        <Route path="/ai" element={<Page><AiAssistant /></Page>} />
        <Route path="/login-activity" element={<AdminOnly><Page><LoginActivity /></Page></AdminOnly>} />
        <Route path="/month-extension" element={<AdminOnly><Page><MonthExtension /></Page></AdminOnly>} />
        <Route path="/statement-register" element={<AdminOnly><Page><StatementRegister /></Page></AdminOnly>} />
        <Route path="/usage" element={<AdminOnly><Page><UsagePage /></Page></AdminOnly>} />
        <Route path="/portals" element={<Page><Portals /></Page>} />
        <Route path="/recon" element={<Allowed ok={canPremiumRecon}><Page><Recon /></Page></Allowed>} />
        <Route path="/partner-statements" element={<Allowed ok={canPartnerStatements}><Page><PartnerStatements /></Page></Allowed>} />
        <Route path="/onspot" element={<AdminOnly><Page><OnSpot /></Page></AdminOnly>} />
        <Route path="/statements" element={<NotBackoffice><Page><Statements /></Page></NotBackoffice>} />
        <Route path="/commission" element={<AdminOnly><Page><Commission /></Page></AdminOnly>} />
        <Route path="/commission/receivables-update" element={<AdminOnly><Page><ReceivablesUpdate /></Page></AdminOnly>} />
        <Route path="/commission/payables-update" element={<AdminOnly><Page><PayablesUpdate /></Page></AdminOnly>} />
        <Route path="/calculator" element={<Page><QuickQuote /></Page>} />
        <Route path="/calculator/compare" element={<Page><Calculator /></Page>} />
        <Route path="/quote-requests" element={<Page><QuoteRequests /></Page>} />
        <Route path="/policy-queue" element={<Page><PolicyQueue /></Page>} />
        <Route path="/issuance/:id" element={<Page><IssuanceDetail /></Page>} />
        <Route path="/inspection-rules" element={<AdminOnly><Page><InspectionRules /></Page></AdminOnly>} />
        <Route path="/product-master" element={<AdminOnly><Page><ProductMaster /></Page></AdminOnly>} />
        <Route path="/quote-requests/:id" element={<Page><QuoteRequestDetail /></Page>} />
        <Route path="/calculator/quotes" element={<Page><CalcQuotes /></Page>} />
        <Route path="/calculator/analysis" element={<Page><QuoteAnalysis /></Page>} />
        <Route path="/calculator/masters" element={<AdminOnly><Page><CalcMasters /></Page></AdminOnly>} />
        <Route path="/calculator/memory" element={<AdminOnly><Page><CalcMemory /></Page></AdminOnly>} />
        <Route path="/my-rates" element={<NotBackoffice><Page><MyRates /></Page></NotBackoffice>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
