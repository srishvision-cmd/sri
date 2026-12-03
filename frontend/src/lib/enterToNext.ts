import type { KeyboardEvent } from "react";

const FIELDS = [
  'input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]):not([disabled]):not([readonly])',
  "select:not([disabled])",
  '[data-slot="select-trigger"]:not([disabled])',
  '[data-slot="popover-trigger"]:not([disabled])',
].join(",");

/** Enter in a text field → focus the next field (inputs and dropdown triggers) inside the container, without jumping the page.
 *  Skipped for buttons, textareas, IME composition, modifier keys and anything inside an open popover / dialog (their own Enter keeps working). */
export function enterToNext(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== "Enter" || e.defaultPrevented || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
  const t = e.target as HTMLElement;
  if (t.tagName !== "INPUT" || !t.matches(FIELDS)) return;
  if (t.closest('[data-slot="popover-content"],[data-slot="select-content"],[role="dialog"],[role="listbox"]')) return;
  const list = [...e.currentTarget.querySelectorAll<HTMLElement>(FIELDS)].filter(
    (el) => el.offsetParent !== null && !el.closest('[data-slot="popover-content"],[data-slot="select-content"],[role="dialog"]'),
  );
  const next = list[list.indexOf(t) + 1];
  if (!next) return;
  e.preventDefault();
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: "nearest", behavior: "smooth" });
}
