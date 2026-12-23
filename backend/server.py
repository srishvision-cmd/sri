import asyncio
from contextlib import asynccontextmanager
from fastapi import FastAPI, APIRouter
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
import os
import logging
import time
from pathlib import Path


ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

# MongoDB connection
from lib.db import client, ensure_indexes
from routers import auth as auth_router
from routers import users as users_router
from routers import policies as policies_router
from routers import commission as commission_router
from routers import commission_grid as commission_grid_router
from routers import margin_grid as margin_grid_router
from routers import holds as holds_router
from routers import policy_brokers as policy_brokers_router
from routers import rule_merge as rule_merge_router
from routers import business_type as business_type_router
from routers import declined_rtos as declined_rtos_router
from routers import statements as statements_router
from routers import partner_statements as partner_statements_router
from routers import commission_offsets as commission_offsets_router
from routers import cheques as cheques_router
from routers import recon as recon_router
from routers import portals as portals_router
from routers import insurers as insurers_router
from routers import onspot as onspot_router
from routers import calculator as calculator_router
from routers import ai as ai_router
from routers import rate_memory as rate_memory_router
from routers import month_ext as month_ext_router
from routers import dashboard as dashboard_router
from routers import addon_memory as addon_memory_router
from routers import vehicle_master as vehicle_master_router
from routers import portal_partner as portal_partner_router
from routers import rule_tools as rule_tools_router
from routers import payable_duplicates as payable_duplicates_router
from routers import product_remap as product_remap_router
from routers import partner_payments as partner_payments_router
from routers import recalc as recalc_router
from routers import rule_purge as rule_purge_router
from routers import margin_presets as margin_presets_router
from routers import grid_templates as grid_templates_router
from routers import auto_upload as auto_upload_router
from routers import grid_extras as grid_extras_router
from routers import quote_flow as quote_flow_router
from routers import issuance as issuance_router
from routers import password_otp as password_otp_router
from routers import rate_cards as rate_cards_router
from lib.migrations import run_migrations
from lib import payable_dedup
from lib.storage import init_storage
from lib.live_reset import ensure_bootstrap_admin
from lib import stall_watch


async def _warm_up() -> None:
    """Non-blocking boot work: storage key + resume interrupted OCR. Failures are retried lazily."""
    log = logging.getLogger(__name__)
    try:
        await init_storage()
        log.info("Object storage initialized")
    except Exception as exc:
        log.error("Object storage init failed: %s", exc)
    try:  # create the first admin only when none exists (never deletes data)
        await ensure_bootstrap_admin()
    except Exception as exc:
        log.error("Bootstrap admin failed: %s", exc)
    try:  # retired broker mode "Pay Later" means the same as Cash (pending) — rename, no data lost
        from lib.db import db
        await db.policies.update_many({"broker_payment_mode": "Pay Later"}, {"$set": {"broker_payment_mode": "Cash"}})
    except Exception as exc:
        log.error("Broker mode migration failed: %s", exc)
    try:  # new-vehicle placeholders (NEW-0001 …) → unique auto code; release wrongly-rejected duplicates
        await policies_router.fix_new_vehicle_regs()
        await policies_router.fix_rto_names()
    except Exception as exc:
        log.error("New-vehicle reg migration failed: %s", exc)
    try:
        await policies_router.requeue_stuck_ocr()
    except Exception as exc:
        log.error("OCR requeue failed: %s", exc)


async def _recover() -> None:
    """Background: finish work a previous restart interrupted (stuck OCR, unallocated upload-batch payments)."""
    from routers.policies import recover_stuck_ocr
    from routers.recon import allocate_stale_batches
    try:
        await recover_stuck_ocr()
        await allocate_stale_batches()
    except Exception:
        logging.getLogger(__name__).exception("Startup recovery failed")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # background: index builds / network calls must never delay the server answering /health
    from lib.product_master import refresh as refresh_product_master
    await refresh_product_master()  # custom Product Master names → derive_fields keeps them

    async def _pm_refresh_loop():  # keeps the in-memory name set current if more than one worker serves the API
        while True:
            await asyncio.sleep(60)
            try:
                await refresh_product_master()
            except Exception:  # noqa: BLE001
                logger.exception("product master refresh failed")
    app.state.pm_refresh = asyncio.create_task(_pm_refresh_loop())
    app.state.index_task = asyncio.create_task(ensure_indexes())
    app.state.warmup_task = asyncio.create_task(_warm_up())
    app.state.migrations_task = asyncio.create_task(run_migrations())
    app.state.dedup_task = asyncio.create_task(payable_dedup.setup())  # unique index + keys for payable rules
    app.state.vehicle_seed_task = asyncio.create_task(vehicle_master_router.seed_if_empty())
    app.state.recover_task = asyncio.create_task(_recover())
    from lib.commission_offset import initial_sweep
    app.state.offset_task = asyncio.create_task(initial_sweep())  # one-time "Apply commission offsets" at go-live
    app.state.ocr_worker = asyncio.create_task(policies_router.ocr_worker())  # durable OCR queue (policy records)
    app.state.stall_watch = asyncio.create_task(stall_watch.run())  # logs event-loop lag, CPU throttling and memory
    yield
    app.state.stall_watch.cancel()
    app.state.ocr_worker.cancel()
    client.close()


app = FastAPI(lifespan=lifespan, title="General Insurance MIS")


@app.middleware("http")
async def sliding_session(request, call_next):
    from lib.auth import renew_session

    t0 = time.monotonic()
    response = await call_next(request)
    took = time.monotonic() - t0
    if took >= stall_watch.SLOW_REQUEST_S and request.url.path != "/health":
        logging.getLogger("stall_watch").warning("SLOW REQUEST %s %s -> %s in %.1fs", request.method, request.url.path, response.status_code, took)
    renew_session(request, response)
    return response

api_router = APIRouter(prefix="/api")


@api_router.get("/")
async def root():
    return {"message": "General Insurance MIS API"}


@api_router.get("/health")
async def api_health():
    return {"status": "ok"}


# Platform liveness/readiness probe hits GET /health at the root (outside /api) — keep it
# dependency-free (no DB / storage calls) so it always answers instantly.
@app.get("/health", include_in_schema=False)
async def health():
    return {"status": "ok"}


api_router.include_router(recalc_router.router)
api_router.include_router(rule_purge_router.router)
api_router.include_router(margin_presets_router.router)
api_router.include_router(grid_templates_router.router)
from routers import product_master as product_master_router  # noqa: E402
api_router.include_router(product_master_router.router)
api_router.include_router(product_remap_router.router)  # before policies: /policies/product-remap must not hit /policies/{id}
api_router.include_router(payable_duplicates_router.router)
api_router.include_router(partner_payments_router.router)
api_router.include_router(rule_tools_router.router)  # before commission_router: /commission/rules/copy must not hit /{id}
api_router.include_router(auth_router.router)
api_router.include_router(users_router.router)
api_router.include_router(policies_router.router)
api_router.include_router(commission_router.router)
api_router.include_router(commission_grid_router.router)
api_router.include_router(margin_grid_router.router)
api_router.include_router(holds_router.router)
api_router.include_router(policy_brokers_router.router)
api_router.include_router(rule_merge_router.router)
api_router.include_router(business_type_router.router)
api_router.include_router(declined_rtos_router.router)
api_router.include_router(statements_router.router)
api_router.include_router(recon_router.router)
api_router.include_router(portals_router.router)
api_router.include_router(insurers_router.router)
api_router.include_router(onspot_router.router)
api_router.include_router(calculator_router.router)
api_router.include_router(ai_router.router)
api_router.include_router(rate_memory_router.router)
api_router.include_router(month_ext_router.router)
api_router.include_router(dashboard_router.router)
api_router.include_router(addon_memory_router.router)
api_router.include_router(vehicle_master_router.router)
api_router.include_router(portal_partner_router.router)
api_router.include_router(partner_statements_router.router)
api_router.include_router(commission_offsets_router.router)
api_router.include_router(cheques_router.router)
api_router.include_router(auto_upload_router.router)
api_router.include_router(rate_cards_router.router)
api_router.include_router(rate_cards_router.cron_router)
from routers import month_ext as month_ext_cron  # noqa: E402
api_router.include_router(month_ext_cron.cron_router)
from routers import quote_followup as quote_followup_cron  # noqa: E402
api_router.include_router(quote_followup_cron.cron_router)
from routers import vendor_tat as vendor_tat_cron  # noqa: E402
api_router.include_router(vendor_tat_cron.cron_router)
api_router.include_router(grid_extras_router.router)
api_router.include_router(quote_flow_router.router)
from routers import qr_workspace as qr_workspace_router  # noqa: E402
api_router.include_router(qr_workspace_router.router)
api_router.include_router(qr_workspace_router.cron_router)
api_router.include_router(qr_workspace_router.public_router)
api_router.include_router(issuance_router.router)
from routers import issuance_final as issuance_final_router  # noqa: E402
api_router.include_router(issuance_final_router.router)
api_router.include_router(password_otp_router.router)

# Include the router in the main app
from routers import stmt_register as stmt_register_router  # noqa: E402
api_router.include_router(stmt_register_router.router)

app.include_router(api_router)

# The UI calls /api on its own origin (same-origin needs no CORS). Only explicitly listed origins may call cross-origin;
# a "*" setting is treated as "no cross-origin access" instead of "any website".
_cors = [o.strip() for o in os.environ.get('CORS_ORIGINS', '').split(',') if o.strip() and o.strip() != '*']
app.add_middleware(
    CORSMiddleware,
    allow_credentials=bool(_cors),
    allow_origins=_cors,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Content-Type"],
)

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)
