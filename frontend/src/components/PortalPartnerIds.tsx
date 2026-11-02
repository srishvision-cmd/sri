import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Pencil, Plus, Trash2, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SimpleSelect } from "@/components/SimpleSelect";
import { apiDelete, apiGet, apiPost, apiPut } from "@/lib/api";
import { fmtDateTime } from "@/lib/fields";
import type { PartnerOption, PartnerUserId, PartnerUserIdIn, PartnerUserIdList } from "@/lib/types";

const copy = (v: string) => navigator.clipboard.writeText(v).then(() => toast.success("User ID copied"), () => toast.error("Copy failed"));

/** Back Office only: which portal User ID to issue each partner's policies under (User ID only — no secrets). */
export function PortalPartnerIds({ portalId, insurer }: { portalId: string; insurer: string }) {
  const qc = useQueryClient();
  const key = ["portal-partner-ids", portalId];
  const list = useQuery({ queryKey: key, queryFn: () => apiGet<PartnerUserIdList>(`/portals/${portalId}/partner-ids`) });
  const partners = useQuery({ queryKey: ["portal-partner-ids", "partners"], queryFn: () => apiGet<PartnerOption[]>("/portals/partner-ids/partners") });
  const [draft, setDraft] = useState<PartnerUserIdIn>({ partner_id: "", user_id: "" });
  const [edit, setEdit] = useState<{ id: string; v: PartnerUserIdIn } | null>(null);
  const [filter, setFilter] = useState("");
  const done = (msg: string) => { qc.invalidateQueries({ queryKey: key }); toast.success(msg); };
  const add = useMutation({ mutationFn: () => apiPost<PartnerUserId>(`/portals/${portalId}/partner-ids`, draft), onSuccess: () => { setDraft({ partner_id: "", user_id: "" }); done("Partner User ID added"); }, onError: (e: Error) => toast.error(e.message) });
  const save = useMutation({ mutationFn: () => apiPut<PartnerUserId>(`/portals/partner-ids/${edit!.id}`, edit!.v), onSuccess: () => { setEdit(null); done("Partner User ID updated"); }, onError: (e: Error) => toast.error(e.message) });
  const del = useMutation({ mutationFn: (id: string) => apiDelete(`/portals/partner-ids/${id}`), onSuccess: () => done("Partner User ID removed"), onError: (e: Error) => toast.error(e.message) });
  const opts = (partners.data ?? []).map((p) => ({ value: p.id, label: `${p.full_name} (${p.username})` }));
  const rows = (list.data?.rows ?? []).filter((r) => !filter || r.partner_id === filter);

  return (
    <section className="mt-2 rounded-lg border border-[#BFDBFE] bg-[#F8FBFF] p-3" data-testid={`portal-partner-ids-${portalId}`} onClick={(e) => e.stopPropagation()}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <UserRound className="size-4 text-[#1D4ED8]" />
        <h4 className="text-[13px] font-semibold text-[#0F2747]">Policy Issuance User ID by Partner · {insurer}</h4>
        <SimpleSelect testId={`partner-ids-filter-${portalId}`} className="ml-auto h-8 w-56 text-xs" value={filter} onChange={setFilter} allLabel="All partners" placeholder="Find partner" searchable options={opts} />
      </div>
      <div className="overflow-x-auto rounded-md border border-[#E2E8F0] bg-white">
        <table className="w-full min-w-[640px] text-[12px]">
          <thead className="bg-[#F1F5F9] text-left text-[#475569]"><tr>{["Insurer", "Partner", "Policy issuance User ID", "Last updated", ""].map((h) => <th key={h} className="px-2 py-1.5 font-semibold">{h}</th>)}</tr></thead>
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
                <td className="whitespace-nowrap px-2 py-1">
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
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={5} className="px-2 py-3 text-center text-muted-foreground" data-testid={`partner-ids-empty-${portalId}`}>{list.isLoading ? "Loading…" : "No partner User IDs yet — add one below."}</td></tr>}
            <tr className="border-t border-[#E2E8F0] bg-[#F8FAFC]">
              <td className="px-2 py-1.5 text-[#64748B]">{insurer}</td>
              <td className="px-2 py-1"><SimpleSelect testId={`partner-id-new-partner-${portalId}`} className="h-8 w-56 text-xs" value={draft.partner_id} onChange={(x) => setDraft({ ...draft, partner_id: x })} placeholder="Select partner" searchable options={opts} /></td>
              <td className="px-2 py-1"><Input data-testid={`partner-id-new-user-${portalId}`} className="h-8 w-44 font-mono" placeholder="Portal User ID" value={draft.user_id} onChange={(e) => setDraft({ ...draft, user_id: e.target.value })} /></td>
              <td colSpan={2} className="px-2 py-1"><Button size="sm" className="h-8 gap-1 bg-[#1D4ED8] text-white hover:bg-[#1E40AF]" data-testid={`partner-id-add-${portalId}`} disabled={add.isPending || !draft.partner_id || !draft.user_id.trim()} onClick={() => add.mutate()}><Plus className="size-3.5" />Add</Button></td>
            </tr>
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
