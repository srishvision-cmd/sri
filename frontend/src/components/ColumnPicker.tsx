import { Columns3 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/** Admin picker for the extra (export-only by default) Policy MIS columns shown in the table. */
export function ColumnPicker({ options, value, onChange }: { options: { id: string; label: string }[]; value: string[]; onChange: (ids: string[]) => void }) {
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <Popover>
      <PopoverTrigger data-testid="mis-column-picker" className={buttonVariants({ variant: "outline" })}>
        <Columns3 className="size-4" /> Columns{value.length ? ` (+${value.length})` : ""}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-2" data-testid="mis-column-picker-panel">
        <div className="flex items-center justify-between px-1 pb-2 text-xs text-muted-foreground">
          <span>Extra columns in the table</span>
          {value.length > 0 && (
            <button type="button" className="text-sky-400 hover:underline" onClick={() => onChange([])} data-testid="mis-column-picker-reset">Reset</button>
          )}
        </div>
        <div className="max-h-80 space-y-0.5 overflow-y-auto">
          {options.map((o) => (
            <label key={o.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm transition-colors duration-150 hover:bg-muted">
              <Checkbox checked={value.includes(o.id)} onCheckedChange={() => toggle(o.id)} data-testid={`mis-column-toggle-${o.id}`} />
              {o.label}
            </label>
          ))}
        </div>
        <p className="px-1 pt-2 text-[11px] text-muted-foreground">Saved for your login on this browser. Downloads always include every column.</p>
      </PopoverContent>
    </Popover>
  );
}
