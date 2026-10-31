"""Month Extension: issue date in the FULL accounting month AND upload inside (month-end, deadline]."""
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from models.month_ext import MonthExtConfig
from routers.month_ext import classify, mis_instant, window

IST = ZoneInfo("Asia/Kolkata")
CFG = MonthExtConfig(accounting_month="2026-10", deadline="2026-11-05T23:59", active=True)


@pytest.mark.parametrize("issue,up,ok", [("2026-10-05", "2026-11-01T00:15", True), ("2026-10-15", "2026-11-02T10:30", True), ("2026-10-25", "2026-11-03T16:10", True),
                                         ("2026-10-31", "2026-11-04T09:00", True), ("2026-11-01", "2026-11-02T11:05", False),
                                         ("2026-10-15", "2026-11-06T00:00", False), ("2026-10-15", "2026-10-31T23:59", False)])
def test_both_checks(issue, up, ok):
    s, e = window(CFG)
    in_window = s <= datetime.fromisoformat(up).replace(tzinfo=IST) <= e
    assert (in_window and classify(issue, "2026-10") == "pending") is ok


def test_missing_issue_date_needs_verification():
    assert classify(None, "2026-10") == "needs_verification"
    assert classify("2026-09-30", "2026-10") == "not_eligible"


def test_mis_instant_in_month():
    t = mis_instant("2026-10").astimezone(IST)
    assert (t.year, t.month, t.day, t.hour, t.minute) == (2026, 10, 31, 23, 59)
    assert mis_instant("2026-10").astimezone(ZoneInfo("UTC")).month == 10  # UTC bounds also see October
