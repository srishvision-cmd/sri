# RCA — "Locked Quote page not Viewed to Backoffice Team" (PIR-261219-00006)

**Mode:** Read-only production RCA. No deploy/manifest changes made.
**App:** insurance-mis-portal · active run 41ada5ff-caa3-4e8f-a1de-90315ba8ace0 · db insurance-mis-portal-app

## Verdict
**The reported hypothesis is DISPROVEN by production data and logs.** No backoffice user is blocked from PIR-261219-00006 or QR-261219-00009. The PIR is visible to BOTH backoffice users and has been actively worked on by Sherlin. There are ZERO 404/403/500 responses for `/api/issuance/*`, `/api/policy-queue`, or `/api/quote-requests/*` in the last 12 hours — all returned 200.

## Evidence

### (1) issuance_requests — PIR-261219-00006
(Note: `PIR-261219-00006` is the `number` field; the UUID `id` is different.)
- `id`: `536f6fc7-6298-477c-8082-9bdf393f2476`
- `number`: `PIR-261219-00006`
- `agent_id`: `bb981919-538c-422f-99a7-c1b39cc8446d` (Babu, username agt1069)
- `status`: `open`, `stage`: `working`
- `assigned_to_id`: `null`
- `quote_request_id`: `bcd8b455-699c-4daa-91c7-0fbf398aaad8` (QR-261219-00009)
- Timeline shows `Backoffice working on it · Sherlin` at 2026-12-19 11:14:05 — i.e. a backoffice user already opened AND mutated this PIR.

### (2) Backoffice users (role=backoffice) — only 2 exist
- **Aravind** (username bo2001) id `aa5d4e27-bc9e-4a66-80e6-6186b21ce6cc` — `assigned_agent_ids: []`, `branch: "Chennai"`, `allowed_broker_ids: ["31569e7f-..."]`
- **Sherlin** (username bo2002) id `b39dd918-0f77-444c-82cc-c5c9ad1e985d` — `assigned_agent_ids: []`, `branch: "Chennai"`, `allowed_broker_ids: ["31569e7f-..."]`

### Scope logic (read from source, routers/issuance.py:132 `pir_scope`)
```python
if user.role == "backoffice":
    return {"agent_id": {"$in": user.assigned_agent_ids}} if user.assigned_agent_ids else {}
```
**An EMPTY `assigned_agent_ids` returns `{}` → the backoffice user sees ALL PIRs.** The agent-id filter only engages when the list is NON-empty. Babu's agent_id is indeed absent from both backoffice users' lists — but both lists are EMPTY, so this grants full visibility, it does not cause a 404. There is no broker filter in `pir_scope`; `allowed_broker_ids` is irrelevant here.

`/api/policy-queue` (routers/issuance_final.py:612) builds its base filter from the same `pir_scope(user)` → `{}` for both users → the PIR appears in the queue. The logged default call `GET /api/policy-queue?bucket=all&assigned=&...` carries no extra agent filter.

Processing gate `_can_process` (issuance_final.py:140): a partner handled by NO backoffice user (hs empty) → ANY backoffice user may process. Babu is unhandled, so Sherlin was allowed to set stage=working (confirmed by the 200 on `POST /api/issuance/536.../stage`).

### (3) Backend logs — GET /api/issuance/*, /api/policy-queue (last 6–12h)
All relevant requests returned **200 OK**:
- `GET /api/issuance/536f6fc7-...` → 200 (many times, incl. ×6)
- `GET /api/policy-queue?...` → 200
- `POST /api/issuance/536.../stage` → 200, `POST .../submit` → 200, `PUT .../customer` → 200
- status histogram over 12h: only 200s on these routes. The ONLY 404s in the whole window are unrelated: `GET /api/calculator/insurers/{name}/logo` (missing insurer logo image files). No 403/500 anywhere.

### (4) quote_requests — QR-261219-00009 visibility
- `id`: `bcd8b455-699c-4daa-91c7-0fbf398aaad8`, `branch: "Chennai"`, `assigned_to_id: b39dd918 (Sherlin)`, `status: working`
- `qr_scope` (routers/quote_flow.py:89) for a backoffice user WITH a branch → `{"$or": [{"assigned_to_id": user.id}, {"branch": user.branch}]}`.
- QR branch=Chennai ⇒ **both** Aravind and Sherlin see it (Aravind via branch match, Sherlin via branch + assigned_to_id). Confirmed live: `GET /api/quote-requests/bcd8b455-...` → 200.

## Root cause
There is no backend access-control defect for this PIR/QR. Both backoffice users have empty `assigned_agent_ids`, which the code treats as "see everything", so PIR-261219-00006 and QR-261219-00009 are fully visible to the entire backoffice team — and the logs show the PIR being fetched and mutated (200) by backoffice. The symptom "not viewed to Backoffice" is not reproducible from DB state, scope logic, or server logs.

## What could still explain the user's experience (not backend scope)
- A stale frontend bundle / cached session on the reporting user's browser (hard refresh / incognito).
- A transient issue already resolved — the PIR is currently open/working and being handled by Sherlin.
- The reporter may be a different user/role, or hit a different PIR/URL than the one described.

## Suggested fixes
- **User — test_and_verify / user_checks_and_decides:** Hard-refresh / incognito and retry opening PIR-261219-00006 as the specific backoffice user who reported it. If it still fails, capture the exact username, timestamp, URL and the failing request (DevTools Network: path + status). Backend logs currently show only 200s for this PIR, so the failing request needs to be pinned down before any code change.
- **Optional product note (NOT the cause here):** If the business intent is that a backoffice user with an empty `assigned_agent_ids` should see NOTHING (rather than everything), that is a deliberate behavior change in `pir_scope`/`qr_scope` and would be an E1/code task — but current data shows the opposite requirement is what's implemented and working.
