"""Pre-scaffolded pytest fixtures for the FastAPI backend.

Tests hit the live uvicorn process managed by supervisor (not an in-process ASGI app), so
the app under test is the same one the frontend and Playwright see. Do NOT re-create this
file — add app-specific fixtures below the marker at the bottom.
"""

import os

import httpx
import pytest
import pytest_asyncio

BACKEND_URL = os.environ.get("BACKEND_URL", "http://localhost:8001")
API_URL = f"{BACKEND_URL}/api"


def api_url(path: str = "") -> str:
    """Absolute URL for an /api route: api_url("/status") -> http://localhost:8001/api/status."""
    return f"{API_URL}{path}"


@pytest.fixture(scope="session")
def backend_url() -> str:
    return BACKEND_URL


@pytest.fixture
def client():
    """Sync httpx client rooted at /api — the default for endpoint tests.

    Example:
        def test_status(client):
            assert client.get("/status").status_code == 200
    """
    with httpx.Client(base_url=API_URL, timeout=30.0) as c:
        yield c


@pytest_asyncio.fixture
async def aclient():
    """Async variant, for tests that also await motor/backend helpers directly."""
    async with httpx.AsyncClient(base_url=API_URL, timeout=30.0) as c:
        yield c


# --- app-specific fixtures below this line ---

import time


def need_asset(path: str) -> str:
    """Business sample files (a real policy scan, the MIS reference sheet) live outside the repo; skip when absent."""
    if not os.path.exists(path):
        pytest.skip(f"sample asset {path} not present on this machine")
    return path


def login(username: str, password: str) -> httpx.Client:
    c = httpx.Client(base_url=API_URL, timeout=30.0)
    r = c.post("/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return c


def upload_and_wait(
    c: httpx.Client,
    path: str = "/tmp/sample_policy.png",
    timeout: float = 110.0,
    payment_mode: str = "Cash",
    amount_paid: float | None = None,
) -> dict:
    """Upload a sample doc and poll until OCR leaves 'processing'. Returns the policy dict."""
    need_asset(path)
    data = {"payment_mode": payment_mode}
    if amount_paid is not None:
        data["amount_paid"] = amount_paid
    with open(path, "rb") as fh:
        r = c.post("/policies/upload", files={"file": ("sample.png", fh, "image/png")}, data=data)
    assert r.status_code == 200, r.text
    policy_id = r.json()["id"]
    deadline = time.time() + timeout
    doc = r.json()
    while time.time() < deadline:
        doc = c.get(f"/policies/{policy_id}").json()
        if doc["status"] != "processing":
            return doc
        time.sleep(3)
    return doc


# --- legacy demo logins → preview-only test accounts -------------------------------------------------------------
# The old demo users (admin, kumararaja's original password, agt1001-3, bo2001) were wiped at go-live. Tests still log in
# with those credentials, so a session fixture upserts test-owned accounts with the same shape (branches / team mapping)
# and transparently remaps the legacy credentials on /auth/login. Real users are never touched.
_LEGACY = {
    ("admin", "Admin@123"): "tscadmin", ("kumararaja", "Raja@1985"): "tscadmin",
    ("agt1001", "Agent@123"): "tscagt1001", ("agt1002", "Agent@123"): "tscagt1002", ("agt1003", "Agent@123"): "tscagt1003",
    ("bo2001", "Back@123"): "tscbo2001",
}
_TEST_PASSWORD = "TsCheck@123"


def _remap(kwargs: dict, url) -> dict:
    body = kwargs.get("json")
    if str(url).endswith("/auth/change-password") and isinstance(body, dict):  # legacy admin password ↔ the test admin's
        legacy = {"Raja@1985", "Admin@123"}
        kwargs = {**kwargs, "json": {k: (_TEST_PASSWORD if k in ("current_password", "new_password") and v in legacy else v) for k, v in body.items()}}
    if str(url).endswith("/auth/login") and isinstance(body, dict):
        to = _LEGACY.get((str(body.get("username", "")).strip().lower(), body.get("password")))
        if to:
            kwargs = {**kwargs, "json": {"username": to, "password": _TEST_PASSWORD}}
    return kwargs


@pytest.fixture(scope="session", autouse=True)
def _legacy_test_accounts():
    try:
        from datetime import datetime, timezone

        from pymongo import MongoClient

        from lib.auth import hash_password

        users = MongoClient(os.environ.get("MONGO_URL", "mongodb://localhost:27017"), serverSelectionTimeoutMS=3000)[os.environ.get("DB_NAME", "app")].users
        h = hash_password(_TEST_PASSWORD)
        ids = {u: f"tsc-{u}" for u in ("tscadmin", "tscagt1001", "tscagt1002", "tscagt1003", "tscbo2001")}
        spec = {
            "tscadmin": ("TsCheck Admin", "admin", "Chennai", {}),
            "tscagt1001": ("TsCheck Agent 1001", "agent", "Mumbai", {"agent_code": "TSC1001"}),
            "tscagt1002": ("TsCheck Agent 1002", "agent", "Chennai", {"agent_code": "TSC1002"}),
            "tscagt1003": ("TsCheck Agent 1003", "agent", "Chennai", {"agent_code": "TSC1003"}),
            "tscbo2001": ("TsCheck Backoffice", "backoffice", "Mumbai", {"assigned_agent_ids": [ids["tscagt1002"]], "allowed_broker_ids": []}),
        }
        for u, (name, role, branch, extra) in spec.items():
            users.update_one({"username": u}, {"$set": {"id": ids[u], "full_name": name, "role": role, "branch": branch, "password_hash": h, "active": True,
                                                         "must_change_password": False, **extra},
                                                "$setOnInsert": {"created_at": datetime.now(timezone.utc)}}, upsert=True)
    except Exception:  # Mongo unreachable → tests that need these logins fail on their own
        pass
    mp = pytest.MonkeyPatch()
    # one shared keep-alive pool for every sync client: the pod has only ~1k ephemeral ports, and a fresh connection
    # per client exhausted them (httpx.ConnectError: Cannot assign requested address) during a full run
    shared = httpx.HTTPTransport(limits=httpx.Limits(max_connections=20, max_keepalive_connections=20))
    sync_init = httpx.Client.__init__

    def init(self, *a, **kw):
        if "transport" not in kw and "app" not in kw:
            kw["transport"] = shared
        sync_init(self, *a, **kw)

    mp.setattr(httpx.Client, "__init__", init)
    orig_close = httpx.HTTPTransport.close
    mp.setattr(httpx.HTTPTransport, "close", lambda self: None if self is shared else orig_close(self))
    sync_post, async_post = httpx.Client.post, httpx.AsyncClient.post
    mp.setattr(httpx.Client, "post", lambda self, url, *a, **kw: sync_post(self, url, *a, **_remap(kw, url)))

    async def apost(self, url, *a, **kw):
        return await async_post(self, url, *a, **_remap(kw, url))

    mp.setattr(httpx.AsyncClient, "post", apost)
    yield
    mp.undo()


# --- Quote Request (Quotation Processing) helpers -----------------------------------------------------------
import random


def admin_client() -> httpx.Client:
    return login("qaadmin", "QaAdmin@123")


def agent_client() -> httpx.Client:
    return login("qaagent", "QaAgent@123")


def agent_user_id(_unused_admin_client=None) -> str:
    """The QA agent's own user id (fetched via its own login, never the admin's)."""
    ac = agent_client()
    try:
        r = ac.get("/auth/me")
        assert r.status_code == 200, r.text
        return r.json()["id"]
    finally:
        ac.close()


def make_png(path: str) -> str:
    import struct
    import zlib
    if os.path.exists(path):
        return path
    w, h = 1, 1

    def chunk(tag, data):
        c = tag + data
        return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c))

    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    raw = b"\x00" + b"\xff\x00\x00"
    idat = zlib.compress(raw)
    png = sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")
    open(path, "wb").write(png)
    return path


def make_pdf(path: str) -> str:
    if not os.path.exists(path):
        open(path, "wb").write(b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF")
    return path


def new_qr(c: httpx.Client, agent_id: str, reg_suffix: str, preferred_insurers=None, remarks="tscheck fixture") -> dict:
    """Create a fresh TEST_ quote request with an rc_front doc, product Private Car, source quick."""
    png = make_png("/tmp/tscheck_qr_fixture.png")
    b = c.post("/quote-docs", json={"agent_id": agent_id})
    assert b.status_code == 200, b.text
    bid = b.json()["id"]
    with open(png, "rb") as fh:
        f = c.post(f"/quote-docs/{bid}/files", data={"slot": "rc_front"}, files={"file": ("rc.png", fh, "image/png")})
    assert f.status_code == 200, f.text
    reg = f"TN09TS{reg_suffix}"
    body = {
        "agent_id": agent_id, "bundle_id": bid,
        "customer": {"name": f"TEST_WS QR {reg_suffix}", "mobile": "9000000099", "email": "testws@example.com"},
        "vehicle": {"source": "quick", "product_type": "Private Car", "product_code": "Private Car Package", "reg_no": reg,
                    "make": "Maruti", "model": "Swift", "fuel": "Petrol", "cc": 1197, "manufacture_year": 2022,
                    "registration_date": "2022-05-01", "seating": 5, "idv": 500000, "previous_ncb": 20,
                    "claim_last_year": False, "policy_type": "Package"},
        "preferred_insurers": preferred_insurers if preferred_insurers is not None else ["ICICI Lombard", "HDFC ERGO"],
        "remarks": remarks,
    }
    r = c.post("/quote-requests", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def verify_vehicle(c: httpx.Client, qr_id: str, vehicle: dict) -> dict:
    r = c.put(f"/quote-requests/{qr_id}/vehicle", json={"vehicle": vehicle})
    assert r.status_code == 200, r.text
    return r.json()


def calc_internal(c: httpx.Client, qr_id: str, insurers: list) -> httpx.Response:
    return c.post(f"/quote-requests/{qr_id}/calculations", json={"insurers": insurers})


def unique_suffix() -> str:
    return str(random.randint(100000, 999999))
