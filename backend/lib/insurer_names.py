"""Insurer name matching shared by the insurer master and business-type classification."""
import re
from typing import Optional


def name_key(name: Optional[str]) -> str:
    """Same insurer if equal after lower-casing and dropping punctuation / extra spaces."""
    return " ".join(re.sub(r"[^a-z0-9]+", " ", (name or "").lower()).split())


_SUFFIX = {"company", "co", "limited", "ltd", "pvt", "private", "corporation", "corp", "india"}


def family_key(name: Optional[str]) -> tuple:
    """Words of the name without trailing 'Company Limited / Ltd / Pvt …' and a leading 'The'."""
    w = name_key(name).split()
    if w[:1] == ["the"]:
        w = w[1:]
    # trailing "Company Limited", also when cut mid-word ("… Compan", "… Company Limi")
    while len(w) > 2 and (w[-1] in _SUFFIX or (len(w[-1]) >= 3 and any(x.startswith(w[-1]) for x in _SUFFIX))):
        w = w[:-1]
    return tuple(w)


_GENERIC = {"general", "insurance", "company", "co", "limited", "ltd", "india", "of", "the", "pvt", "private", "corporation", "corp", "and"}


def same_family(a: Optional[str], b: Optional[str]) -> bool:
    """Same insurer: equal ignoring case / punctuation / 'Company Limited', or one name is the other with only generic
    words added or cut short ("ICICI Lombard" = "ICICI Lombard General Insurance Compan…"). A distinguishing extra word
    keeps companies apart ("HDFC ERGO" ≠ "HDFC ERGO Health", "X General" ≠ "X Life")."""
    ka, kb = family_key(a), family_key(b)
    if not ka or not kb:
        return False
    short, long_ = sorted((ka, kb), key=lambda k: (len(k), len("".join(k))))
    if len(short) < 2:
        return short == long_
    n = len(short)
    if long_[: n - 1] != short[: n - 1]:
        return False
    last, there = short[-1], long_[n - 1]
    if last != there:  # cut mid-word: the short name's last word must be the start of the long one's, and that word generic
        return len(last) >= 3 and there.startswith(last) and there in _GENERIC and all(w in _GENERIC for w in long_[n:])
    return all(w in _GENERIC for w in long_[n:])
