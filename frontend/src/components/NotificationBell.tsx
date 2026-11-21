import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { apiGet, apiPost } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { NotificationList, NotifReadIn } from "@/lib/types";

/** In-app bell: unread count + latest 30 (polls every 30 s). */
export function NotificationBell() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["notifications"], queryFn: () => apiGet<NotificationList>("/notifications"), refetchInterval: 30000 });
  const read = useMutation({ mutationFn: (b: NotifReadIn) => apiPost("/notifications/read", b), onSuccess: () => qc.invalidateQueries({ queryKey: ["notifications"] }) });
  const unread = q.data?.unread ?? 0;
  return (
    <Popover>
      <PopoverTrigger data-testid="header-notifications" aria-label="Notifications" className="relative grid size-9 shrink-0 place-items-center rounded-full text-[#0F2747] transition-colors duration-150 hover:bg-[#F0FDF4]">
        <Bell className="size-5" />
        {unread > 0 && <span data-testid="header-notifications-count" className="absolute -right-0.5 -top-0.5 grid min-w-[18px] place-items-center rounded-full bg-red-600 px-1 text-[10px] font-bold leading-[18px] text-white">{unread > 99 ? "99+" : unread}</span>}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[360px] p-0" data-testid="notifications-panel">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <b className="text-sm">Notifications</b>
          {unread > 0 && <button type="button" data-testid="notifications-read-all" className="text-xs font-medium text-[#1D4ED8] hover:underline" onClick={() => read.mutate({ ids: [] })}>Mark all read</button>}
        </div>
        <ul className="max-h-[420px] overflow-y-auto">
          {(q.data?.items ?? []).length === 0 && <li className="px-3 py-8 text-center text-sm text-muted-foreground" data-testid="notifications-empty">No notifications yet</li>}
          {(q.data?.items ?? []).map((n) => (
            <li key={n.id}>
              <button type="button" data-testid={`notification-${n.id}`} onClick={() => { if (!n.read_at) read.mutate({ ids: [n.id] }); if (n.link) nav(n.link); }}
                className={cn("block w-full border-b border-border/60 px-3 py-2 text-left transition-colors duration-150 hover:bg-[#F8FAFC]", !n.read_at && "bg-[#EFF6FF]")}>
                <div className="flex items-start gap-2">
                  {!n.read_at && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-[#1D4ED8]" />}
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-[#0F2747]">{n.title}</div>
                    {n.body && <div className="truncate text-xs text-muted-foreground">{n.body}</div>}
                    <div className="text-[10px] text-muted-foreground">{new Date(n.created_at).toLocaleString("en-IN")}</div>
                  </div>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
