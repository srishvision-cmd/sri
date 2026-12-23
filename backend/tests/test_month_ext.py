"""Month Extension: accounting month = Policy Issued Date month; uploads up to the 1st/2nd/3rd cutoff are extension, after it late entry."""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from routers.month_ext import _in_month, deadline_end, mis_instant, next_month, prev_month, window_start

IST = ZoneInfo("Asia/Kolkata")


def test_cutoff_window():
    p = {"deadline": "2026-12-02T23:59"}  # November, cutoff 2nd
    end = deadline_end(p)
    assert window_start("2026-11") == datetime(2026, 12, 1, tzinfo=IST)
    assert datetime(2026, 12, 2, 23, 59, 30, tzinfo=IST) <= end  # on the cutoff day → extension
    assert datetime(2026, 12, 3, 0, 0, tzinfo=IST) > end  # after the cutoff → late entry


def test_issue_month():
    assert _in_month("2026-11-30", "2026-11") and not _in_month("2026-12-01", "2026-11") and not _in_month(None, "2026-11")


def test_month_math():
    assert next_month("2026-12") == "2027-01" and prev_month("2027-01") == "2026-12"


def test_mis_instant_in_month():
    t = mis_instant("2026-10").astimezone(IST)
    assert (t.year, t.month, t.day, t.hour, t.minute) == (2026, 10, 31, 23, 59)
    assert (mis_instant("2026-10") + timedelta(seconds=0)).astimezone(ZoneInfo("UTC")).month == 10
