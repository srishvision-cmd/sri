import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, ChevronDown, Copy, Pencil, Plus, Trash2, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiDelete, apiGet, apiPost, apiPut } from "@/lib/api";
import { fmtDateTime } from "@/lib/fields";
import { useAgentOptions } from "@/lib/auth";
import type { PartnerOption, PartnerUserId, PartnerUserIdIn, PartnerUserIdList, PartnerUserIdLookup } from "@/lib/types";

const copy = (v: string) => navigator.clipboard.writeText(v).then(() => toast.success("User ID copied"), () => toast.error("Copy failed"));

/** Multi-select partners (search + tick) for adding one User ID to several partners. */
function PartnerPicker({ value, onChange, options, testId }: { value: string[]; onChange: (v: string[]) => void; options: { value: string; label: string }[]; testId: string }) {
  const [q, setQ] = useState("");
  const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase())) : options;
  const picked = options.filter((o) => value.includes(o.value));
  return (
    <Popover onOpenChange={(o) => !o && setQ("")}>
      <PopoverTrigger data-testid={testId} className="flex min-h-8 w-64 items-center gap-1 rounded-md border border-input bg-white px-2 py-1 text-left text-xs transition-[border-color] duration-150 hover:border-[#93C5FD]">
        <span className="min-w-0 flex-1 truncate" title={picked.map((p) => p.label).join(", ")}>
          {picked.length === 0 ? <span className="text-muted-foreground">Select partners</span> : picked.length <= 2 ? picked.map((p) => p.label).join(", ") : <span data-testid={`${testId}-count`}>{picked.length} partners selected</span>}
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-2">
        <Input data-testid={`${testId}-search`} className="mb-1.5 h-8 text-xs" placeholder="Search partner" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="max-h-64 overflow-y-auto">
          {shown.map((o) => (
            <label key={o.value} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-[#F1F5F9]" data-testid={`${testId}-option-${o.value}`}>
              <Checkbox checked={value.includes(o.value)} onCheckedChange={(c) => onChange(c ? [...value, o.value] : value.filter((x) => x !== o.value))} />{o.label}
            </label>
          ))}
          {!shown.length && <p className="px-1.5 py-2 text-xs text-muted-foreground">No partner found</p>}
        </div>
        {value.length > 0 && <button type="button" className="mt-1.5 text-[11px] text-[#2563EB] underline" data-testid={`${testId}-clear`} onClick={() => onChange([])}>Clear selection ({value.length})</button>}
      </PopoverContent>
    </Popover>
  );
}

/** Back Office: pick the partner you are issuing for → the one Admin-assigned User ID for this insurer, or "contact Admin". */
function IssueLookup({ portalId, insurer }: { portalId: string; insurer: string }) {
  const agents = useAgentOptions();
  const [pid, setPid] = useState("");
  const look = useQuery({ queryKey: ["portal-partner-ids", portalId, "lookup", pid], queryFn: () => apiGet<PartnerUserIdLookup>(`/portals/${portalId}/partner-ids/lookup?partner_id=${encodeURIComponent(pid)}`), enabled: !!pid });
  const d = look.data;
  return (
    <div className="mb-2 rounded-md border border-[#BBF7D0] bg-white p-2.5" data-testid={`partner-id-issue-${portalId}`}>
      <p className="mb-1.5 text-[12px] font-semibold text-[#0F2747]">Issuing a policy on {insurer} for…</p>
      <div className="flex flex-wrap items-center gap-3">
        <SimpleSelect testId={`partner-id-issue-partner-${portalId}`} className="h-9 w-64 text-sm" value={pid} onChange={setPid} placeholder="Select partner" searchable
          options={(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.full_name} (${a.username})` }))} />
        {pid && look.isLoading && <span className="text-xs text-muted-foreground">Looking up…</span>}
        {d?.status === "ok" && d.user_id && (
          <span className="inline-flex items-center gap-2 rounded-lg border border-[#86EFAC] bg-[#DCFCE7] px-3 py-1.5" data-testid={`partner-id-issue-result-${portalId}`}>
            <span className="text-[11px] text-[#166534]">Use User ID</span>
            <span className="font-mono text-[18px] font-bold tracking-wide text-[#14532D]" data-testid={`partner-id-issue-user-${portalId}`}>{d.user_id}</span>
            <Button size="sm" className="h-7 gap-1 bg-[#16A34A] text-white hover:bg-[#15803D]" data-testid={`partner-id-issue-copy-${portalId}`} onClick={() => copy(d.user_id!)}><Copy className="size-3.5" />Copy</Button>
          </span>
        )}
        {d && d.status !== "ok" && (
          <p className="flex max-w-xl items-start gap-1.5 rounded-md border border-[#FCD34D] bg-[#FFFBEB] px-2.5 py-1.5 text-[12px] text-[#92400E]" data-testid={`partner-id-issue-${d.status}-${portalId}`}>
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{d.message}</p>
        )}
        {look.isError && <p className="text-[12px] text-[#DC2626]">{(look.error as Error).message}</p>}
      </div>
    </div>
  );
}

/** Admin manages which portal User ID each partner's policies are issued under; Back Office sees it read-only (User ID only — no secrets). */
export function PortalPartnerIds({ portalId, insurer }: { portalId: string; insurer: string }) {
  const qc = useQueryClient();
  const key = ["portal-partner-ids", portalId];
  const list = useQuery({ queryKey: key, queryFn: () => apiGet<PartnerUserIdList>(`/portals/${portalId}/partner-ids`) });
  const manage = !!list.data?.can_manage;
  const partners = useQuery({ queryKey: ["portal-partner-ids", "partners"], queryFn: () => apiGet<PartnerOption[]>("/portals/partner-ids/partners"), enabled: manage });
  const [draft, setDraft] = useState<{ partner_ids: string[]; user_id: string }>({ partner_ids: [], user_id: "" });
  const [edit, setEdit] = useState<{ id: string; v: PartnerUserIdIn } | null>(null);
  const [filter, setFilter] = useState("");
  const done = (msg: string) => { qc.invalidateQueries({ queryKey: ["portal-partner-ids", portalId] }); toast.success(msg); };
  // one User ID for several partners at once — one mapping (and one audit entry) per partner; duplicates are reported, the rest are saved
  const add = useMutation({
    mutationFn: () => Promise.allSettled(draft.partner_ids.map((partner_id) => apiPost<PartnerUserId>(`/portals/${portalId}/partner-ids`, { partner_id, user_id: draft.user_id } satisfies PartnerUserIdIn))),
    onSuccess: (res) => {
      const ok = res.filter((x) => x.status === "fulfilled").length;
      const bad = res.flatMap((x) => (x.status === "rejected" ? [(x.reason as Error).message] : []));
      setDraft({ partner_ids: [], user_id: "" });
      if (ok) done(`User ID added for ${ok} partner${ok > 1 ? "s" : ""}`);
      bad.forEach((m) => toast.error(m));
    },
  });
  const save = useMutation({ mutationFn: () => apiPut<PartnerUserId>(`/portals/partner-ids/${edit!.id}`, edit!.v), onSuccess: () => { setEdit(null); done("Partner User ID updated"); }, onError: (e: Error) => toast.error(e.message) });
  const del = useMutation({ mutationFn: (id: string) => apiDelete(`/portals/partner-ids/${id}`), onSuccess: () => done("Partner User ID removed"), onError: (e: Error) => toast.error(e.message) });
  const opts = (partners.data ?? []).map((p) => ({ value: p.id, label: `${p.full_name} (${p.username})` }));
  const rows = (list.data?.rows ?? []).filter((r) => !filter || r.partner_id === filter);

  return (
    <section className="mt-2 rounded-lg border border-[#BFDBFE] bg-[#F8FBFF] p-3" data-testid={`portal-partner-ids-${portalId}`} onClick={(e) => e.stopPropagation()}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <UserRound className="size-4 text-[#1D4ED8]" />
        <h4 className="text-[13px] font-semibold text-[#0F2747]">Policy Issuance User ID by Partner · {insurer}</h4>
        {!manage && list.data && <span className="rounded bg-[#E2E8F0] px-1.5 py-0.5 text-[10px] font-semibold text-[#475569]" data-testid={`partner-ids-readonly-${portalId}`}>Assigned by Admin · read-only</span>}
        <SimpleSelect testId={`partner-ids-filter-${portalId}`} className="ml-auto h-8 w-56 text-xs" value={filter} onChange={setFilter} allLabel="All partners" placeholder="Find partner" searchable options={opts} />
      </div>
      {list.data && !manage && <IssueLookup portalId={portalId} insurer={insurer} />}
      <div className="overflow-x-auto rounded-md border border-[#E2E8F0] bg-white">
        <table className="w-full min-w-[640px] text-[12px]">
          <thead className="bg-[#F1F5F9] text-left text-[#475569]"><tr>{["Insurer", "Partner", "Policy issuance User ID", "Last updated", ...(manage ? [""] : [])].map((h) => <th key={h} className="px-2 py-1.5 font-semibold">{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-[#F1F5F9]" data-testid={`partner-id-row-${r.id}`}>
                <td className="px-2 py-1.5">{r.insurer}</td>
                {edit?.id === r.id ? (
                  <>
                    <td className="px-2 py-1"><SimpleSelect testId="partner-id-edit-partner" className="h-8 w-56 text-xs" value={edit.v.partner_id} onChange={(x) => setEdit({ ...edit, v: { ...edit.v, partner_id: x } })} placeholder="Partner" searchable options={opts} /></td>
                    <td className="px-2 py-1"><Input data-testid="partner-id-edit-user" className="h-8 w-44 font-mono" value={edit.v.user_id} onChange={(e) => setEdit({ ...edit, v: { ...edit.v, user_id: e.target.value } })} /></td>
                  </>
                ) : (
                  <>
                    <td className="px-2 py-1.5 font-medium" data-testid={`partner-id-partner-${r.id}`}>{r.partner_name}{r.partner_username && <span className="ml-1 text-[11px] font-normal text-[#64748B]">({r.partner_username})</span>}</td>
                    <td className="px-2 py-1.5">
                      <span className="inline-flex items-center gap-1 rounded-md bg-[#DCFCE7] px-2 py-0.5 font-mono text-[13px] font-bold text-[#166534]" data-testid={`partner-id-user-${r.id}`}>{r.user_id}
                        <button type="button" aria-label="Copy User ID" className="text-[#166534]/70 transition-colors duration-150 hover:text-[#166534]" data-testid={`partner-id-copy-${r.id}`} onClick={() => copy(r.user_id)}><Copy className="size-3.5" /></button></span>
                    </td>
                  </>
                )}
                <td className="px-2 py-1.5 text-[11px] text-[#64748B]">{fmtDateTime(r.updated_at)}<div>{r.updated_by_name}</div></td>
                {manage && <td className="whitespace-nowrap px-2 py-1">
                  {edit?.id === r.id ? (
                    <span className="flex gap-1">
                      <Button size="icon" className="size-7 bg-[#16A34A] text-white hover:bg-[#15803D]" aria-label="Save" data-testid="partner-id-edit-save" disabled={save.isPending || !edit.v.partner_id || !edit.v.user_id.trim()} onClick={() => save.mutate()}><Check className="size-3.5" /></Button>
                      <Button size="icon" variant="outline" className="size-7" aria-label="Cancel" data-testid="partner-id-edit-cancel" onClick={() => setEdit(null)}><X className="size-3.5" /></Button>
                    </span>
                  ) : (
                    <span className="flex gap-1">
                      <Button size="icon" variant="ghost" className="size-7" aria-label="Edit" data-testid={`partner-id-edit-${r.id}`} onClick={() => setEdit({ id: r.id, v: { partner_id: r.partner_id, user_id: r.user_id } })}><Pencil className="size-3.5" /></Button>
                      <Button size="icon" variant="ghost" className="size-7 text-[#DC2626]" aria-label="Remove" data-testid={`partner-id-delete-${r.id}`} disabled={del.isPending}
                        onClick={() => { if (window.confirm(`Remove User ID ${r.user_id} for ${r.partner_name}?`)) del.mutate(r.id); }}><Trash2 className="size-3.5" /></Button>
                    </span>
                  )}
                </td>}
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={manage ? 5 : 4} className="px-2 py-3 text-center text-muted-foreground" data-testid={`partner-ids-empty-${portalId}`}>{list.isLoading ? "Loading…" : list.isError ? (list.error as Error).message : manage ? "No partner User IDs yet — add one below." : "No partner User IDs assigned for this insurer yet — contact Admin."}</td></tr>}
            {manage && <tr className="border-t border-[#E2E8F0] bg-[#F8FAFC]">
              <td className="px-2 py-1.5 text-[#64748B]">{insurer}</td>
              <td className="px-2 py-1"><PartnerPicker testId={`partner-id-new-partner-${portalId}`} value={draft.partner_ids} onChange={(partner_ids) => setDraft({ ...draft, partner_ids })} options={opts} /></td>
              <td className="px-2 py-1"><Input data-testid={`partner-id-new-user-${portalId}`} className="h-8 w-44 font-mono" placeholder="Portal User ID" value={draft.user_id} onChange={(e) => setDraft({ ...draft, user_id: e.target.value })} /></td>
              <td colSpan={2} className="px-2 py-1"><Button size="sm" className="h-8 gap-1 bg-[#1D4ED8] text-white hover:bg-[#1E40AF]" data-testid={`partner-id-add-${portalId}`} disabled={add.isPending || !draft.partner_ids.length || !draft.user_id.trim()} onClick={() => add.mutate()}><Plus className="size-3.5" />Add</Button></td>
            </tr>}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-[10px] text-[#64748B]">User ID only — passwords and OTPs are never stored here.</p>
      {!!list.data?.audit.length && (
        <details className="mt-1 text-[11px] text-[#475569]" data-testid={`partner-ids-audit-${portalId}`}>
          <summary className="cursor-pointer select-none">Change history ({list.data.audit.length})</summary>
          <ul className="mt-1 space-y-0.5">
            {list.data.audit.map((a, i) => <li key={i}>{fmtDateTime(a.at)} · <b>{a.by_name}</b> {a.action} {a.partner_name}: {a.old_user_id ?? "—"} → {a.new_user_id ?? "—"}</li>)}
          </ul>
        </details>
      )}
    </section>
  );
}
