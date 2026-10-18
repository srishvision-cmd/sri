// The Upload & OCR batch list lives outside the page so "Review" → "Back to Upload & OCR" finds it intact
// (uploads still running keep updating it). It is mirrored to sessionStorage so a refresh or a new tab
// of the same session keeps the list too; every storage access is guarded (private mode / blocked storage).
import { useCallback, useState } from "react";

export interface QueueItem {
  key: string;
  uploadId: string; // stable per file — a retry sends the same id, so the server never creates a second policy
  name: string;
  size: number;
  isPdf: boolean;
  state: "queued" | "uploading" | "uploaded" | "error";
  policyId?: string;
  error?: string;
}

const BATCH_KEY = "upload_batch_v1";
const FORM_PREFIX = "upload_form_v1:";

function loadBatch(): QueueItem[] {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(BATCH_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    // The File objects do not survive a refresh, so a file still sending then can never finish — show it as failed, not stuck.
    return (parsed as QueueItem[]).map((i) =>
      i.state === "queued" || i.state === "uploading"
        ? { ...i, state: "error" as const, error: "Interrupted by a page refresh — pick the file again" }
        : i,
    );
  } catch {
    return [];
  }
}

let batchItems: QueueItem[] = loadBatch();
const batchListeners = new Set<() => void>();

export const subscribeBatch = (l: () => void) => { batchListeners.add(l); return () => { batchListeners.delete(l); }; };
export const getBatch = () => batchItems;

export function setBatch(next: QueueItem[] | ((q: QueueItem[]) => QueueItem[])) {
  batchItems = typeof next === "function" ? next(batchItems) : next;
  try {
    if (batchItems.length) sessionStorage.setItem(BATCH_KEY, JSON.stringify(batchItems));
    else sessionStorage.removeItem(BATCH_KEY);
  } catch { /* storage unavailable — the in-memory batch still works */ }
  batchListeners.forEach((l) => l());
}

/** Like useState<string>, but remembered for this browser tab + user (Upload page selections survive Review → Back and refresh). */
export function useSessionState(userId: string, name: string, initial: string): [string, (v: string) => void] {
  const key = `${FORM_PREFIX}${userId}:${name}`;
  const [value, setValue] = useState<string>(() => {
    try { return sessionStorage.getItem(key) ?? initial; } catch { return initial; }
  });
  const set = useCallback((v: string) => {
    setValue(v);
    try { sessionStorage.setItem(key, v); } catch { /* ignore */ }
  }, [key]);
  return [value, set];
}

/** Sign-in / sign-out boundary: one account's batch and selections must never show for the next. */
export function clearUploadState(): void {
  batchItems = [];
  try {
    sessionStorage.removeItem(BATCH_KEY);
    Object.keys(sessionStorage).filter((k) => k.startsWith(FORM_PREFIX)).forEach((k) => sessionStorage.removeItem(k));
  } catch { /* ignore */ }
  batchListeners.forEach((l) => l());
}
