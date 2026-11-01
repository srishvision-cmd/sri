"""Display-only PCV subcategory names. Stored product values stay unchanged ("PCV - School Bus", "PCV - Bus") so every
existing record, rule and insurer mapping keeps matching; only user-facing text (exports, PDFs, templates) is renamed.
Typed / imported display names are mapped back to the stored value with to_internal()."""
import re
from typing import Optional

DISPLAY = {"PCV - School Bus": "PCV - Educational Bus", "PCV - Bus": "PCV - Bus Incl above 7 Seater"}
INTERNAL = {v.lower(): k for k, v in DISPLAY.items()}
_RE = re.compile(r"PCV - (School Bus|Bus)(?! Incl)\b")


def display_product(s):
    """Rename stored names inside any text (single name or "A, B" lists); non-strings pass through."""
    return _RE.sub(lambda m: DISPLAY[m.group(0)], s) if isinstance(s, str) else s


def to_internal(s: Optional[str]) -> Optional[str]:
    """A display name typed / picked by a user → the stored product value (anything else unchanged)."""
    return INTERNAL.get(s.strip().lower(), s) if isinstance(s, str) else s


# Retired PCV subcategories: left out of every selection list / template dropdown. Existing records, rules and imports keep them.
INACTIVE_PRODUCTS = {"PCV - Maxi Cab", "PCV - Others"}


def active_products(items):
    return [p for p in items if p not in INACTIVE_PRODUCTS]
