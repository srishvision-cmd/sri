"""AI vehicle pictures for quotations: one flat illustrated side view per make + model (Gemini Nano Banana via the Emergent LLM key),
generated once, cached in object storage (collection vehicle_images). Never blocks a PDF: the PDF uses a ready picture or none."""
import asyncio
import base64
import logging
import os
import re
import uuid
from typing import Optional

from emergentintegrations.llm.chat import LlmChat, UserMessage

from lib.db import db
from lib.storage import get_object, object_path, put_object
from models.common import now_utc

log = logging.getLogger(__name__)
MODEL = "gemini-3.1-flash-image-preview"
_running: set = set()


def vkey(make: Optional[str], model: Optional[str]) -> Optional[str]:
    k = re.sub(r"[^a-z0-9]+", "-", f"{make or ''} {model or ''}".lower()).strip("-")
    return k if make and model and len(k) >= 3 else None


def _shrink(raw: bytes) -> bytes:
    """≤640 px wide JPEG on white — keeps the quotation PDF small."""
    import io
    from PIL import Image
    im = Image.open(io.BytesIO(raw)).convert("RGBA")
    bg = Image.new("RGB", im.size, "white")
    bg.paste(im, mask=im.split()[3])
    bg.thumbnail((640, 640))
    out = io.BytesIO()
    bg.save(out, "JPEG", quality=82)
    return out.getvalue()


async def generate(make: str, model: str, product: str) -> Optional[bytes]:
    key = vkey(make, model)
    if not key or key in _running:
        return None
    _running.add(key)
    try:
        prompt = (f"Flat vector illustration of a {make} {model} ({product}), clean side view, simple flat colours, soft shadow under the wheels, "
                  "plain white background, no text, no logos, no people, centred, wide landscape framing.")
        chat = LlmChat(api_key=os.environ["EMERGENT_LLM_KEY"], session_id=f"vimg-{uuid.uuid4().hex[:8]}", system_message="You create clean flat vehicle illustrations.")
        chat.with_model("gemini", MODEL).with_params(modalities=["image", "text"])
        _, images = await asyncio.wait_for(chat.send_message_multimodal_response(UserMessage(text=prompt)), timeout=90)
        if not images:
            raise RuntimeError("no image returned")
        data = _shrink(base64.b64decode(images[0]["data"]))
        path = object_path("vehicle-images", key, ".jpg")
        await put_object(path, data, "image/jpeg")
        await db.vehicle_images.update_one({"key": key}, {"$set": {"key": key, "make": make, "model": model, "product": product, "storage_path": path,
                                                                   "status": "ready", "at": now_utc().isoformat()}}, upsert=True)
        return data
    except Exception as e:  # noqa: BLE001 — a missing picture never blocks a quotation
        log.warning(f"vehicle image failed {key}: {e}")
        await db.vehicle_images.update_one({"key": key}, {"$set": {"key": key, "status": "failed", "error": str(e)[:160], "at": now_utc().isoformat()}}, upsert=True)
        return None
    finally:
        _running.discard(key)


async def cached(make: Optional[str], model: Optional[str]) -> Optional[bytes]:
    key = vkey(make, model)
    d = await db.vehicle_images.find_one({"key": key, "status": "ready"}, {"_id": 0}) if key else None
    if not d:
        return None
    try:
        return (await get_object(d["storage_path"]))[0]
    except Exception:  # noqa: BLE001
        return None
