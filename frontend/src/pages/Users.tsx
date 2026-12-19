import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Pencil, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CredentialsDialog } from "@/components/CredentialsDialog";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiGet, apiPatch, apiPost } from "@/lib/api";
import { ROLE_LABEL, useAgentGroups, useBrokers, useMeta } from "@/lib/auth";
import { errorMessage, fmtDate } from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { CommissionHold, Credentials, User, UserCreate } from "@/lib/types";
import { productLabel } from "@/lib/productNames";

const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
/** Holds that hide (or will hide) rates on this partner's rate card: all-partner holds, holds naming them, or their group. */
const holdsFor = (u: User, holds: CommissionHold[], today: string) => holds.filter((h) =>
  (!h.released_on || h.released_on > today)
  && ((!h.agent_ids.length && !h.agent_groups.length) || h.agent_ids.includes(u.id) || (!!u.agent_group && h.agent_groups.includes(u.agent_group))));
const holdLabel = (h: CommissionHold) => `${h.insurer ?? "All companies"} · ${productLabel(h.product) ?? h.product_type ?? "All products"}${h.reason ? ` — ${h.reason}` : ""}`;

interface FormState {
  full_name: string;
  role: "agent" | "backoffice" | "accounts";
  branch: string;
  email: string;
  mobile: string;
  assigned_agent_ids: string[];
  agent_group: string;
  broker_id: string;
  allowed_broker_ids: string[];
  portal_access: boolean;
  can_partner_statements: boolean;
  can_premium_recon: boolean;
  active: boolean;
  team_title: string;
  reports_to_id: string;
  manager_id: string;
}

const BLANK: FormState = { full_name: "", role: "agent", branch: "", email: "", mobile: "", assigned_agent_ids: [], agent_group: "", broker_id: "", allowed_broker_ids: [], portal_access: true, can_partner_statements: true, can_premium_recon: false, active: true, team_title: "", reports_to_id: "", manager_id: "" };

function UserFormDialog({
  open,
  editing,
  agents,
  onClose,
  onCreated,
}: {
  open: boolean;
  editing: User | null;
  agents: User[];
  onClose: () => void;
  onCreated: (c: Credentials) => void;
}) {
  const qc = useQueryClient();
  const meta = useMeta();
  const groups = useAgentGroups();
  const brokers = useBrokers();
  const [form, setForm] = useState<FormState>(
    editing
      ? {
          full_name: editing.full_name,
          role: editing.role === "backoffice" || editing.role === "accounts" ? editing.role : "agent",
          branch: editing.branch ?? "",
          email: editing.email ?? "",
          mobile: editing.mobile ?? "",
          assigned_agent_ids: editing.assigned_agent_ids,
          agent_group: editing.agent_group ?? "",
          broker_id: editing.broker_id ?? "",
          allowed_broker_ids: editing.allowed_broker_ids ?? [],
          portal_access: editing.portal_access ?? true,
          can_partner_statements: editing.can_partner_statements ?? false,
          can_premium_recon: editing.can_premium_recon ?? false,
          active: editing.active,
          team_title: editing.team_title ?? "",
          reports_to_id: editing.reports_to_id ?? "",
          manager_id: editing.manager_id ?? "",
        }
      : BLANK,
  );
  const outsideAgents = useMemo(() => agents.filter((a) => a.branch !== form.branch), [agents, form.branch]);
  const staffList = useQuery({ queryKey: ["users"], queryFn: () => apiGet<User[]>("/users") });
  const managers = (staffList.data ?? []).filter((u) => u.role !== "agent" && u.active && u.id !== editing?.id);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = useMutation({
    mutationFn: async () => {
      if (editing) {
        await apiPatch<User>(`/users/${editing.id}`, {
          full_name: form.full_name,
          branch: form.branch,
          email: form.email || null,
          mobile: form.mobile || null,
          assigned_agent_ids: form.assigned_agent_ids,
          ...(editing.role === "agent" ? { agent_group: form.agent_group, broker_id: form.broker_id } : {}),
          ...(editing.role === "backoffice" ? { allowed_broker_ids: form.allowed_broker_ids, portal_access: form.portal_access } : {}),
          ...(editing.role === "accounts" ? { can_partner_statements: form.can_partner_statements, can_premium_recon: form.can_premium_recon } : {}),
          active: form.active,
          team_title: form.team_title,
          reports_to_id: form.reports_to_id,
          ...(editing.role === "backoffice" ? { manager_id: form.manager_id } : {}),
        });
        return null;
      }
      const body: UserCreate = {
        full_name: form.full_name,
        role: form.role,
        branch: form.branch,
        email: form.email || null,
        mobile: form.mobile || null,
        assigned_agent_ids: form.role === "backoffice" ? form.assigned_agent_ids : [],
        agent_group: form.role === "agent" ? form.agent_group || null : null,
        broker_id: form.role === "agent" ? form.broker_id || null : null,
        allowed_broker_ids: form.role === "backoffice" ? form.allowed_broker_ids : [],
        portal_access: form.role === "backoffice" ? form.portal_access : true,
        can_partner_statements: form.role === "accounts" && form.can_partner_statements,
        can_premium_recon: form.role === "accounts" && form.can_premium_recon,
      };
      return apiPost<Credentials>("/users", body);
    },
    onSuccess: (creds) => {
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["agents"] });
      onClose();
      if (creds) onCreated(creds);
      else toast.success("User updated");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const isBackoffice = editing ? editing.role === "backoffice" : form.role === "backoffice";
  const isAdminUser = editing?.role === "admin";
  const isAccounts = editing ? editing.role === "accounts" : form.role === "accounts";
  const valid = form.full_name.trim().length >= 2 && form.branch;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="user-form-dialog" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-heading">{editing ? `Edit ${editing.full_name}` : "Onboard user"}</DialogTitle>
          <DialogDescription>
            {editing ? "Update branch, team mapping or access." : "A username and temporary password are generated automatically."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label>Full name</Label>
            <Input data-testid="user-form-name" value={form.full_name} onChange={(e) => set("full_name", e.target.value)} />
          </div>
          {!editing && (
            <div className="space-y-1.5">
              <Label>Role</Label>
              <SimpleSelect
                value={form.role}
                onChange={(v) => set("role", v === "backoffice" || v === "accounts" ? v : "agent")}
                placeholder="Role"
                testId="user-form-role"
                className="w-full"
                options={[
                  { value: "agent", label: "Partner" },
                  { value: "backoffice", label: "Backoffice" },
                  { value: "accounts", label: "Accounts" },
                ]}
              />
            </div>
          )}
          <div className={cn("space-y-1.5", editing && "sm:col-span-2")}>
            <Label>Branch</Label>
            <SimpleSelect
              value={form.branch}
              onChange={(v) => set("branch", v)}
              placeholder="Select branch"
              testId="user-form-branch"
              className="w-full"
              options={(meta.data?.branches ?? []).map((b) => ({ value: b, label: b }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Email</Label>
            <Input data-testid="user-form-email" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Mobile</Label>
            <Input data-testid="user-form-mobile" value={form.mobile} onChange={(e) => set("mobile", e.target.value)} />
            {editing && (
              <div className="mt-2 grid gap-2 sm:grid-cols-2" data-testid="user-form-team">
                <div className="space-y-1"><Label className="text-xs">Team title</Label><Input data-testid="user-form-team-title" placeholder="e.g. Motor Team Lead" value={form.team_title} onChange={(e) => set("team_title", e.target.value)} /></div>
                <div className="space-y-1"><Label className="text-xs">Reports to</Label>
                  <select data-testid="user-form-reports-to" value={form.reports_to_id} onChange={(e) => set("reports_to_id", e.target.value)} className="h-9 w-full rounded-md border border-input bg-white px-2 text-sm">
                    <option value="">— nobody —</option>{managers.map((u) => <option key={u.id} value={u.id}>{`${u.full_name}${u.team_title ? ` · ${u.team_title}` : ""} (${u.role})`}</option>)}
                  </select></div>
                {editing.role === "backoffice" && <div className="space-y-1 sm:col-span-2"><Label className="text-xs">Manager (Admin) — also gets this user's insurer-approval reminders</Label>
                  <select data-testid="user-form-manager" value={form.manager_id} onChange={(e) => set("manager_id", e.target.value)} className="h-9 w-full rounded-md border border-input bg-white px-2 text-sm">
                    <option value="">— no manager —</option>{managers.filter((u) => u.role === "admin").map((u) => <option key={u.id} value={u.id}>{`${u.full_name}${u.team_title ? ` · ${u.team_title}` : ""}`}</option>)}
                  </select></div>}
              </div>
            )}
          </div>
          {isAccounts && (
            <div className="space-y-2 rounded-md border border-[#BFDBFE] bg-[#EFF6FF] p-3 sm:col-span-2" data-testid="user-form-accounts-rights">
              <Label>Accounts rights (given by Admin)</Label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox data-testid="user-form-right-partner-statements" checked={form.can_partner_statements} onCheckedChange={(c) => set("can_partner_statements", !!c)} />
                Partner Statements — generate, view, download; propose adjustments (Admin approves)
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox data-testid="user-form-right-premium-recon" checked={form.can_premium_recon} onCheckedChange={(c) => set("can_premium_recon", !!c)} />
                Premium Recon — record partner receipts and allocate them to policies
              </label>
              <p className="text-xs text-muted-foreground">Accounts users see nothing else (no MIS, upload, commission or portals).</p>
            </div>
          )}
          {!isBackoffice && !isAdminUser && !isAccounts && (
            <>
              <div className="space-y-1.5">
                <Label>Commission group</Label>
                <SimpleSelect value={form.agent_group} onChange={(v) => set("agent_group", v)} allLabel="No group" placeholder="Group" testId="user-form-agent-group" className="w-full"
                  options={(groups.data ?? []).map((g) => ({ value: g.name, label: `Group ${g.name}` }))} />
              </div>
              <div className="space-y-1.5">
                <Label>Default broker</Label>
                <SimpleSelect value={form.broker_id} onChange={(v) => set("broker_id", v)} allLabel="No fixed broker" placeholder="Broker" testId="user-form-broker" className="w-full"
                  options={(brokers.data ?? []).map((b) => ({ value: b.id, label: b.name }))} />
              </div>
            </>
          )}
          {isBackoffice && (
            <div className="space-y-2 sm:col-span-2">
              <Label>Team mapping — extra partners outside the branch</Label>
              <div data-testid="user-form-agent-mapping" className="max-h-40 space-y-1.5 overflow-y-auto rounded-md border border-border p-3">
                {agents.filter((a) => a.branch !== form.branch).length === 0 && (
                  <p className="text-xs text-muted-foreground">No partners outside this branch.</p>
                )}
                {outsideAgents
                  .map((a) => (
                    <label key={a.id} className="flex cursor-pointer items-center gap-2 text-sm">
                      <Checkbox
                        data-testid={`user-form-map-agent-${a.username}`}
                        checked={form.assigned_agent_ids.includes(a.id)}
                        onCheckedChange={(c) =>
                          set(
                            "assigned_agent_ids",
                            c ? [...form.assigned_agent_ids, a.id] : form.assigned_agent_ids.filter((x) => x !== a.id),
                          )
                        }
                      />
                      {a.full_name}
                      <span className="font-mono text-xs text-muted-foreground">{a.username.toUpperCase()} · {a.branch}</span>
                    </label>
                  ))}
              </div>
              <p className="text-xs text-muted-foreground">Backoffice automatically sees every partner in its own branch.</p>
            </div>
          )}
          {isBackoffice && (
            <div className="space-y-2 sm:col-span-2" data-testid="user-form-restrictions">
              <Label>Broker restriction</Label>
              <div className="flex flex-wrap gap-1.5" data-testid="user-form-brokers">
                <button type="button" data-testid="user-form-broker-all" onClick={() => set("allowed_broker_ids", [])}
                  className={cn("rounded-md border px-2.5 py-1 text-xs transition-colors duration-150", form.allowed_broker_ids.length === 0 ? "border-sky-400 bg-sky-500/20 text-sky-100" : "border-border text-muted-foreground hover:text-foreground")}>
                  All brokers
                </button>
                {(brokers.data ?? []).map((b) => {
                  const on = form.allowed_broker_ids.includes(b.id);
                  return (
                    <button key={b.id} type="button" data-testid={`user-form-broker-${b.id}`}
                      onClick={() => set("allowed_broker_ids", on ? form.allowed_broker_ids.filter((x) => x !== b.id) : [...form.allowed_broker_ids, b.id])}
                      className={cn("rounded-md border px-2.5 py-1 text-xs transition-colors duration-150", on ? "border-sky-400 bg-sky-500/20 text-sky-100" : "border-border text-muted-foreground hover:text-foreground")}>
                      {b.name}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-muted-foreground">
                {form.allowed_broker_ids.length ? `Only ${form.allowed_broker_ids.length} selected broker(s): they can pick only these at upload and see only policies with these brokers (policies without one only if they uploaded them). The OCR name printed on the policy does not matter.` : "No restriction — can use and see every broker."}
              </p>
              <label className="flex items-center gap-2 pt-1 text-sm">
                <Checkbox data-testid="user-form-portal-access" checked={form.portal_access} onCheckedChange={(c) => set("portal_access", !!c)} />
                Insurer Portals & OTP access
              </label>
              {!form.portal_access && <p className="text-xs text-amber-300">Portals menu, logins and OTPs are hidden for this user.</p>}
            </div>
          )}
          {editing && !isAdminUser && (
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <Checkbox data-testid="user-form-active" checked={form.active} onCheckedChange={(c) => set("active", !!c)} />
              Account active
            </label>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} data-testid="user-form-cancel">Cancel</Button>
          <Button data-testid="user-form-submit" disabled={!valid || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : editing ? "Save changes" : "Create & generate credentials"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function Users() {
  const users = useQuery({ queryKey: ["users"], queryFn: () => apiGet<User[]>("/users") });
  const [dialog, setDialog] = useState<{ open: boolean; editing: User | null; key: number }>({ open: false, editing: null, key: 0 });
  const [creds, setCreds] = useState<Credentials | null>(null);
  const list = users.isError ? [] : users.data ?? [];
  const agents = list.filter((u) => u.role === "agent");
  const byId = Object.fromEntries(list.map((u) => [u.id, u]));
  const holds = useQuery({ queryKey: ["commission-holds"], queryFn: () => apiGet<CommissionHold[]>("/commission/holds") });
  const today = todayIst();

  const reset = useMutation({
    mutationFn: (id: string) => apiPost<Credentials>(`/users/${id}/reset-password`),
    onSuccess: setCreds,
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <div className="space-y-4 animate-rise">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-heading text-2xl font-bold tracking-tight">Users & access</h2>
          <p className="mt-1 text-sm text-muted-foreground">Onboard partners and backoffice staff, issue credentials, and map teams to branches.</p>
        </div>
        <Button data-testid="onboard-user-button" onClick={() => setDialog((d) => ({ open: true, editing: null, key: d.key + 1 }))}>
          <UserPlus className="size-4" /> Onboard user
        </Button>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Name</TableHead>
              <TableHead>Username</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Branch</TableHead>
              <TableHead>Team mapping</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Created</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody data-testid="users-table-body">
            {list.map((u) => (
              <TableRow key={u.id} data-testid={`user-row-${u.username}`}>
                <TableCell>
                  <div className="font-medium">{u.full_name}</div>
                  <div className="text-xs text-muted-foreground">{u.email ?? u.mobile ?? ""}</div>
                </TableCell>
                <TableCell className="font-mono text-xs">{u.username.toUpperCase()}</TableCell>
                <TableCell>
                  <Badge variant="outline" className={cn(u.role === "admin" ? "text-sky-300" : u.role === "backoffice" ? "text-teal-300" : "text-slate-300")}>
                    {ROLE_LABEL[u.role]}
                  </Badge>
                  {u.role === "agent" && (() => {
                    const hs = holdsFor(u, holds.data ?? [], today);
                    const now = hs.filter((h) => h.hold_from <= today);
                    const soon = hs.filter((h) => h.hold_from > today);
                    return (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {now.length > 0 && (
                          <Badge variant="outline" data-testid={`user-held-rates-${u.username}`} title={`Hidden from this partner's rate card:\n${now.map(holdLabel).join("\n")}`}
                            className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-300">
                            Rates hidden · {now.length}
                          </Badge>
                        )}
                        {soon.length > 0 && (
                          <Badge variant="outline" data-testid={`user-upcoming-hold-${u.username}`} title={soon.map((h) => `${holdLabel(h)} (from ${h.hold_from})`).join("\n")}
                            className="border-sky-500/40 bg-sky-500/10 text-[10px] text-sky-300">
                            Hides from {soon.map((h) => h.hold_from).sort()[0]}
                          </Badge>
                        )}
                      </div>
                    );
                  })()}
                </TableCell>
                <TableCell>{u.branch ?? "—"}</TableCell>
                <TableCell className="max-w-56 text-xs text-muted-foreground">
                  {u.role === "backoffice"
                    ? [`All ${u.branch} partners`, ...u.assigned_agent_ids.map((id) => byId[id]?.full_name).filter(Boolean)].join(", ")
                    : u.role === "agent" && u.agent_group
                      ? `Group ${u.agent_group}`
                      : u.role === "accounts"
                        ? [u.can_partner_statements && "Partner Statements", u.can_premium_recon && "Premium Recon"].filter(Boolean).join(", ") || "No rights given"
                        : "—"}
                </TableCell>
                <TableCell>
                  <span className={cn("text-xs", u.active ? "text-emerald-300" : "text-red-300")}>{u.active ? "Active" : "Inactive"}</span>
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">{fmtDate(u.created_at)}</TableCell>
                <TableCell className="text-right">
                  <div className="flex justify-end gap-1">
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Edit user"
                      data-testid={`user-edit-${u.username}`}
                      onClick={() => setDialog((d) => ({ open: true, editing: u, key: d.key + 1 }))}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Reset password"
                      data-testid={`user-reset-password-${u.username}`}
                      onClick={() => window.confirm(`Generate a new password for ${u.full_name}?`) && reset.mutate(u.id)}
                    >
                      <KeyRound className="size-3.5" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <UserFormDialog
        key={dialog.key}
        open={dialog.open}
        editing={dialog.editing}
        agents={agents}
        onClose={() => setDialog((d) => ({ ...d, open: false }))}
        onCreated={setCreds}
      />
      <CredentialsDialog creds={creds} onClose={() => setCreds(null)} />
    </div>
  );
}
