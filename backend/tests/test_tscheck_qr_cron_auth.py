"""Hourly pending reminders cron endpoint: POST /api/cron/qr-pending requires the bearer webhook secret -> 401 without it."""
import os

from .conftest import client


def test_cron_qr_pending_requires_bearer(client):
    r = client.post("/cron/qr-pending", json={})
    assert r.status_code == 401, r.text

    bad = client.post("/cron/qr-pending", json={}, headers={"Authorization": "Bearer wrong-secret-value"})
    assert bad.status_code == 401, bad.text

    secret = os.environ.get("WEBHOOK_CRON_SECRET")
    if secret:
        ok = client.post("/cron/qr-pending", json={}, headers={"Authorization": f"Bearer {secret}"})
        assert ok.status_code == 200, ok.text
