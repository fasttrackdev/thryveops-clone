# main.py
from fastapi import FastAPI, Query, APIRouter, Depends, HTTPException, Body
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, EmailStr
from typing import Any, Dict, List, Optional, Literal, Set, Tuple
import hashlib
import asyncio

import os, ssl, logging, time as time_module, secrets
import re
from datetime import datetime, date, time, timedelta

# ---- Env ----
from dotenv import load_dotenv
load_dotenv()

# ---- Embeddings ----
from sentence_transformers import SentenceTransformer

# ---- Qdrant ----
from qdrant_client import QdrantClient
from qdrant_client.models import Filter, FieldCondition, MatchValue
from qdrant_client.http.models import VectorParams, Distance, PointStruct, FilterSelector

# ---- DB / OpenAI ----
import aiomysql
from openai import OpenAI
import httpx

# ---- Auth ----
from auth import verify_token

# ---- SOP Files ----
from all_sops import SAMPLE_SOPS

log = logging.getLogger("uvicorn.error")
CLAIMS_NS = "https://thryveclubs.pro/claims"

# =================================
# Config
# =================================

OPENAI_API_KEY = os.getenv("OPENAI_API_KEY")
OPENAI_MODEL = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
openai_client = OpenAI(api_key=OPENAI_API_KEY)


def _parse_chat_model_options(raw: Optional[str]) -> List[Dict[str, str]]:
    if not raw:
        return []
    options: List[Dict[str, str]] = []
    for part in raw.split(","):
        item = part.strip()
        if not item:
            continue
        if "|" in item:
            value, label = item.split("|", 1)
        else:
            value, label = item, item
        value = value.strip()
        label = label.strip() or value
        if value:
            options.append({"id": value, "label": label})
    return options


RAW_CHAT_MODELS = os.getenv("CHAT_MODEL_OPTIONS") or os.getenv("OPENAI_MODEL_OPTIONS")
STATIC_CHAT_MODEL_OPTIONS = _parse_chat_model_options(RAW_CHAT_MODELS)
DEFAULT_CHAT_MODEL = OPENAI_MODEL
CHAT_MODEL_CACHE_TTL_SECONDS = int(os.getenv("CHAT_MODEL_CACHE_TTL", "900"))
CHAT_MODEL_FILTER_PREFIXES = tuple(
    filter(None, [p.strip() for p in os.getenv("CHAT_MODEL_FILTER_PREFIXES", "gpt,o,omni").split(",")])
)
CHAT_MODEL_CACHE: Dict[str, Any] = {"items": None, "timestamp": 0.0}


def _merge_chat_model_options(*option_lists: List[List[Dict[str, str]]]) -> List[Dict[str, str]]:
    merged: List[Dict[str, str]] = []
    seen: Set[str] = set()
    for option_list in option_lists:
        if not option_list:
            continue
        for opt in option_list:
            if not isinstance(opt, dict):
                continue
            model_id = opt.get("id")
            if not model_id or model_id in seen:
                continue
            label = opt.get("label") or model_id
            merged.append({"id": model_id, "label": label})
            seen.add(model_id)
    return merged


def _should_include_chat_model(model_id: str) -> bool:
    if not CHAT_MODEL_FILTER_PREFIXES:
        return True
    return model_id.startswith(CHAT_MODEL_FILTER_PREFIXES)


async def _fetch_remote_chat_models() -> List[Dict[str, str]]:
    if not OPENAI_API_KEY:
        return []
    loop = asyncio.get_running_loop()

    try:
        resp = await loop.run_in_executor(None, lambda: openai_client.models.list())
    except Exception:
        log.exception("Failed to fetch chat models from provider")
        return []

    data = getattr(resp, "data", None) or []
    options: List[Dict[str, str]] = []
    for item in data:
        if isinstance(item, dict):
            model_id = item.get("id")
            display_name = item.get("display_name") or item.get("id")
        else:
            model_id = getattr(item, "id", None)
            display_name = getattr(item, "display_name", None) or model_id
        if not model_id or not _should_include_chat_model(model_id):
            continue
        options.append({"id": model_id, "label": display_name or model_id})

    options.sort(key=lambda o: o["id"])
    return options


async def get_chat_model_options(force_refresh: bool = False) -> List[Dict[str, str]]:
    now = time_module.time()
    cached = CHAT_MODEL_CACHE.get("items")
    cached_ts = CHAT_MODEL_CACHE.get("timestamp", 0.0)
    if cached and not force_refresh and (now - cached_ts) < CHAT_MODEL_CACHE_TTL_SECONDS:
        return cached

    remote_options: List[Dict[str, str]] = []
    if not STATIC_CHAT_MODEL_OPTIONS:
        remote_options = await _fetch_remote_chat_models()

    combined = _merge_chat_model_options(
        STATIC_CHAT_MODEL_OPTIONS,
        remote_options,
        [{"id": DEFAULT_CHAT_MODEL, "label": DEFAULT_CHAT_MODEL}],
    )
    if not combined:
        combined = [{"id": DEFAULT_CHAT_MODEL, "label": DEFAULT_CHAT_MODEL}]

    CHAT_MODEL_CACHE["items"] = combined
    CHAT_MODEL_CACHE["timestamp"] = now
    return combined

DEFAULT_SYSTEM_PROMPT_PATH = os.getenv("SYSTEM_PROMPT_PATH", "Instructions for thryve Ops Custom GPT.txt")
CARE_SYSTEM_PROMPT_PATH = os.getenv("CARE_SYSTEM_PROMPT_PATH", "CARE Formula Instructions.txt")


def _load_system_prompt(path: str) -> str:
    try:
        with open(path, "r", encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        log.warning("System prompt file not found: %s", path)
    except Exception:
        log.exception("Failed to load system prompt from %s", path)
    return ""


DEFAULT_SYSTEM_PROMPT = _load_system_prompt(DEFAULT_SYSTEM_PROMPT_PATH)
CARE_SYSTEM_PROMPT = _load_system_prompt(CARE_SYSTEM_PROMPT_PATH)

CARE_ENTITY_TERMS = ("member", "guest", "resident", "player", "customer", "client")
CARE_EMOTION_TERMS = (
    "mad",
    "angry",
    "upset",
    "frustrated",
    "frustrating",
    "disappointed",
    "disappoint",
    "nervous",
    "anxious",
    "worried",
    "concerned",
    "emotional",
    "escalate",
    "escalation",
    "difficult conversation",
    "hard conversation",
    "bad news",
)
CARE_COMM_TERMS = (
    "how should i",
    "how do i",
    "how can i",
    "tell",
    "inform",
    "explain",
    "communicate",
    "let ",
    "break the news",
    "handle the conversation",
    "talk to",
    "talk with",
    "speak to",
    "address",
)


def _should_use_care_prompt(message: Optional[str], history: Optional[List["ChatMessage"]]) -> bool:
    if not message and not history:
        return False

    corpus_parts: List[str] = [message] if message else []
    if history:
        for item in history:
            try:
                if getattr(item, "role", None) == "user" and getattr(item, "content", None):
                    corpus_parts.append(item.content)
            except AttributeError:
                continue

    haystack = " ".join(corpus_parts).lower()
    if not haystack.strip():
        return False

    if "care formula" in haystack or ("care" in haystack and "formula" in haystack):
        return True

    if "member" in haystack:
        for keyword in ("problem", "issue", "help", "assist", "support", "struggling", "struggle", "concern"):
            if keyword in haystack:
                return True

    entity_hit = any(term in haystack for term in CARE_ENTITY_TERMS)
    emotion_hit = any(term in haystack for term in CARE_EMOTION_TERMS)
    comm_hit = any(term in haystack for term in CARE_COMM_TERMS)

    if entity_hit and emotion_hit and (comm_hit or "how should we" in haystack or "how do we" in haystack):
        return True

    if emotion_hit and "member" in haystack:
        return True

    return False


def _get_system_prompt_for_request(message: str, history: Optional[List["ChatMessage"]]) -> str:
    if _should_use_care_prompt(message, history):
        return CARE_SYSTEM_PROMPT or DEFAULT_SYSTEM_PROMPT
    return DEFAULT_SYSTEM_PROMPT

# Embedding model (384-dim)
embedding_model = SentenceTransformer("all-MiniLM-L6-v2")

def get_embedding(text: str) -> list[float]:
    return embedding_model.encode(text).tolist()

# FastAPI
app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # tighten in prod
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# DB config (DigitalOcean requires TLS)
DB_HOST = os.getenv("DB_HOST")
DB_PORT = int(os.getenv("DB_PORT", "25060"))
DB_USER = os.getenv("DB_USER", "doadmin")
DB_PASS = os.getenv("DB_PASS")
DB_NAME = os.getenv("DB_NAME", "defaultdb")
MYSQL_CA = os.getenv("MYSQL_CA")  # optional path to CA

AUTH0_DOMAIN = os.getenv("AUTH0_DOMAIN")
AUTH0_MGMT_CLIENT_ID = os.getenv("AUTH0_MGMT_CLIENT_ID")
AUTH0_MGMT_CLIENT_SECRET = os.getenv("AUTH0_MGMT_CLIENT_SECRET")
AUTH0_DB_CONNECTION = os.getenv("AUTH0_DB_CONNECTION")
AUTH0_DB_CONNECTION_ID = os.getenv("AUTH0_DB_CONNECTION_ID")
AUTH0_PASSWORD_RESULT_URL = os.getenv("AUTH0_PASSWORD_RESULT_URL")
AUTH0_CLIENT_ID = os.getenv("AUTH0_CLIENT_ID")
try:
    AUTH0_INVITE_TTL_SECONDS = int(os.getenv("AUTH0_INVITE_TTL_SECONDS", "0") or "0")
except ValueError:
    AUTH0_INVITE_TTL_SECONDS = 0

app.state.db_pool = None
app.state.auth0_token_cache = {"access_token": None, "expires_at": 0.0}

# Qdrant
QDRANT_HOST = os.getenv("QDRANT_HOST", "localhost")
QDRANT_PORT = int(os.getenv("QDRANT_PORT", "6333"))
qdrant_client = QdrantClient(host=QDRANT_HOST, port=QDRANT_PORT)
COLLECTION_NAME = "sops"

def ensure_collection():
    existing = {c.name for c in qdrant_client.get_collections().collections}
    if COLLECTION_NAME not in existing:
        qdrant_client.create_collection(
            collection_name=COLLECTION_NAME,
            vectors_config=VectorParams(size=384, distance=Distance.COSINE),
        )

# Default club
DEFAULT_CLUB_SLUG = os.getenv("DEFAULT_CLUB_SLUG", "st-davids")
DEFAULT_CLUB_NAME = os.getenv("DEFAULT_CLUB_NAME", "St Davids")

MEMBERSHIP_ROLE_PRIORITY = {
    "member": 1,
    "manager": 5,
}


MODEL_TOKEN_PRICING: Dict[str, Dict[str, float]] = {
    # Pricing per token (USD) derived from public OpenAI pricing tables.
    # (price per million tokens) / 1_000_000 => price per single token.
    "gpt-5": {"input": 1.25e-6, "cached_input": 1.25e-7, "output": 1.0e-5},
    "gpt-5-mini": {"input": 2.5e-7, "cached_input": 2.5e-8, "output": 2.0e-6},
    "gpt-5-nano": {"input": 5.0e-8, "cached_input": 5.0e-9, "output": 4.0e-7},
    "gpt-5-chat-latest": {"input": 1.25e-6, "cached_input": 1.25e-7, "output": 1.0e-5},
    "gpt-5-codex": {"input": 1.25e-6, "cached_input": 1.25e-7, "output": 1.0e-5},
    "gpt-4.1": {"input": 2.0e-6, "cached_input": 5.0e-7, "output": 8.0e-6},
    "gpt-4.1-mini": {"input": 4.0e-7, "cached_input": 1.0e-7, "output": 1.6e-6},
    "gpt-4.1-nano": {"input": 1.0e-7, "cached_input": 2.5e-8, "output": 4.0e-7},
    "gpt-4o": {"input": 2.5e-6, "cached_input": 1.25e-6, "output": 1.0e-5},
    "gpt-4o-2024-05-13": {"input": 5.0e-6, "output": 1.5e-5},
    "gpt-4o-mini": {"input": 1.5e-7, "cached_input": 7.5e-8, "output": 6.0e-7},
    "gpt-realtime": {"input": 4.0e-6, "cached_input": 4.0e-7, "output": 1.6e-5},
    "gpt-4o-realtime-preview": {"input": 5.0e-6, "cached_input": 2.5e-6, "output": 2.0e-5},
    "gpt-4o-mini-realtime-preview": {"input": 6.0e-7, "cached_input": 3.0e-7, "output": 2.4e-6},
    "gpt-audio": {"input": 2.5e-6, "output": 1.0e-5},
    "gpt-4o-audio-preview": {"input": 2.5e-6, "output": 1.0e-5},
    "gpt-4o-mini-audio-preview": {"input": 1.5e-7, "output": 6.0e-7},
    "gpt-3.5-turbo": {"input": 5.0e-7, "output": 1.5e-6},
    "gpt-4o-mini-search-preview": {"input": 1.5e-7, "output": 6.0e-7},
    "gpt-4o-search-preview": {"input": 2.5e-6, "output": 1.0e-5},
    "gpt-image-1": {"input": 5.0e-6, "cached_input": 1.25e-6, "output": 0.0},
    "computer-use-preview": {"input": 3.0e-6, "output": 1.2e-5},
    "o1": {"input": 1.5e-5, "cached_input": 7.5e-6, "output": 6.0e-5},
    "o1-pro": {"input": 1.5e-4, "output": 6.0e-4},
    "o1-mini": {"input": 1.1e-6, "cached_input": 5.5e-7, "output": 4.4e-6},
    "o3": {"input": 2.0e-6, "cached_input": 5.0e-7, "output": 8.0e-6},
    "o3-pro": {"input": 2.0e-5, "output": 8.0e-5},
    "o3-mini": {"input": 1.1e-6, "cached_input": 5.5e-7, "output": 4.4e-6},
    "o3-deep-research": {"input": 1.0e-5, "cached_input": 2.5e-6, "output": 4.0e-5},
    "o4-mini": {"input": 1.1e-6, "cached_input": 2.75e-7, "output": 4.4e-6},
    "o4-mini-deep-research": {"input": 2.0e-6, "cached_input": 5.0e-7, "output": 8.0e-6},
    "codex-mini-latest": {"input": 1.5e-6, "cached_input": 3.75e-7, "output": 6.0e-6},
}

MODEL_PRICE_ALIASES: Dict[str, str] = {
    "o4-mini": "gpt-4o-mini",
    "gpt4o": "gpt-4o",
    "gpt4o-mini": "gpt-4o-mini",
}

COST_ROUND_PLACES = 6


def _normalize_model_key(model: Optional[str]) -> Optional[str]:
    if not model:
        return None
    key = model.strip().lower()
    if not key:
        return None
    return MODEL_PRICE_ALIASES.get(key, key)


def _compute_token_cost(
    model: Optional[str], tokens_in: int, tokens_out: int
) -> Tuple[float, float, float, bool]:
    key = _normalize_model_key(model)
    if not key:
        return 0.0, 0.0, 0.0, False

    pricing = MODEL_TOKEN_PRICING.get(key)
    if not pricing:
        return 0.0, 0.0, 0.0, False

    cost_in = pricing["input"] * max(tokens_in, 0)
    cost_out = pricing["output"] * max(tokens_out, 0)
    total = cost_in + cost_out
    return total, cost_in, cost_out, True


def _round_cost(value: float) -> float:
    return round(value, COST_ROUND_PLACES)


def _normalize_site_role(value: Optional[str]) -> str:
    """Map any supported site role text variant down to canonical values."""
    if value is None:
        return "member"

    if isinstance(value, str):
        text = value.strip().lower()
    else:
        try:
            text = str(value).strip().lower()
        except Exception:
            return "member"

    if not text:
        return "member"

    normalized = re.sub(r"[\s_]+", "-", text)
    if normalized == "superadmin":
        normalized = "super-admin"

    return "super-admin" if normalized == "super-admin" else "member"


def _normalize_email(value: str) -> str:
    if not value:
        return ""
    return value.strip().lower()


def _auth0_management_configured() -> bool:
    required = [
        AUTH0_DOMAIN,
        AUTH0_MGMT_CLIENT_ID,
        AUTH0_MGMT_CLIENT_SECRET,
        AUTH0_DB_CONNECTION,
    ]
    return all(required)


async def _get_auth0_management_token() -> str:
    if not _auth0_management_configured():
        raise HTTPException(status_code=500, detail="auth0_management_not_configured")

    cache = getattr(app.state, "auth0_token_cache", None)
    now = time_module.time()
    if cache and cache.get("access_token") and now < cache.get("expires_at", 0) - 30:
        return cache["access_token"]

    token_url = f"https://{AUTH0_DOMAIN}/oauth/token"
    data = {
        "grant_type": "client_credentials",
        "client_id": AUTH0_MGMT_CLIENT_ID,
        "client_secret": AUTH0_MGMT_CLIENT_SECRET,
        "audience": f"https://{AUTH0_DOMAIN}/api/v2/",
    }
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(token_url, data=data)
    except httpx.HTTPError as exc:
        log.exception("auth0 token request failed")
        raise HTTPException(status_code=502, detail="auth0_token_request_failed") from exc

    if resp.status_code >= 400:
        log.error("auth0 token request error %s: %s", resp.status_code, resp.text)
        raise HTTPException(status_code=502, detail="auth0_token_request_failed")

    token_payload = resp.json()
    access_token = token_payload.get("access_token")
    if not access_token:
        log.error("auth0 token response missing access_token: %s", token_payload)
        raise HTTPException(status_code=502, detail="auth0_token_request_failed")

    expires_in = token_payload.get("expires_in") or 0
    try:
        expires_in = int(expires_in)
    except (TypeError, ValueError):
        expires_in = 0

    app.state.auth0_token_cache = {
        "access_token": access_token,
        "expires_at": now + max(expires_in - 30, 60),
    }
    return access_token


async def _auth0_get_user_by_email(email: str, token: str) -> Optional[Dict[str, Any]]:
    url = f"https://{AUTH0_DOMAIN}/api/v2/users-by-email"
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(url, params={"email": email}, headers=headers)
    except httpx.HTTPError as exc:
        log.exception("auth0 users-by-email request failed")
        raise HTTPException(status_code=502, detail="auth0_users_lookup_failed") from exc

    if resp.status_code >= 400:
        log.error("auth0 users-by-email error %s: %s", resp.status_code, resp.text)
        raise HTTPException(status_code=502, detail="auth0_users_lookup_failed")

    data = resp.json()
    if isinstance(data, list) and data:
        return data[0]
    return None


async def _auth0_create_user(email: str, token: str) -> Optional[Dict[str, Any]]:
    password = secrets.token_urlsafe(16)
    payload = {
        "connection": AUTH0_DB_CONNECTION,
        "email": email,
        "password": password,
        "email_verified": False,
        "verify_email": False,
    }
    url = f"https://{AUTH0_DOMAIN}/api/v2/users"
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(url, json=payload, headers=headers)
    except httpx.HTTPError as exc:
        log.exception("auth0 create user request failed")
        raise HTTPException(status_code=502, detail="auth0_create_user_failed") from exc

    if resp.status_code == 409:
        log.info("auth0 user already exists for email %s", email)
        return None

    if resp.status_code >= 400:
        try:
            error_payload = resp.json()
        except ValueError:
            error_payload = {"message": resp.text}
        log.error("auth0 create user error %s: %s", resp.status_code, error_payload)
        message = ""
        if isinstance(error_payload, dict):
            message = error_payload.get("message") or error_payload.get("error_description") or ""
        detail = "auth0_create_user_failed"
        if message:
            detail = f"{detail}: {message}"
        raise HTTPException(status_code=502, detail=detail)

    return resp.json()


def _auth0_change_password_configured() -> bool:
    required = [
        AUTH0_DOMAIN,
        AUTH0_CLIENT_ID,
        AUTH0_DB_CONNECTION,
    ]
    return all(required)


async def _auth0_send_password_change_email(email: str) -> Dict[str, Any]:
    if not _auth0_change_password_configured():
        raise HTTPException(status_code=500, detail="auth0_invitation_not_configured")

    payload: Dict[str, Any] = {
        "client_id": AUTH0_CLIENT_ID,
        "email": email,
        "connection": AUTH0_DB_CONNECTION,
    }
    if AUTH0_PASSWORD_RESULT_URL:
        payload["result_url"] = AUTH0_PASSWORD_RESULT_URL

    url = f"https://{AUTH0_DOMAIN}/dbconnections/change_password"
    headers = {"Content-Type": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(url, json=payload, headers=headers)
    except httpx.HTTPError as exc:
        log.exception("auth0 change password request failed")
        raise HTTPException(status_code=502, detail="auth0_invitation_failed") from exc

    if resp.status_code >= 400:
        log.error("auth0 change password error %s: %s", resp.status_code, resp.text)
        raise HTTPException(status_code=502, detail="auth0_invitation_failed")

    try:
        message = resp.json()
    except ValueError:
        message = {"message": resp.text}
    return message


def _extract_club_hint(value: Any) -> Dict[str, Any]:
    if isinstance(value, dict):
        return {
            "club_id": value.get("club_id") or value.get("id"),
            "club_slug": value.get("club_slug") or value.get("slug"),
        }
    if isinstance(value, int):
        return {"club_id": value}
    if isinstance(value, str):
        return {"club_slug": value}
    return {}


def _iter_club_role_entries(raw_roles: Any) -> List[Dict[str, Any]]:
    if raw_roles is None:
        return []
    roles: List[Dict[str, Any]] = []
    iterable = raw_roles if isinstance(raw_roles, (list, tuple)) else [raw_roles]
    for entry in iterable:
        normalized: Dict[str, Any] = {}
        if isinstance(entry, dict):
            normalized = {
                "club_id": entry.get("club_id") or entry.get("id"),
                "club_slug": entry.get("club_slug") or entry.get("slug"),
                "role": _normalize_membership_role(entry.get("role")),
            }
        elif isinstance(entry, (list, tuple)) and len(entry) >= 2:
            normalized = {
                "club_id": entry[0] if isinstance(entry[0], int) else None,
                "club_slug": entry[0] if isinstance(entry[0], str) else None,
                "role": _normalize_membership_role(entry[1]),
            }
        else:
            continue

        if normalized.get("role"):
            roles.append(normalized)
    return roles


async def _ensure_club_from_hint(conn, hint: Dict[str, Any]) -> Optional[int]:
    if not hint:
        return None
    club_id = hint.get("club_id")
    if club_id is not None:
        try:
            return int(club_id)
        except (TypeError, ValueError):
            pass

    slug = hint.get("club_slug")
    if not slug:
        return None

    name = hint.get("club_name") or hint.get("name")
    if not name and isinstance(slug, str):
        name = slug.replace("-", " ").title()

    return await get_or_create_club(conn, slug, name or slug)


def _parse_date_param(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        clean = value.strip()
        if not clean:
            return None
        dt = datetime.strptime(clean, "%Y-%m-%d")
        return datetime.combine(dt.date(), time.min)
    except Exception:
        return None


def _build_usage_filter_clause(
    start_dt: Optional[datetime],
    end_dt: Optional[datetime],
    user_ids: Optional[List[int]],
    model_ids: Optional[List[str]] = None,
) -> tuple[str, List[Any]]:
    clauses: List[str] = []
    params: List[Any] = []

    if user_ids:
        placeholders = ",".join(["%s"] * len(user_ids))
        clauses.append(f"c.user_id IN ({placeholders})")
        params.extend(user_ids)

    if start_dt:
        clauses.append("m.created_at >= %s")
        params.append(start_dt)

    if end_dt:
        clauses.append("m.created_at < %s")
        params.append(end_dt)

    if model_ids:
        placeholders = ",".join(["%s"] * len(model_ids))
        clauses.append(f"m.model IN ({placeholders})")
        params.extend(model_ids)

    return " AND ".join(clauses), params

# =================================
# DB helpers
# =================================
_SLUG_SANITIZE_RE = re.compile(r"[^a-z0-9]+")


def _slugify(value: Optional[str]) -> str:
    if not value:
        return ""
    slug = _SLUG_SANITIZE_RE.sub('-', value.strip().lower())
    slug = re.sub(r'-{2,}', '-', slug).strip('-')
    return slug


async def get_or_create_club(conn, slug: str, name: str) -> int:
    async with conn.cursor(aiomysql.DictCursor) as cur:
        await cur.execute("SELECT id FROM clubs WHERE slug=%s LIMIT 1", (slug,))
        row = await cur.fetchone()
        if row:
            return row["id"]
        await cur.execute("INSERT INTO clubs (slug, name) VALUES (%s,%s)", (slug, name))
        return cur.lastrowid

def _normalize_membership_role(role: Optional[str]) -> str:
    r = (role or "member").strip().lower()
    return r if r in MEMBERSHIP_ROLE_PRIORITY else "member"


async def ensure_membership(conn, user_id: int, club_id: int, role: str = "member", is_primary: int = 0):
    role_normalized = _normalize_membership_role(role)
    async with conn.cursor(aiomysql.DictCursor) as cur:
        await cur.execute(
            "SELECT id, role, is_primary FROM user_memberships WHERE user_id=%s AND club_id=%s LIMIT 1",
            (user_id, club_id),
        )
        existing = await cur.fetchone()

        requested_primary = 1 if is_primary else 0

        if existing:
            current_role = _normalize_membership_role(existing.get("role"))
            should_upgrade_role = (
                MEMBERSHIP_ROLE_PRIORITY.get(role_normalized, 0)
                > MEMBERSHIP_ROLE_PRIORITY.get(current_role, 0)
            )
            should_set_primary = requested_primary and not bool(existing.get("is_primary"))

            if should_upgrade_role or should_set_primary:
                await cur.execute(
                    "UPDATE user_memberships SET role=%s, is_primary=%s WHERE id=%s",
                    (
                        role_normalized if should_upgrade_role else current_role,
                        1 if (should_set_primary or existing.get("is_primary")) else 0,
                        existing["id"],
                    ),
                )
        else:
            await cur.execute(
                """
                INSERT INTO user_memberships (user_id, club_id, role, is_primary)
                VALUES (%s,%s,%s,%s)
                """,
                (user_id, club_id, role_normalized, requested_primary),
            )


async def _get_user_by_sub(pool, sub: str):
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                "SELECT id, auth0_sub, email, name, site_role FROM users WHERE auth0_sub = %s LIMIT 1",
                (sub,)
            )
            row = await cur.fetchone()
            if not row:
                raise ValueError("User not found for token subject")
            return row


async def _get_memberships_for_user(pool, user_id: int) -> List[Dict[str, Any]]:
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                """
                SELECT
                    um.club_id,
                    um.role,
                    um.is_primary,
                    c.slug AS club_slug,
                    c.name AS club_name
                FROM user_memberships um
                JOIN clubs c ON c.id = um.club_id
                WHERE um.user_id = %s
                ORDER BY um.is_primary DESC, um.club_id
                """,
                (user_id,),
            )
            return await cur.fetchall()


async def get_auth_context(claims: dict = Depends(verify_token)) -> Dict[str, Any]:
    if not getattr(app.state, "db_pool", None):
        raise HTTPException(status_code=500, detail="db_pool_not_initialized")

    custom_claims = claims.get("thryve_claims") or claims.get(CLAIMS_NS) or {}
    if not isinstance(custom_claims, dict):
        custom_claims = {}

    user = await _get_user_by_sub(app.state.db_pool, claims.get("sub"))
    memberships = await _get_memberships_for_user(app.state.db_pool, user["id"])

    site_role = _normalize_site_role(user.get("site_role"))
    member_club_ids = {m["club_id"] for m in memberships}
    manager_club_ids = {
        m["club_id"]
        for m in memberships
        if _normalize_membership_role(m.get("role")) == "manager"
    }
    primary_club_id = next((m["club_id"] for m in memberships if m.get("is_primary")), None)

    return {
        "claims": claims,
        "custom_claims": custom_claims,
        "user": user,
        "memberships": memberships,
        "member_club_ids": member_club_ids,
        "manager_club_ids": manager_club_ids,
        "primary_club_id": primary_club_id,
        "site_role": site_role,
    }


def require_site_roles(*roles: str):
    allowed = {_normalize_site_role(role) for role in roles if role}

    async def dependency(ctx: Dict[str, Any] = Depends(get_auth_context)) -> Dict[str, Any]:
        if allowed and ctx.get("site_role") not in allowed:
            raise HTTPException(status_code=403, detail="insufficient_site_role")
        return ctx

    return dependency


async def require_authenticated(ctx: Dict[str, Any] = Depends(get_auth_context)) -> Dict[str, Any]:
    return ctx


require_super_admin = require_site_roles("super-admin")


def _ensure_member_access(ctx: Dict[str, Any], club_id: int) -> None:
    if ctx.get("site_role") == "super-admin":
        return
    if club_id not in ctx.get("member_club_ids", set()):
        raise HTTPException(status_code=403, detail="club_access_denied")


def _ensure_manager_access(ctx: Dict[str, Any], club_id: int) -> None:
    if ctx.get("site_role") == "super-admin":
        return
    if club_id not in ctx.get("manager_club_ids", set()):
        raise HTTPException(status_code=403, detail="manager_access_required")


async def load_sops_from_db_and_upsert(pool):
    points: List[PointStruct] = []
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT id, club_id, role, text FROM sops")
            rows = await cur.fetchall()
            for row in rows:
                emb = get_embedding(row["text"])
                points.append(
                    PointStruct(
                        id=row["id"],   # ✅ integer ID
                        vector=emb,
                        payload={
                            "sop_id": row["id"],
                            "text": row["text"],
                            "club_id": row["club_id"],
                            "role": row["role"],
                        },
                    )
                )
    if points:
        qdrant_client.upsert(collection_name=COLLECTION_NAME, points=points, wait=True)
        log.info("Qdrant upserted %d SOP vectors.", len(points))
    else:
        log.info("No SOPs found in DB to index.")

# =================================
# Startup / Shutdown
# =================================
@app.on_event("startup")
async def on_startup():
    # MySQL pool (TLS)
    ssl_ctx = ssl.create_default_context()
    if MYSQL_CA and os.path.exists(MYSQL_CA):
        ssl_ctx.load_verify_locations(MYSQL_CA)

    app.state.db_pool = await aiomysql.create_pool(
        host=DB_HOST,
        port=DB_PORT,
        user=DB_USER,
        password=DB_PASS,
        db=DB_NAME,
        autocommit=True,
        charset="utf8mb4",
        ssl=ssl_ctx,
        minsize=1,
        maxsize=5,
    )
    log.info("MySQL pool created.")

    # Qdrant
    ensure_collection()
    log.info("Qdrant collection ensured.")

    # Load from DB -> Qdrant (DB is authoritative)
    await load_sops_from_db_and_upsert(app.state.db_pool)

    # Ensure DB schema for conversations exists
    try:
        async with app.state.db_pool.acquire() as conn:
            async with conn.cursor() as cur:
                # Conversations table (FK to users may already exist; if incompatible it will throw on first deploy).
                await cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS conversations (
                        id BIGINT PRIMARY KEY AUTO_INCREMENT,
                        user_id BIGINT NOT NULL,
                        title VARCHAR(255) NOT NULL,
                        created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
                        updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                    """
                )
                # Soft delete support
                try:
                    await cur.execute("ALTER TABLE conversations ADD COLUMN is_deleted TINYINT NOT NULL DEFAULT 0")
                except Exception:
                    pass
                # Messages table without FK to avoid cross-env type mismatches; keep strong index instead.
                await cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS conversation_messages (
                        id BIGINT PRIMARY KEY AUTO_INCREMENT,
                        conversation_id BIGINT NOT NULL,
                        role VARCHAR(16) NOT NULL,
                        content MEDIUMTEXT NOT NULL,
                        model VARCHAR(128) NULL,
                        tokens_in INT NULL,
                        tokens_out INT NULL,
                        created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
                        INDEX idx_messages_conversation_created (conversation_id, created_at),
                        INDEX idx_messages_conversation (conversation_id)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                    """
                )
                # Attempt to add tokens columns if the table existed without them
                try:
                    await cur.execute("ALTER TABLE conversation_messages ADD COLUMN tokens_in INT NULL")
                except Exception:
                    pass
                try:
                    await cur.execute("ALTER TABLE conversation_messages ADD COLUMN tokens_out INT NULL")
                except Exception:
                    pass
                try:
                    await cur.execute("ALTER TABLE conversation_messages ADD COLUMN model VARCHAR(128) NULL")
                except Exception:
                    pass
        log.info("DB schema ensured: conversations + conversation_messages ready (no FK on messages)")
    except Exception:
        log.exception("Failed ensuring DB schema for conversations")

@app.on_event("shutdown")
async def on_shutdown():
    pool = app.state.db_pool
    if pool:
        pool.close()
        await pool.wait_closed()
        log.info("MySQL pool closed.")

# =================================
# Health
# =================================
@app.get("/health")
async def health():
    return {"ok": True, "time": datetime.utcnow().isoformat() + "Z"}

# =================================
# Auth sync
# =================================
async def upsert_user_from_claims(pool, claims: dict) -> dict:
    sub   = (claims.get("sub") or "").strip()
    email = claims.get(f"{CLAIMS_NS}/email") or claims.get("email") or None
    name  = claims.get(f"{CLAIMS_NS}/name")  or claims.get("name") or claims.get("nickname") or email or None
    if not sub:
        raise ValueError("Missing sub in token")

    custom_claims = claims.get("thryve_claims") or claims.get(CLAIMS_NS) or {}
    if not isinstance(custom_claims, dict):
        custom_claims = {}

    site_role_claim = _normalize_site_role(custom_claims.get("site_role"))
    club_roles_claim = _iter_club_role_entries(custom_claims.get("club_roles"))
    primary_hint_raw = _extract_club_hint(custom_claims.get("primary_club"))

    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            # Where are we writing?
            await cur.execute("SELECT DATABASE() db, @@hostname host, @@port port")
            dbinfo = await cur.fetchone()
            log.info("Auth UPSERT target DB=%s host=%s port=%s sub=%s sub_hex=%s",
                     dbinfo["db"], dbinfo["host"], dbinfo["port"], sub, sub.encode().hex())

            # 1) Try to find existing first (strongly consistent path)
            await cur.execute(
                "SELECT id, auth0_sub, email, name, site_role, created_at, last_login_at "
                "FROM users WHERE auth0_sub=%s LIMIT 1", (sub,)
            )
            user_row = await cur.fetchone()

            if not user_row:
                # 2) Insert new (no deprecated VALUES()) and commit
                await cur.execute(
                    """
                    INSERT INTO users (auth0_sub,email,name,last_login_at,site_role)
                    VALUES (%s,%s,%s,NOW(6),%s) AS new
                    ON DUPLICATE KEY UPDATE
                      email = COALESCE(new.email, users.email),
                      name  = COALESCE(new.name,  users.name),
                      last_login_at = new.last_login_at,
                      site_role = COALESCE(new.site_role, users.site_role)
                    """,
                    (sub, email, name, site_role_claim),
                )
                log.debug("INSERT/UPSERT rowcount=%s", cur.rowcount)
                await conn.commit()

                # 3) Fetch again by exact same sub
                await cur.execute(
                    "SELECT id, auth0_sub, email, name, site_role, created_at, last_login_at "
                    "FROM users WHERE auth0_sub=%s LIMIT 1", (sub,)
                )
                user_row = await cur.fetchone()
            else:
                current_site_role = _normalize_site_role(user_row.get("site_role"))
                if site_role_claim != current_site_role:
                    await cur.execute(
                        "UPDATE users SET site_role=%s WHERE id=%s",
                        (site_role_claim, user_row["id"]),
                    )
                    user_row["site_role"] = site_role_claim

            if not user_row:
                # Deep diagnostics before failing
                await cur.execute("SELECT COUNT(*) n FROM users WHERE auth0_sub LIKE %s", (sub[:20] + "%",))
                like_n = (await cur.fetchone())["n"]
                await cur.execute("SELECT id, auth0_sub FROM users ORDER BY id DESC LIMIT 5")
                tail = await cur.fetchall()
                log.error("Post-UPSERT fetch failed: db=%s host=%s sub=%r len=%d like_n=%s tail=%s",
                          dbinfo["db"], dbinfo["host"], sub, len(sub), like_n, tail)
                raise RuntimeError("User fetch after upsert returned no row")

            default_club_id = await get_or_create_club(conn, DEFAULT_CLUB_SLUG, DEFAULT_CLUB_NAME)

            allowlist_entry = None
            if email:
                await cur.execute(
                    "SELECT id, club_id FROM club_signup_allowlist WHERE email=%s ORDER BY id DESC LIMIT 1",
                    (email,),
                )
                allowlist_entry = await cur.fetchone()

            primary_hint = primary_hint_raw
            if not primary_hint and allowlist_entry and allowlist_entry.get("club_id"):
                primary_hint = {"club_id": allowlist_entry["club_id"]}

            if not primary_hint:
                primary_hint = {"club_id": default_club_id}

            primary_club_id = await _ensure_club_from_hint(conn, primary_hint)
            if not primary_club_id:
                primary_club_id = default_club_id

            await ensure_membership(conn, user_row["id"], primary_club_id, role="member", is_primary=1)

            if primary_club_id != default_club_id:
                await ensure_membership(conn, user_row["id"], default_club_id, role="member", is_primary=0)

            manager_club_ids: Set[int] = set()
            for entry in club_roles_claim:
                role = entry.get("role")
                if role != "manager":
                    continue
                hint = {
                    "club_id": entry.get("club_id"),
                    "club_slug": entry.get("club_slug"),
                    "club_name": entry.get("club_name") or entry.get("name"),
                }
                club_id_for_role = await _ensure_club_from_hint(conn, hint)
                if not club_id_for_role:
                    continue
                manager_club_ids.add(club_id_for_role)
                await ensure_membership(
                    conn,
                    user_row["id"],
                    club_id_for_role,
                    role="manager",
                    is_primary=1 if club_id_for_role == primary_club_id else 0,
                )

            # Ensure a single primary membership flag
            await cur.execute(
                "UPDATE user_memberships SET is_primary = CASE WHEN club_id=%s THEN 1 ELSE 0 END WHERE user_id = %s",
                (primary_club_id, user_row["id"]),
            )

            if allowlist_entry and allowlist_entry.get("id"):
                await cur.execute(
                    "DELETE FROM club_signup_allowlist WHERE id=%s",
                    (allowlist_entry["id"],),
                )

            await conn.commit()

            # Load memberships
            await cur.execute(
                """
                SELECT
                    um.club_id,
                    um.role,
                    um.is_primary,
                    c.slug AS club_slug,
                    c.name AS club_name
                FROM user_memberships um
                JOIN clubs c ON c.id = um.club_id
                WHERE um.user_id = %s
                ORDER BY um.is_primary DESC, um.club_id
                """,
                (user_row["id"],),
            )
            memberships = await cur.fetchall()
            await conn.commit()

    log.info(
        "UPSERT ok: user_id=%s site_role=%s memberships=%d",
        user_row["id"],
        _normalize_site_role(user_row.get("site_role")),
        len(memberships),
    )

    # Fire-and-forget post-login tasks
    try:
        unique_clubs = {m["club_id"] for m in memberships if m.get("club_id")}
        for cid in unique_clubs:
            asyncio.create_task(upsert_sops_for_club(pool, cid))
    except Exception:
        log.exception("Login SOP reindex failed; continuing")

    return {
        "user": user_row,
        "memberships": memberships,
        "site_role": _normalize_site_role(user_row.get("site_role")),
    }

@app.post("/auth/sync")
async def auth_sync(claims: dict = Depends(verify_token)):
    log.info(
        "auth_sync: sub=%s email=%s aud=%s iss=%s",
        claims.get("sub"), claims.get("email"), claims.get("aud"), claims.get("iss")
    )

    if not getattr(app.state, "db_pool", None):
        log.error("auth_sync error: DB pool not initialized")
        return JSONResponse(status_code=500, content={"error": "db_pool_not_initialized"})

    try:
        data = await upsert_user_from_claims(app.state.db_pool, claims)
        return data
    except Exception as e:
        return JSONResponse(status_code=500, content={"error": str(e)})

# =================================
# Search
# =================================
class SearchRequest(BaseModel):
    query: str


@app.post("/search")
async def search(
    request: SearchRequest,
    club_id: Optional[int] = Query(None),
    ctx: Dict[str, Any] = Depends(require_authenticated),
):
    target_club_id = club_id or ctx.get("primary_club_id")
    if not target_club_id:
        # fall back to any club the user belongs to
        memberships = ctx.get("memberships", [])
        target_club_id = memberships[0]["club_id"] if memberships else None

    if not target_club_id:
        raise HTTPException(status_code=400, detail="club_id_required")

    _ensure_member_access(ctx, int(target_club_id))

    emb = get_embedding(request.query)
    results = qdrant_client.search(
        collection_name=COLLECTION_NAME,
        query_vector=emb,
        limit=5,
        with_payload=True,
        query_filter=Filter(must=[FieldCondition(key="club_id", match=MatchValue(value=int(target_club_id)))]),
    )
    return [{"text": r.payload["text"], "score": float(r.score)} for r in results]

# =================================
# SOPs listing + creation
# =================================
@app.get("/sops")
async def get_sops(
    club_id: int = Query(...),                # require club_id
    query: Optional[str] = Query(None),
    role: Optional[str] = Query(None),
    ctx: Dict[str, Any] = Depends(require_authenticated),
):
    _ensure_member_access(ctx, club_id)

    if query:
        # semantic search (Qdrant) only when querying
        must = [FieldCondition(key="club_id", match=MatchValue(value=club_id))]
        if role: must.append(FieldCondition(key="role", match=MatchValue(value=role)))
        emb = get_embedding(query)
        hits = qdrant_client.search(
            collection_name=COLLECTION_NAME,
            query_vector=emb, limit=100, with_payload=True,
            query_filter=Filter(must=must),
        )
        return [
            {
                "id": int(h.payload["sop_id"]),
                "role": h.payload.get("role"),
                "text": h.payload["text"],
                "score": float(h.score),
            }
            for h in hits
        ]

    # No query => return canonical rows from MySQL
    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            sql = "SELECT id, role, text, updated_at FROM sops WHERE club_id=%s"
            params = [club_id]
            if role and role != "All Roles":
                sql += " AND role=%s"
                params.append(role)
            await cur.execute(sql, params)
            rows = await cur.fetchall()
    return rows

@app.get("/roles")
async def get_roles(club_id: int = Query(...)):
    # roles are derived from DB (not Qdrant)
    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                "SELECT DISTINCT role FROM sops WHERE club_id=%s AND role IS NOT NULL",
                (club_id,)
            )
            roles = sorted([r["role"] for r in await cur.fetchall()])
    return ["All Roles"] + roles


class CreateSop(BaseModel):
    club_id: int
    role: Optional[str] = None
    text: str

@app.post("/sops")
async def create_sop(s: CreateSop, ctx: Dict[str, Any] = Depends(require_authenticated)):
    _ensure_manager_access(ctx, s.club_id)

    # write to DB
    sha = md5(s.text)
    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "INSERT INTO sops (club_id, role, text, content_sha) VALUES (%s,%s,%s,%s)",
                (s.club_id, s.role, s.text, sha),
            )
            sop_id = cur.lastrowid

    # index in Qdrant
    emb = get_embedding(s.text)
    qdrant_client.upsert(
        collection_name=COLLECTION_NAME,
        points=[
            PointStruct(
                id=sop_id,
                vector=emb,
                payload={"sop_id": sop_id, "text": s.text, "club_id": s.club_id, "role": s.role},
            )
        ],
        wait=True,
    )
    return {"id": sop_id, "ok": True}

def md5(s: str) -> str: return hashlib.md5(s.encode("utf-8")).hexdigest()

class UpsertSop(BaseModel):
    club_slug: Optional[str] = None   # or pass club_id directly
    club_id: Optional[int] = None
    role: Optional[str] = None
    text: str

@app.post("/sops/upsert")
async def upsert_sop(s: UpsertSop, ctx: Dict[str, Any] = Depends(require_authenticated)):
    # resolve club_id
    club_id = s.club_id
    if not club_id and s.club_slug:
        async with app.state.db_pool.acquire() as conn:
            async with conn.cursor(aiomysql.DictCursor) as cur:
                await cur.execute("SELECT id FROM clubs WHERE slug=%s", (s.club_slug,))
                row = await cur.fetchone()
                if not row: raise HTTPException(400, "club not found")
                club_id = row["id"]
    if not club_id:
        raise HTTPException(400, "club_id or club_slug required")

    _ensure_manager_access(ctx, club_id)

    sha = md5(s.text)

    # upsert into DB only if changed
    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            # try find existing same (club_id, role, sha)
            await cur.execute(
                "SELECT id, content_sha FROM sops WHERE club_id=%s AND role <=> %s ORDER BY id LIMIT 1",
                (club_id, s.role),
            )
            row = await cur.fetchone()
            if row:
                if row["content_sha"] == sha:
                    sop_id = row["id"]  # no change, skip reindex
                    changed = False
                else:
                    await cur.execute(
                        "UPDATE sops SET text=%s, content_sha=%s WHERE id=%s",
                        (s.text, sha, row["id"]),
                    )
                    sop_id, changed = row["id"], True
            else:
                await cur.execute(
                    "INSERT INTO sops (club_id, role, text, content_sha) VALUES (%s,%s,%s,%s)",
                    (club_id, s.role, s.text, sha),
                )
                sop_id, changed = cur.lastrowid, True

    # index in Qdrant if changed
    if changed:
        emb = get_embedding(s.text)
        qdrant_client.upsert(
            collection_name=COLLECTION_NAME,
            points=[PointStruct(
                id=sop_id,   # ✅ integer ID
                vector=emb,
                payload={"sop_id": sop_id, "text": s.text, "club_id": club_id, "role": s.role},
            )],
            wait=True,
        )
    return {"id": sop_id, "changed": changed}

class UpdateSop(BaseModel):
    text: str

@app.put("/sops/{sop_id}")
async def update_sop(sop_id: int, body: UpdateSop, ctx: Dict[str, Any] = Depends(require_authenticated)):
    new_text = (body.text or "").strip()
    if not new_text:
        raise HTTPException(400, "text is required")

    # Fetch current row to know club_id and role for payload, and check existence.
    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT id, club_id, role, text FROM sops WHERE id=%s LIMIT 1", (sop_id,))
            row = await cur.fetchone()
            if not row:
                raise HTTPException(404, "sop not found")

            _ensure_manager_access(ctx, row["club_id"])

            # If unchanged, short-circuit.
            if (row.get("text") or "") == new_text:
                return {"id": sop_id, "changed": False}

            # Update DB with new text + content sha
            sha = md5(new_text)
            await cur.execute(
                "UPDATE sops SET text=%s, content_sha=%s WHERE id=%s",
                (new_text, sha, sop_id),
            )

    # Reindex in Qdrant
    emb = get_embedding(new_text)
    qdrant_client.upsert(
        collection_name=COLLECTION_NAME,
        points=[
            PointStruct(
                id=sop_id,   # ✅ integer ID
                vector=emb,
                payload={"sop_id": sop_id, "text": new_text, "club_id": row["club_id"], "role": row["role"]},
            )
        ],
        wait=True,
    )
    return {"id": sop_id, "changed": True}


@app.delete("/sops/{sop_id}")
async def delete_sop(sop_id: int, _: dict = Depends(verify_token)):
    # remove from DB first and surface 404 if row missing
    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("DELETE FROM sops WHERE id=%s", (sop_id,))
            if cur.rowcount == 0:
                raise HTTPException(404, "sop not found")

    # clean up related Qdrant vectors using payload filter (covers legacy string IDs too)
    try:
        qdrant_client.delete(
            collection_name=COLLECTION_NAME,
            points_selector=FilterSelector(
                filter=Filter(
                    must=[FieldCondition(key="sop_id", match=MatchValue(value=sop_id))]
                )
            ),
            wait=True,
        )
    except Exception:
        pass

    return {"id": sop_id, "deleted": True}

@app.post("/admin/reindex")
async def reindex_all(_: Dict[str, Any] = Depends(require_super_admin)):
    await load_sops_from_db_and_upsert(app.state.db_pool)
    return {"ok": True}

class BulkUpsert(BaseModel):
    items: List[UpsertSop]


class MembershipRoleUpdate(BaseModel):
    club_id: int
    role: Literal["member", "manager"]
    make_primary: bool = False


class CreateClubPayload(BaseModel):
    name: str = Field(..., min_length=1)
    slug: Optional[str] = None


class SignupAllowlistPayload(BaseModel):
    email: EmailStr = Field(..., max_length=255)

@app.post("/sops/bulk-upsert")
async def bulk_upsert(payload: BulkUpsert, _: Dict[str, Any] = Depends(require_super_admin)):
    changed_points = []
    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            # cache slug→id lookups
            slug_cache = {}
            for s in payload.items:
                club_id = s.club_id
                if not club_id and s.club_slug:
                    if s.club_slug not in slug_cache:
                        await cur.execute("SELECT id FROM clubs WHERE slug=%s", (s.club_slug,))
                        row = await cur.fetchone()
                        if not row: raise HTTPException(400, f"club not found: {s.club_slug}")
                        slug_cache[s.club_slug] = row["id"]
                    club_id = slug_cache[s.club_slug]
                if not club_id:
                    raise HTTPException(400, "club_id or club_slug required")

                sha = md5(s.text)
                await cur.execute(
                    "SELECT id, content_sha FROM sops WHERE club_id=%s AND role <=> %s ORDER BY id LIMIT 1",
                    (club_id, s.role),
                )
                row = await cur.fetchone()
                if row:
                    if row["content_sha"] != sha:
                        await cur.execute(
                            "UPDATE sops SET text=%s, content_sha=%s WHERE id=%s",
                            (s.text, sha, row["id"]),
                        )
                        sid = row["id"]
                        emb = get_embedding(s.text)
                        changed_points.append(PointStruct(
                            id=sid,   # ✅ integer ID
                            vector=emb,
                            payload={"sop_id": sid, "text": s.text, "club_id": club_id, "role": s.role},
                        ))
                else:
                    await cur.execute(
                        "INSERT INTO sops (club_id, role, text, content_sha) VALUES (%s,%s,%s,%s)",
                        (club_id, s.role, s.text, sha),
                    )
                    sid = cur.lastrowid
                    emb = get_embedding(s.text)
                    changed_points.append(PointStruct(
                        id=f"sop:{sid}",
                        vector=emb,
                        payload={"sop_id": sid, "text": s.text, "club_id": club_id, "role": s.role},
                    ))
    if changed_points:
        qdrant_client.upsert(collection_name=COLLECTION_NAME, points=changed_points, wait=True)
    return {"upserted_or_updated": len(changed_points)}

# ADD: club-scoped reindex
async def upsert_sops_for_club(pool, club_id: int):
    points = []
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT id, role, text FROM sops WHERE club_id=%s", (club_id,))
            for row in await cur.fetchall():
                emb = get_embedding(row["text"])
                points.append(PointStruct(
                    id=row["id"],   # ✅ integer ID
                    vector=emb,
                    payload={"sop_id": row["id"], "text": row["text"], "club_id": club_id, "role": row["role"]},
                ))
    if points:
        qdrant_client.upsert(collection_name=COLLECTION_NAME, points=points, wait=True)

async def get_club_id_by_slug(pool, slug: str) -> int:
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT id FROM clubs WHERE slug=%s LIMIT 1", (slug,))
            row = await cur.fetchone()
            if not row:
                raise HTTPException(400, f"club not found: {slug}")
            return row["id"]

async def import_local_sops_to_mysql_and_qdrant(pool) -> dict:
    """
    Upsert all SOPs from SAMPLE_SOPS into MySQL.
    - If a row with the SAME (club_id, role, content_sha) exists -> skip
    - Otherwise INSERT a new row (we keep multiple SOP paragraphs per role)
    Then batch-upsert new items to Qdrant.
    """
    inserted = 0
    skipped = 0
    changed_points = []

    # Resolve default club id once
    default_club_id = None
    try:
        default_club_id = await get_club_id_by_slug(pool, DEFAULT_CLUB_SLUG)
    except HTTPException:
        # Ensure the club exists if it's missing
        async with pool.acquire() as conn:
            club_id = await get_or_create_club(conn, DEFAULT_CLUB_SLUG, DEFAULT_CLUB_NAME)
            default_club_id = club_id

    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            for sop in SAMPLE_SOPS:
                text = (sop.get("text") or "").strip()
                if not text:
                    continue
                role = sop.get("role")
                club_id = sop.get("club_id") or default_club_id
                sha = md5(text)

                # Idempotency: if identical text already present for same club+role, skip
                await cur.execute(
                    """
                    SELECT id FROM sops
                    WHERE club_id=%s AND role <=> %s AND content_sha=%s
                    LIMIT 1
                    """,
                    (club_id, role, sha),
                )
                existing = await cur.fetchone()
                if existing:
                    skipped += 1
                    continue

                # Insert new SOP row
                await cur.execute(
                    "INSERT INTO sops (club_id, role, text, content_sha) VALUES (%s,%s,%s,%s)",
                    (club_id, role, text, sha),
                )
                sop_id = cur.lastrowid
                inserted += 1

                # Prepare Qdrant vector
                emb = get_embedding(text)
                changed_points.append(
                    PointStruct(
                        id=sop_id,   # ✅ integer ID
                        vector=emb,
                        payload={"sop_id": sop_id, "text": text, "club_id": club_id, "role": role},
                    )
                )

    if changed_points:
        qdrant_client.upsert(collection_name=COLLECTION_NAME, points=changed_points, wait=True)
        log.info("Imported %d new SOPs; upserted %d vectors.", inserted, len(changed_points))
    else:
        log.info("No new SOPs to import (all skipped).")

    return {"inserted": inserted, "skipped": skipped, "indexed": len(changed_points)}

# Secure admin endpoint to trigger the import
@app.post("/admin/import-local-sops")
async def admin_import_local_sops(_: Dict[str, Any] = Depends(require_super_admin)):
    if not getattr(app.state, "db_pool", None):
        raise HTTPException(500, "db_pool_not_initialized")
    stats = await import_local_sops_to_mysql_and_qdrant(app.state.db_pool)
    return {"ok": True, **stats}

# Secure admin endpoint to RESET SOPs from local files
@app.post("/admin/reset-sops-from-local")
async def admin_reset_sops_from_local(_: Dict[str, Any] = Depends(require_super_admin)):
    if not getattr(app.state, "db_pool", None):
        raise HTTPException(500, "db_pool_not_initialized")

    deleted_rows = 0
    # 1) Blow out DB SOPs
    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT COUNT(*) n FROM sops")
            row = await cur.fetchone()
            deleted_rows = int(row.get("n", 0)) if row else 0
            await cur.execute("DELETE FROM sops")

    # 2) Drop and recreate Qdrant collection
    qdrant_recreated = False
    try:
        qdrant_client.delete_collection(COLLECTION_NAME)
    except Exception:
        # collection may not exist; ignore
        pass
    try:
        ensure_collection()
        qdrant_recreated = True
    except Exception:
        log.exception("Failed to recreate Qdrant collection")

    # 3) Reimport local SOPs into DB and Qdrant
    stats = await import_local_sops_to_mysql_and_qdrant(app.state.db_pool)

    return {
        "ok": True,
        "deleted_db_rows": deleted_rows,
        "qdrant_recreated": qdrant_recreated,
        **stats,
    }

# =================================
# Chat
# =================================
class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class ChatModelOption(BaseModel):
    id: str
    label: str


class ChatRequest(BaseModel):
    message: str
    sops: List[str]
    history: List[ChatMessage] = Field(default_factory=list)
    conversation_id: Optional[int] = None
    model: Optional[str] = None
    prompt_override: Optional[str] = None

async def _collect_users_with_memberships(pool, user_ids: Optional[Set[int]] = None) -> List[Dict[str, Any]]:
    if not pool:
        raise HTTPException(status_code=500, detail="db_pool_not_initialized")

    where_clause = ""
    params: List[Any] = []
    if user_ids:
        placeholders = ",".join(["%s"] * len(user_ids))
        where_clause = f" WHERE u.id IN ({placeholders})"
        params.extend(list(user_ids))

    sql = (
        """
        SELECT
            u.id AS user_id,
            u.email,
            u.name,
            u.site_role,
            um.club_id,
            um.role,
            um.is_primary,
            c.name AS club_name,
            c.slug AS club_slug
        FROM users u
        LEFT JOIN user_memberships um ON um.user_id = u.id
        LEFT JOIN clubs c ON c.id = um.club_id
        %s
        ORDER BY u.id ASC, um.is_primary DESC, c.name ASC
        """
        % where_clause
    )

    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(sql, params)
            rows = await cur.fetchall()

    aggregated: Dict[int, Dict[str, Any]] = {}
    for row in rows:
        user_id = row["user_id"]
        user_entry = aggregated.setdefault(
            user_id,
            {
                "id": user_id,
                "email": row.get("email"),
                "name": row.get("name"),
                "site_role": _normalize_site_role(row.get("site_role")),
                "memberships": [],
            },
        )

        club_id = row.get("club_id")
        if club_id is not None:
            user_entry["memberships"].append(
                {
                    "club_id": club_id,
                    "club_name": row.get("club_name"),
                    "club_slug": row.get("club_slug"),
                    "role": _normalize_membership_role(row.get("role")),
                    "is_primary": bool(row.get("is_primary")),
                }
            )

    if user_ids and not aggregated:
        async with pool.acquire() as conn:
            async with conn.cursor(aiomysql.DictCursor) as cur:
                await cur.execute(
                    "SELECT id, email, name, site_role FROM users WHERE id IN (%s)" % ",".join(["%s"] * len(user_ids)),
                    list(user_ids),
                )
                bare_rows = await cur.fetchall()
        for row in bare_rows:
            aggregated[row["id"]] = {
                "id": row["id"],
                "email": row.get("email"),
                "name": row.get("name"),
                "site_role": _normalize_site_role(row.get("site_role")),
                "memberships": [],
            }

    return list(aggregated.values())


async def _set_membership_role(
    pool,
    user_id: int,
    club_id: int,
    role: str,
    make_primary: bool = False,
) -> None:
    if role not in MEMBERSHIP_ROLE_PRIORITY:
        raise HTTPException(status_code=400, detail="invalid_role")

    if not pool:
        raise HTTPException(status_code=500, detail="db_pool_not_initialized")

    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT id FROM users WHERE id=%s LIMIT 1", (user_id,))
            if not await cur.fetchone():
                raise HTTPException(status_code=404, detail="user_not_found")

            await cur.execute("SELECT id FROM clubs WHERE id=%s LIMIT 1", (club_id,))
            if not await cur.fetchone():
                raise HTTPException(status_code=404, detail="club_not_found")

            await cur.execute(
                "SELECT id, is_primary FROM user_memberships WHERE user_id=%s AND club_id=%s LIMIT 1",
                (user_id, club_id),
            )
            membership = await cur.fetchone()

            is_primary_flag = 1 if make_primary else (membership.get("is_primary") if membership else 0)

            if membership:
                await cur.execute(
                    "UPDATE user_memberships SET role=%s, is_primary=%s WHERE id=%s",
                    (role, is_primary_flag, membership["id"]),
                )
                membership_id = membership["id"]
            else:
                await cur.execute(
                    """
                    INSERT INTO user_memberships (user_id, club_id, role, is_primary)
                    VALUES (%s,%s,%s,%s)
                    """,
                    (user_id, club_id, role, is_primary_flag),
                )
                membership_id = cur.lastrowid

            if make_primary:
                await cur.execute(
                    "UPDATE user_memberships SET is_primary=0 WHERE user_id=%s AND id<>%s",
                    (user_id, membership_id),
                )

            await conn.commit()


async def _delete_user(pool, user_id: int) -> bool:
    if not pool:
        raise HTTPException(status_code=500, detail="db_pool_not_initialized")

    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("DELETE FROM users WHERE id=%s", (user_id,))
            affected = cur.rowcount or 0
        if affected:
            await conn.commit()
        return bool(affected)


# =================================
# Conversation title helpers
# =================================
TITLE_TIME_FMT = "%b %d, %Y %I:%M %p"

_TIMESTAMP_TITLE_RE = re.compile(r"^[A-Z][a-z]{2} \d{2}, \d{4} \d{2}:\d{2} [AP]M$")

def _is_timestamp_only_title(title: str) -> bool:
    try:
        t = (title or "").strip()
        if _TIMESTAMP_TITLE_RE.fullmatch(t):
            return True
        # Exact parse check; will fail if any extra text exists
        from datetime import datetime as _dt
        _dt.strptime(t, TITLE_TIME_FMT)
        return True
    except Exception:
        return False

def _clean_summary_text(text: str) -> str:
    if not text:
        return ""
    t = (text or "").strip().strip('\"\'\n .')
    t = re.sub(r"\s+", " ", t)
    if len(t) > 80:
        t = t[:80].rstrip()
    return t

def _make_title_with_summary(prefix_timestamp: str, summary: str) -> str:
    # Deprecated for UI — kept for compatibility. Prefer summary-only titles.
    summary = _clean_summary_text(summary)
    if not summary:
        return prefix_timestamp
    return f"{prefix_timestamp} — {summary}"

_GENERIC_PREFIX_RE = re.compile(
    r"^((what|who|when|where|why|how)\b(?:'s| is| are| do| does| did| to)?|"
    r"can\b(?: i| we)?|could\b(?: i| we)?|should\b(?: i| we)?|would\b(?: i| we)?|"
    r"is\b(?: there| the)?|are\b(?: there| the)?|please)\b\s+",
    re.IGNORECASE,
)

def _strip_generic_prefixes(text: str) -> str:
    t = (text or "").strip()
    # Remove up to two leading generic prefixes
    for _ in range(2):
        t2 = _GENERIC_PREFIX_RE.sub("", t).lstrip(" ,.-:;")
        if t2 == t:
            break
        t = t2
    return t or (text or "").strip()

_CONTEXT_SUFFIX_RE = re.compile(
    r"\s*(?:on|at|in)\s+(?:the\s+)?(?:golf\s+course|course|club|clubhouse)\b.*$",
    re.IGNORECASE,
)

def _strip_context_suffixes(text: str) -> str:
    return _CONTEXT_SUFFIX_RE.sub("", text or "").strip()

_QUANTITY_HINT_RE = re.compile(r"\b(how many|how often|maximum|max|limit|quota|times?)\b", re.IGNORECASE)
_PERIOD_MATCH_RE = re.compile(r"\bper\s+(year|month|week|day)\b", re.IGNORECASE)
_PERIOD_TITLE = {"year": "Annual", "month": "Monthly", "week": "Weekly", "day": "Daily"}

_STOPWORDS = set(
    map(
        str.lower,
        [
            "a",
            "an",
            "the",
            "and",
            "or",
            "to",
            "of",
            "for",
            "in",
            "on",
            "at",
            "by",
            "with",
            "how",
            "many",
            "times",
            "can",
            "could",
            "should",
            "would",
            "is",
            "are",
            "was",
            "were",
            "do",
            "does",
            "did",
            "please",
            "same",
            "there",
            "be",
            "per",
            "year",
            "month",
            "week",
            "day",
            "this",
            "that",
            "these",
            "those",
            "my",
            "our",
            "your",
        ],
    )
)

def _refine_minimalist_title(summary: str, question: Optional[str] = None) -> str:
    s = _strip_context_suffixes(summary or "")
    q = (question or "").strip()
    lower_s, lower_q = s.lower(), q.lower()

    # If it's a quantity-type question, prefer a concise "X Y Limit (Period)" form
    if _QUANTITY_HINT_RE.search(lower_q) or _QUANTITY_HINT_RE.search(lower_s):
        m = _PERIOD_MATCH_RE.search(lower_q) or _PERIOD_MATCH_RE.search(lower_s)
        period = m.group(1).lower() if m else None
        period_suffix = f" ({_PERIOD_TITLE[period]})" if period in _PERIOD_TITLE else ""

        # Extract candidate keywords from question first, then summary
        base = lower_q if lower_q else lower_s
        words = re.findall(r"[A-Za-z][A-Za-z'-]*", base)
        kws: list[str] = []
        seen = set()
        for w in words:
            wl = w.lower()
            if wl in _STOPWORDS or wl in seen:
                continue
            seen.add(wl)
            kws.append(wl)

        parts: list[str] = []
        if "guest" in kws:
            parts.append("Guest")
        # Choose an activity noun
        if any(x in kws for x in ("round", "rounds")):
            parts.append("Rounds")
        elif any(x in kws for x in ("play", "playing", "golf")):
            parts.append("Play")
        elif any(x in kws for x in ("visit", "visits")):
            parts.append("Visits")

        # If we still don't have a base, use the first two informative keywords
        if not parts:
            for wl in kws:
                if wl not in ("golf", "club", "course"):
                    parts.append(wl.title())
                if len(parts) >= 2:
                    break

        title = " ".join(parts).strip() or s.title()
        # Ensure noun-phrase ends with Limit
        if not title.lower().endswith("limit"):
            title = f"{title} Limit".strip()
        if period_suffix:
            title = f"{title}{period_suffix}"
        return title

    # Non-quantity: just strip context suffixes and return a tight Title Case
    return _strip_context_suffixes(s).title()

def _postprocess_title(text: str, fallback: Optional[str] = None, max_chars: int = 80) -> str:
    """Clean and compress title without cutting words mid-way.
    - Strips generic prefixes and leading stopwords.
    - Keeps a natural phrase; applies Title Case.
    - If too long, trims by whole words to <= max_chars.
    """
    t = _strip_context_suffixes(_strip_generic_prefixes(_clean_summary_text(text)))
    if not t and fallback:
        t = _strip_generic_prefixes(_clean_summary_text(fallback))

    toks = [re.sub(r"^[^\w]+|[^\w]+$", "", w) for w in t.split() if w.strip()]
    # Remove leading light stopwords
    LEAD = {"the", "a", "an", "my", "our", "your"}
    while toks and toks[0].lower() in LEAD:
        toks.pop(0)
    title = " ".join(toks).strip()
    if not title:
        title = _clean_summary_text(text or fallback or "Conversation")
    # Refine to minimalist domain phrasing using fallback as question context
    title = _refine_minimalist_title(title, fallback)
    # Title Case
    title = title.title()
    # Trim by words if exceeds char limit (no mid-word cuts)
    if len(title) > max_chars:
        words = title.split()
        acc = []
        total = 0
        for w in words:
            if total + (1 if acc else 0) + len(w) > max_chars:
                break
            acc.append(w)
            total += (1 if acc[:-1] else 0) + len(w)
        if acc:
            title = " ".join(acc)
    return title or "Conversation"

async def _generate_title_from_first_message(first_message: str) -> str:
    text = (first_message or "").strip()
    if not text:
        return ""
    prompt = (
        "Write a concise, minimalist title that summarizes this question. "
        "Prefer key nouns and concepts. Title Case. No quotes. "
        "Avoid starting with filler like 'What Is', 'How To', 'Does', 'Can'. "
        "Use 3-8 words if needed; keep it natural and readable. "
        "Do not include dates or times.\n\nQuestion:\n" + text[:500]
    )
    try:
        resp = openai_client.chat.completions.create(
            model=OPENAI_MODEL,
            messages=[
                {"role": "system", "content": "You generate short, descriptive conversation titles."},
                {"role": "user", "content": prompt},
            ],
            temperature=0.2,
        )
        raw = _clean_summary_text(resp.choices[0].message.content)
        raw = _strip_generic_prefixes(raw)
        return _postprocess_title(raw, first_message)
    except Exception:
        # Heuristic fallback without hard word cut
        return _postprocess_title(text, text)


class ConversationCreateRequest(BaseModel):
    title: Optional[str] = None


class ConversationResponse(BaseModel):
    id: int
    title: str
    created_at: str
    updated_at: str


@app.get("/conversations")
async def list_conversations(claims: dict = Depends(verify_token)):
    try:
        user = await _get_user_by_sub(app.state.db_pool, claims.get("sub"))
        async with app.state.db_pool.acquire() as conn:
            async with conn.cursor(aiomysql.DictCursor) as cur:
                await cur.execute(
                    """
                    SELECT id, title, created_at, updated_at
                    FROM conversations
                    WHERE user_id = %s AND (is_deleted = 0 OR is_deleted IS NULL)
                    ORDER BY updated_at DESC
                    """,
                    (user["id"],)
                )
                rows = await cur.fetchall()
                items = []
                for r in rows:
                    title = (r["title"] or "").strip()
                    # If stored title includes a leading timestamp with an em dash, strip it to show summary only
                    if "—" in title:
                        title = title.split("—", 1)[1].strip() or title
                    elif _is_timestamp_only_title(title):
                        # Opportunistically derive a summary (4–5 words) from the first user message for display
                        try:
                            await cur.execute(
                                """
                                SELECT content FROM conversation_messages
                                WHERE conversation_id = %s AND role = 'user'
                                ORDER BY created_at ASC, id ASC
                                LIMIT 1
                                """,
                                (r["id"],)
                            )
                            first_row = await cur.fetchone()
                            first_msg = (
                                first_row["content"] if isinstance(first_row, dict)
                                else (first_row[0] if first_row else None)
                            ) or ""
                            if first_msg:
                                title = _postprocess_title(first_msg, first_msg)
                        except Exception:
                            pass
                    items.append({
                        "id": r["id"],
                        "title": title or "Conversation",
                        "created_at": (r["created_at"].isoformat() + "Z") if r["created_at"] else None,
                        "updated_at": r["updated_at"].isoformat() if r["updated_at"] else None,
                    })
                return items
    except Exception as e:
        log.exception("list_conversations failed")
        return JSONResponse(status_code=500, content={"error": str(e)})


@app.post("/conversations")
async def create_conversation(body: ConversationCreateRequest, claims: dict = Depends(verify_token)):
    try:
        user = await _get_user_by_sub(app.state.db_pool, claims.get("sub"))
        title = body.title or datetime.now().strftime(TITLE_TIME_FMT)
        async with app.state.db_pool.acquire() as conn:
            async with conn.cursor(aiomysql.DictCursor) as cur:
                await cur.execute(
                    "INSERT INTO conversations (user_id, title) VALUES (%s, %s)",
                    (user["id"], title)
                )
                conv_id = cur.lastrowid
                await cur.execute(
                    "SELECT id, title, created_at, updated_at FROM conversations WHERE id = %s",
                    (conv_id,)
                )
                r = await cur.fetchone()
                return {
                    "id": r["id"],
                    "title": r["title"],
                    "created_at": r["created_at"].isoformat() if r["created_at"] else None,
                    "updated_at": r["updated_at"].isoformat() if r["updated_at"] else None,
                }
    except Exception as e:
        log.exception("create_conversation failed")
        return JSONResponse(status_code=500, content={"error": str(e)})


@app.get("/conversations/{conversation_id}/messages")
async def get_conversation_messages(conversation_id: int, claims: dict = Depends(verify_token)):
    try:
        user = await _get_user_by_sub(app.state.db_pool, claims.get("sub"))
        # Verify ownership
        async with app.state.db_pool.acquire() as conn:
            async with conn.cursor(aiomysql.DictCursor) as cur:
                await cur.execute(
                    "SELECT user_id, COALESCE(is_deleted,0) AS is_deleted FROM conversations WHERE id = %s",
                    (conversation_id,)
                )
                conv = await cur.fetchone()
                if not conv or conv.get("user_id") != user["id"] or conv.get("is_deleted"):
                    return JSONResponse(status_code=404, content={"error": "Conversation not found"})

                await cur.execute(
                    """
                    SELECT role, content, model, tokens_in, tokens_out, created_at
                    FROM conversation_messages
                    WHERE conversation_id = %s
                    ORDER BY created_at ASC, id ASC
                    """,
                    (conversation_id,)
                )
                rows = await cur.fetchall()

                # Ensure every message surfaces a model identifier. We backfill missing values
                # with the most recent non-null model in the conversation (or the first one we find).
                def _extract_model(row: Dict[str, Any]) -> Optional[str]:
                    if isinstance(row, dict):
                        return row.get("model")
                    # Fallback for tuples when DictCursor is not in use
                    return row[2] if len(row) > 2 else None

                first_model = next((
                    _extract_model(r)
                    for r in rows
                    if _extract_model(r)
                ), None)

                hydrated: List[Dict[str, Any]] = []
                active_model = first_model
                for r in rows:
                    model_value = _extract_model(r)
                    if model_value:
                        active_model = model_value
                    elif active_model:
                        model_value = active_model

                    created_at = r["created_at"] if isinstance(r, dict) else (r[5] if len(r) > 5 else None)

                    hydrated.append({
                        "role": r["role"] if isinstance(r, dict) else r[0],
                        "content": r["content"] if isinstance(r, dict) else (r[1] if len(r) > 1 else ""),
                        "model": model_value,
                        "tokens_in": (r.get("tokens_in") if isinstance(r, dict) else (r[3] if len(r) > 3 else None)),
                        "tokens_out": (r.get("tokens_out") if isinstance(r, dict) else (r[4] if len(r) > 4 else None)),
                        "created_at": (created_at.isoformat() + "Z") if created_at else None,
                    })

                return hydrated
    except Exception as e:
        log.exception("get_conversation_messages failed")
        return JSONResponse(status_code=500, content={"error": str(e)})


@app.delete("/conversations/{conversation_id}")
async def delete_conversation(conversation_id: int, claims: dict = Depends(verify_token)):
    try:
        user = await _get_user_by_sub(app.state.db_pool, claims.get("sub"))
        async with app.state.db_pool.acquire() as conn:
            async with conn.cursor() as cur:
                # ensure ownership
                await cur.execute("SELECT user_id FROM conversations WHERE id = %s", (conversation_id,))
                row = await cur.fetchone()
                if not row or row[0] != user["id"]:
                    return JSONResponse(status_code=404, content={"error": "Conversation not found"})
                # soft delete: keep messages for stats
                await cur.execute("UPDATE conversations SET is_deleted = 1, updated_at = NOW(6) WHERE id = %s", (conversation_id,))
        return {"ok": True}
    except Exception as e:
        log.exception("delete_conversation failed")
        return JSONResponse(status_code=500, content={"error": str(e)})


@app.get("/chat/models")
async def list_chat_models(refresh: bool = Query(False), _: dict = Depends(verify_token)) -> List[ChatModelOption]:
    models = await get_chat_model_options(force_refresh=refresh)
    return [ChatModelOption(**opt) for opt in models]


@app.post("/chat")
async def chat_with_gpt(request: ChatRequest, claims: dict = Depends(verify_token)):
    try:
        applied_system_prompt = request.prompt_override.strip() if request.prompt_override else None
        base_prompt = applied_system_prompt or _get_system_prompt_for_request(request.message, request.history)
        messages = [{"role": "system", "content": base_prompt}]
        for msg in request.history or []:
            messages.append({"role": msg.role, "content": msg.content})
        sop_text = "\n\n".join(request.sops)
        messages.append({"role": "user", "content": f'The user asked: "{request.message}"\n\nHere are the top relevant documents:\n{sop_text}\n\nBased on these, provide a helpful and accurate response to the user\'s query.'})
        chat_models = await get_chat_model_options()
        if not chat_models:
            chat_models = [{"id": DEFAULT_CHAT_MODEL, "label": DEFAULT_CHAT_MODEL}]
        allowed_ids = {opt["id"] for opt in chat_models}
        default_model = next((opt["id"] for opt in chat_models if opt["id"] == DEFAULT_CHAT_MODEL), chat_models[0]["id"])
        requested_model = request.model or default_model
        model_name = requested_model if requested_model in allowed_ids else default_model
        resp = openai_client.chat.completions.create(model=model_name, messages=messages)
        answer = resp.choices[0].message.content
        usage = getattr(resp, "usage", None)
        prompt_toks = getattr(usage, "prompt_tokens", None) if usage else None
        completion_toks = getattr(usage, "completion_tokens", None) if usage else None

        # Persist conversation/messages if conversation_id provided or create one
        user = await _get_user_by_sub(app.state.db_pool, claims.get("sub"))
        async with app.state.db_pool.acquire() as conn:
            async with conn.cursor(aiomysql.DictCursor) as cur:
                conv_id = request.conversation_id
                if conv_id:
                    # Verify ownership of provided conversation
                    await cur.execute("SELECT user_id, COALESCE(is_deleted,0) AS is_deleted FROM conversations WHERE id = %s", (conv_id,))
                    conv_row = await cur.fetchone()
                    if not conv_row or conv_row.get("user_id") != user["id"] or conv_row.get("is_deleted"):
                        return JSONResponse(status_code=404, content={"error": "Conversation not found"})
                else:
                    title = datetime.now().strftime(TITLE_TIME_FMT)
                    await cur.execute(
                        "INSERT INTO conversations (user_id, title) VALUES (%s, %s)",
                        (user["id"], title)
                    )
                    conv_id = cur.lastrowid

                # Insert the latest user message and assistant response
                await cur.execute(
                    """
                    INSERT INTO conversation_messages (conversation_id, role, content, model)
                    VALUES (%s, %s, %s, %s)
                    """,
                    (conv_id, "user", request.message, model_name)
                )
                await cur.execute(
                    "INSERT INTO conversation_messages (conversation_id, role, content, model, tokens_in, tokens_out) VALUES (%s, %s, %s, %s, %s, %s)",
                    (conv_id, "assistant", answer, model_name, prompt_toks, completion_toks)
                )
                # touch updated_at
                await cur.execute(
                    "UPDATE conversations SET updated_at = NOW(6) WHERE id = %s",
                    (conv_id,)
                )

                # If the title is timestamp-only, replace it with a short 4–5 word summary from the first user message
                try:
                    # Determine current title prefix
                    if request.conversation_id:
                        await cur.execute("SELECT title FROM conversations WHERE id = %s", (conv_id,))
                        row = await cur.fetchone()
                        current_title = row["title"] if isinstance(row, dict) else (row[0] if row else "")
                        prefix = current_title
                    else:
                        prefix = title

                    if _is_timestamp_only_title(prefix) or ("—" in (prefix or "")):
                        # Fetch the first user message for this conversation
                        await cur.execute(
                            """
                            SELECT content FROM conversation_messages
                            WHERE conversation_id = %s AND role = 'user'
                            ORDER BY created_at ASC, id ASC
                            LIMIT 1
                            """,
                            (conv_id,)
                        )
                        first_row = await cur.fetchone()
                        first_msg = (
                            first_row["content"] if isinstance(first_row, dict)
                            else (first_row[0] if first_row else None)
                        ) or request.message
                        summary = await _generate_title_from_first_message(first_msg)
                        # Store summary-only title (no timestamp), post-processed for readability
                        new_title = _postprocess_title(summary, first_msg)
                        if new_title and new_title != prefix:
                            await cur.execute(
                                "UPDATE conversations SET title = %s WHERE id = %s",
                                (new_title, conv_id),
                            )
                except Exception:
                    # Non-fatal if summarization or update fails
                    pass

        return {"response": answer, "conversation_id": conv_id, "model": model_name}
    except Exception as e:
        log.exception("chat failed")
        return JSONResponse(status_code=500, content={"error": str(e)})

# =================================
# Protected test
# =================================
@app.get("/protected")
def protected_route(user: dict = Depends(verify_token)):
    return {"message": "You are authenticated", "user": user}


# =================================
# Admin: AI token usage for current user
# =================================

@app.get("/admin/ai-usage")
async def admin_ai_usage(
    ctx: Dict[str, Any] = Depends(require_super_admin),
    start: Optional[str] = Query(None),
    end: Optional[str] = Query(None),
    user_ids: Optional[str] = Query(None),
    models: Optional[List[str]] = Query(None),
):
    try:
        start_dt = _parse_date_param(start)
        end_dt = _parse_date_param(end)
        if end_dt:
            end_dt = end_dt + timedelta(days=1)

        user_id_list: List[int] = []
        if user_ids:
            for part in user_ids.split(','):
                part = part.strip()
                if not part:
                    continue
                try:
                    user_id_list.append(int(part))
                except Exception:
                    continue

        model_filters: List[str] = []
        if models:
            raw_models = models if isinstance(models, (list, tuple)) else [models]
            for raw in raw_models:
                if raw is None:
                    continue
                for segment in str(raw).split(','):
                    clean = segment.strip()
                    if clean:
                        model_filters.append(clean)
        model_filters = list(dict.fromkeys(model_filters))

        base_clause, base_params = _build_usage_filter_clause(start_dt, end_dt, user_id_list, None)
        filter_clause, filter_params = _build_usage_filter_clause(
            start_dt,
            end_dt,
            user_id_list,
            model_filters if model_filters else None,
        )
        base_where_sql = f"WHERE {base_clause}" if base_clause else ""
        where_sql = f"WHERE {filter_clause}" if filter_clause else ""
        params_tuple = tuple(filter_params)

        available_models: List[str] = []
        overview_row: Optional[Dict[str, Any]] = None
        per_model_rows: List[Dict[str, Any]] = []
        by_day_rows: List[Dict[str, Any]] = []
        by_day_model_rows: List[Dict[str, Any]] = []
        by_user_rows: List[Dict[str, Any]] = []
        by_user_model_rows: List[Dict[str, Any]] = []
        top_conversations_rows: List[Dict[str, Any]] = []
        top_conversation_model_rows: List[Dict[str, Any]] = []

        async with app.state.db_pool.acquire() as conn:
            async with conn.cursor(aiomysql.DictCursor) as cur:
                available_conditions: List[str] = []
                if base_clause:
                    available_conditions.append(base_clause)
                available_conditions.append("m.model IS NOT NULL")
                available_where_sql = (
                    f"WHERE {' AND '.join(available_conditions)}" if available_conditions else ""
                )
                await cur.execute(
                    f"""
                    SELECT DISTINCT m.model
                    FROM conversation_messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    {available_where_sql}
                    ORDER BY m.model ASC
                    """,
                    tuple(base_params),
                )
                available_rows = await cur.fetchall()
                for row in available_rows or []:
                    model_name = row.get("model")
                    if model_name and model_name not in available_models:
                        available_models.append(model_name)

                overview_sql = f"""
                    SELECT
                      COUNT(DISTINCT c.id) AS total_conversations,
                      COUNT(m.id) AS total_messages,
                      SUM(m.role='user') AS total_user_messages,
                      SUM(m.role='assistant') AS total_assistant_messages,
                      SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_in,0) ELSE 0 END) AS total_input_tokens,
                      SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_out,0) ELSE 0 END) AS total_output_tokens,
                      MIN(m.created_at) AS first_message_at,
                      MAX(m.created_at) AS last_message_at
                    FROM conversation_messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    {where_sql}
                """
                await cur.execute(overview_sql, params_tuple)
                overview_row = await cur.fetchone()

                per_model_sql = f"""
                    SELECT
                        m.model,
                        SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_in,0) ELSE 0 END) AS input_tokens,
                        SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_out,0) ELSE 0 END) AS output_tokens,
                        SUM(CASE WHEN m.role='assistant' THEN 1 ELSE 0 END) AS assistant_messages
                    FROM conversation_messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    {where_sql}
                    GROUP BY m.model
                    ORDER BY m.model ASC
                """
                await cur.execute(per_model_sql, params_tuple)
                per_model_rows = await cur.fetchall()

                by_day_sql = f"""
                    SELECT DATE(m.created_at) AS day,
                           SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_in,0) ELSE 0 END) AS input_tokens,
                           SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_out,0) ELSE 0 END) AS output_tokens,
                           SUM(m.role='user') AS user_messages,
                           SUM(m.role='assistant') AS assistant_messages
                    FROM conversation_messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    {where_sql}
                    GROUP BY day
                    ORDER BY day ASC
                """
                await cur.execute(by_day_sql, params_tuple)
                by_day_rows = await cur.fetchall()

                by_day_model_sql = f"""
                    SELECT
                        DATE(m.created_at) AS day,
                        m.model,
                        SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_in,0) ELSE 0 END) AS input_tokens,
                        SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_out,0) ELSE 0 END) AS output_tokens
                    FROM conversation_messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    {where_sql}
                    GROUP BY day, m.model
                    ORDER BY day ASC, m.model ASC
                """
                await cur.execute(by_day_model_sql, params_tuple)
                by_day_model_rows = await cur.fetchall()

                by_user_sql = f"""
                    SELECT
                        c.user_id,
                        u.name,
                        u.email,
                        COUNT(DISTINCT c.id) AS total_conversations,
                        COUNT(m.id) AS total_messages,
                        SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_in,0) ELSE 0 END) AS total_input_tokens,
                        SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_out,0) ELSE 0 END) AS total_output_tokens
                    FROM conversation_messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    JOIN users u ON u.id = c.user_id
                    {where_sql}
                    GROUP BY c.user_id, u.name, u.email
                    ORDER BY (COALESCE(total_input_tokens,0) + COALESCE(total_output_tokens,0)) DESC,
                             u.name ASC
                """
                await cur.execute(by_user_sql, params_tuple)
                by_user_rows = await cur.fetchall()

                by_user_model_sql = f"""
                    SELECT
                        c.user_id,
                        m.model,
                        SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_in,0) ELSE 0 END) AS input_tokens,
                        SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_out,0) ELSE 0 END) AS output_tokens
                    FROM conversation_messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    {where_sql}
                    GROUP BY c.user_id, m.model
                """
                await cur.execute(by_user_model_sql, params_tuple)
                by_user_model_rows = await cur.fetchall()

                top_conversations_sql = f"""
                    SELECT
                        c.id,
                        c.title,
                        c.created_at,
                        c.updated_at,
                        COALESCE(c.is_deleted,0) AS is_deleted,
                        SUM(COALESCE(m.tokens_in,0) + COALESCE(m.tokens_out,0)) AS total_tokens,
                        COUNT(m.id) AS message_count
                    FROM conversation_messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    {where_sql}
                    GROUP BY c.id, c.title, c.created_at, c.updated_at, is_deleted
                    ORDER BY total_tokens DESC
                    LIMIT 5
                """
                await cur.execute(top_conversations_sql, params_tuple)
                top_conversations_rows = await cur.fetchall()

                top_conversation_model_sql = f"""
                    SELECT
                        c.id AS conversation_id,
                        m.model,
                        SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_in,0) ELSE 0 END) AS input_tokens,
                        SUM(CASE WHEN m.role='assistant' THEN COALESCE(m.tokens_out,0) ELSE 0 END) AS output_tokens
                    FROM conversation_messages m
                    JOIN conversations c ON c.id = m.conversation_id
                    {where_sql}
                    GROUP BY c.id, m.model
                """
                await cur.execute(top_conversation_model_sql, params_tuple)
                top_conversation_model_rows = await cur.fetchall()

        overview_data = overview_row or {}
        total_input_tokens = int(overview_data.get("total_input_tokens") or 0)
        total_output_tokens = int(overview_data.get("total_output_tokens") or 0)

        models_breakdown: List[Dict[str, Any]] = []
        total_cost = 0.0
        for row in per_model_rows or []:
            model_name = row.get("model")
            tokens_in = int(row.get("input_tokens") or 0)
            tokens_out = int(row.get("output_tokens") or 0)
            total_tokens = tokens_in + tokens_out
            cost_total, cost_in, cost_out, priced = _compute_token_cost(model_name, tokens_in, tokens_out)
            if priced:
                total_cost += cost_total
            models_breakdown.append(
                {
                    "model": model_name,
                    "input_tokens": tokens_in,
                    "output_tokens": tokens_out,
                    "total_tokens": total_tokens,
                    "assistant_messages": int(row.get("assistant_messages") or 0),
                    "cost": _round_cost(cost_total),
                    "input_cost": _round_cost(cost_in),
                    "output_cost": _round_cost(cost_out),
                    "pricing_available": priced,
                }
            )

        day_cost_map: Dict[str, Dict[str, Any]] = {}
        for row in by_day_model_rows or []:
            day_obj = row.get("day")
            day_key = day_obj.isoformat() if hasattr(day_obj, "isoformat") else str(day_obj)
            tokens_in = int(row.get("input_tokens") or 0)
            tokens_out = int(row.get("output_tokens") or 0)
            total_tokens = tokens_in + tokens_out
            cost_total, cost_in, cost_out, priced = _compute_token_cost(row.get("model"), tokens_in, tokens_out)
            entry = day_cost_map.setdefault(day_key, {"total_cost": 0.0, "models": []})
            if priced:
                entry["total_cost"] += cost_total
            entry["models"].append(
                {
                    "model": row.get("model"),
                    "input_tokens": tokens_in,
                    "output_tokens": tokens_out,
                    "total_tokens": total_tokens,
                    "cost": _round_cost(cost_total),
                    "input_cost": _round_cost(cost_in),
                    "output_cost": _round_cost(cost_out),
                    "pricing_available": priced,
                }
            )

        by_day: List[Dict[str, Any]] = []
        for r in by_day_rows or []:
            day_obj = r.get("day")
            day_key = day_obj.isoformat() if hasattr(day_obj, "isoformat") else str(day_obj)
            breakdown = day_cost_map.get(day_key, {"total_cost": 0.0, "models": []})
            input_tokens = int(r.get("input_tokens") or 0)
            output_tokens = int(r.get("output_tokens") or 0)
            by_day.append(
                {
                    "day": day_key,
                    "input_tokens": input_tokens,
                    "output_tokens": output_tokens,
                    "user_messages": int(r.get("user_messages") or 0),
                    "assistant_messages": int(r.get("assistant_messages") or 0),
                    "total_tokens": input_tokens + output_tokens,
                    "total_cost": _round_cost(breakdown.get("total_cost", 0.0)),
                    "models": breakdown.get("models", []),
                }
            )

        user_cost_map: Dict[int, Dict[str, Any]] = {}
        for row in by_user_model_rows or []:
            user_id = row.get("user_id")
            if user_id is None:
                continue
            user_id_int = int(user_id)
            tokens_in = int(row.get("input_tokens") or 0)
            tokens_out = int(row.get("output_tokens") or 0)
            total_tokens = tokens_in + tokens_out
            cost_total, cost_in, cost_out, priced = _compute_token_cost(row.get("model"), tokens_in, tokens_out)
            entry = user_cost_map.setdefault(user_id_int, {"total_cost": 0.0, "models": []})
            if priced:
                entry["total_cost"] += cost_total
            entry["models"].append(
                {
                    "model": row.get("model"),
                    "input_tokens": tokens_in,
                    "output_tokens": tokens_out,
                    "total_tokens": total_tokens,
                    "cost": _round_cost(cost_total),
                    "input_cost": _round_cost(cost_in),
                    "output_cost": _round_cost(cost_out),
                    "pricing_available": priced,
                }
            )

        by_user: List[Dict[str, Any]] = []
        for r in by_user_rows or []:
            user_id = r.get("user_id")
            if user_id is None:
                continue
            user_id_int = int(user_id)
            input_tokens = int(r.get("total_input_tokens") or 0)
            output_tokens = int(r.get("total_output_tokens") or 0)
            breakdown = user_cost_map.get(user_id_int, {"total_cost": 0.0, "models": []})
            by_user.append(
                {
                    "user_id": user_id_int,
                    "name": r.get("name"),
                    "email": r.get("email"),
                    "total_conversations": int(r.get("total_conversations") or 0),
                    "total_messages": int(r.get("total_messages") or 0),
                    "total_input_tokens": input_tokens,
                    "total_output_tokens": output_tokens,
                    "total_tokens": input_tokens + output_tokens,
                    "total_cost": _round_cost(breakdown.get("total_cost", 0.0)),
                    "models": breakdown.get("models", []),
                }
            )

        conversation_cost_map: Dict[int, Dict[str, Any]] = {}
        for row in top_conversation_model_rows or []:
            conv_id = row.get("conversation_id")
            if conv_id is None:
                continue
            conv_id_int = int(conv_id)
            tokens_in = int(row.get("input_tokens") or 0)
            tokens_out = int(row.get("output_tokens") or 0)
            total_tokens = tokens_in + tokens_out
            cost_total, cost_in, cost_out, priced = _compute_token_cost(row.get("model"), tokens_in, tokens_out)
            entry = conversation_cost_map.setdefault(conv_id_int, {"total_cost": 0.0, "models": []})
            if priced:
                entry["total_cost"] += cost_total
            entry["models"].append(
                {
                    "model": row.get("model"),
                    "input_tokens": tokens_in,
                    "output_tokens": tokens_out,
                    "total_tokens": total_tokens,
                    "cost": _round_cost(cost_total),
                    "input_cost": _round_cost(cost_in),
                    "output_cost": _round_cost(cost_out),
                    "pricing_available": priced,
                }
            )

        top_conversations: List[Dict[str, Any]] = []
        for r in top_conversations_rows or []:
            conv_id = r.get("id")
            if conv_id is None:
                continue
            conv_id_int = int(conv_id)
            breakdown = conversation_cost_map.get(conv_id_int, {"total_cost": 0.0, "models": []})
            top_conversations.append(
                {
                    "id": conv_id_int,
                    "title": r.get("title"),
                    "created_at": (r.get("created_at").isoformat() + "Z" if r.get("created_at") else None),
                    "updated_at": (r.get("updated_at").isoformat() + "Z" if r.get("updated_at") else None),
                    "is_deleted": int(r.get("is_deleted") or 0),
                    "total_tokens": int(r.get("total_tokens") or 0),
                    "message_count": int(r.get("message_count") or 0),
                    "total_cost": _round_cost(breakdown.get("total_cost", 0.0)),
                    "models": breakdown.get("models", []),
                }
            )

        overview = {
            "total_conversations": int(overview_data.get("total_conversations") or 0),
            "total_messages": int(overview_data.get("total_messages") or 0),
            "total_user_messages": int(overview_data.get("total_user_messages") or 0),
            "total_assistant_messages": int(overview_data.get("total_assistant_messages") or 0),
            "total_input_tokens": total_input_tokens,
            "total_output_tokens": total_output_tokens,
            "total_tokens": total_input_tokens + total_output_tokens,
            "total_cost": _round_cost(total_cost),
            "first_message_at": overview_data.get("first_message_at").isoformat() + "Z" if overview_data.get("first_message_at") else None,
            "last_message_at": overview_data.get("last_message_at").isoformat() + "Z" if overview_data.get("last_message_at") else None,
            "distinct_users": len(by_user_rows or []),
        }

        return {
            "filters": {
                "start": start_dt.date().isoformat() if start_dt else None,
                "end": (end_dt - timedelta(days=1)).date().isoformat() if end_dt else None,
                "user_ids": user_id_list,
                "models": model_filters,
            },
            "available_models": available_models,
            "overview": overview,
            "models": models_breakdown,
            "by_day": by_day,
            "by_user": by_user,
            "top_conversations": top_conversations,
        }
    except Exception as e:
        log.exception("admin_ai_usage failed")
        return JSONResponse(status_code=500, content={"error": str(e)})


@app.get("/admin/users")
async def admin_list_users(_: Dict[str, Any] = Depends(require_super_admin)):
    users = await _collect_users_with_memberships(app.state.db_pool)
    return users


@app.get("/admin/prompts")
async def admin_list_prompts(_: Dict[str, Any] = Depends(require_super_admin)):
    items: List[Dict[str, Any]] = []

    def build_entry(prompt_id: str, label: str, content: str, path: str) -> Dict[str, Any]:
        entry: Dict[str, Any] = {
            "id": prompt_id,
            "label": label,
            "content": content,
            "source": path,
        }
        try:
            stat = os.stat(path)
            entry["updated_at"] = datetime.fromtimestamp(stat.st_mtime).isoformat()
        except Exception:
            entry["updated_at"] = None
        return entry

    items.append(
        build_entry(
            prompt_id="system_prompt",
            label="Assistant System Prompt",
            content=DEFAULT_SYSTEM_PROMPT,
            path=DEFAULT_SYSTEM_PROMPT_PATH,
        )
    )
    items.append(
        build_entry(
            prompt_id="care_prompt",
            label="CARE Response Prompt",
            content=CARE_SYSTEM_PROMPT,
            path=CARE_SYSTEM_PROMPT_PATH,
        )
    )

    return {"items": items}


@app.post("/admin/clubs")
async def admin_create_club(
    body: CreateClubPayload,
    _: Dict[str, Any] = Depends(require_super_admin),
):
    name = (body.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="name_required")

    slug_source = (body.slug or "").strip() or name
    slug = _slugify(slug_source)
    if not slug:
        raise HTTPException(status_code=400, detail="invalid_slug")

    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT id FROM clubs WHERE slug=%s LIMIT 1", (slug,))
            existing = await cur.fetchone()
            if existing:
                raise HTTPException(status_code=400, detail="slug_exists")

            await cur.execute("INSERT INTO clubs (slug, name) VALUES (%s,%s)", (slug, name))
            club_id = cur.lastrowid
        await conn.commit()

    return {"id": club_id, "slug": slug, "name": name}


@app.get("/admin/clubs")
async def admin_list_clubs(_: Dict[str, Any] = Depends(require_super_admin)):
    if not getattr(app.state, "db_pool", None):
        raise HTTPException(status_code=500, detail="db_pool_not_initialized")

    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT id, name, slug FROM clubs ORDER BY name ASC")
            rows = await cur.fetchall()
            await cur.execute(
                "SELECT club_id, COUNT(*) AS total FROM club_signup_allowlist GROUP BY club_id"
            )
            allowlist_counts_rows = await cur.fetchall()

    allowlist_counts = {
        row["club_id"]: int(row.get("total") or 0)
        for row in (allowlist_counts_rows or [])
        if row.get("club_id") is not None
    }

    return [
        {
            "id": row.get("id"),
            "name": row.get("name"),
            "slug": row.get("slug"),
            "allowlist_count": allowlist_counts.get(row.get("id"), 0),
        }
        for row in (rows or [])
    ]


@app.get("/admin/clubs/{club_id}/signup-allowlist")
async def admin_get_signup_allowlist(
    club_id: int,
    _: Dict[str, Any] = Depends(require_super_admin),
):
    if not getattr(app.state, "db_pool", None):
        raise HTTPException(status_code=500, detail="db_pool_not_initialized")

    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT id FROM clubs WHERE id=%s LIMIT 1", (club_id,))
            club = await cur.fetchone()
            if not club:
                raise HTTPException(status_code=404, detail="club_not_found")

            await cur.execute(
                "SELECT id, email, created_at FROM club_signup_allowlist WHERE club_id=%s ORDER BY email ASC",
                (club_id,),
            )
            rows = await cur.fetchall()

    return {
        "club_id": club_id,
        "items": [
            {
                "id": row.get("id"),
                "email": row.get("email"),
                "created_at": row.get("created_at").isoformat() if row.get("created_at") else None,
            }
            for row in (rows or [])
        ],
    }


@app.post("/admin/clubs/{club_id}/signup-allowlist")
async def admin_add_signup_allowlist_entry(
    club_id: int,
    payload: SignupAllowlistPayload,
    _: Dict[str, Any] = Depends(require_super_admin),
):
    email = _normalize_email(str(payload.email))
    if not email:
        raise HTTPException(status_code=400, detail="invalid_email")

    if not getattr(app.state, "db_pool", None):
        raise HTTPException(status_code=500, detail="db_pool_not_initialized")

    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT id FROM clubs WHERE id=%s LIMIT 1", (club_id,))
            club = await cur.fetchone()
            if not club:
                raise HTTPException(status_code=404, detail="club_not_found")

            await cur.execute(
                """
                INSERT INTO club_signup_allowlist (club_id, email)
                VALUES (%s, %s)
                ON DUPLICATE KEY UPDATE email = VALUES(email)
                """,
                (club_id, email),
            )
            await cur.execute(
                "SELECT id, email, created_at FROM club_signup_allowlist WHERE club_id=%s AND email=%s LIMIT 1",
                (club_id, email),
            )
            row = await cur.fetchone()
        await conn.commit()

    if not row:
        raise HTTPException(status_code=500, detail="allowlist_upsert_failed")

    return {
        "id": row.get("id"),
        "club_id": club_id,
        "email": row.get("email"),
        "created_at": row.get("created_at").isoformat() if row.get("created_at") else None,
    }


@app.delete("/admin/clubs/{club_id}/signup-allowlist")
async def admin_remove_signup_allowlist_entry(
    club_id: int,
    payload: SignupAllowlistPayload = Body(...),
    _: Dict[str, Any] = Depends(require_super_admin),
):
    email = _normalize_email(str(payload.email))
    if not email:
        raise HTTPException(status_code=400, detail="invalid_email")

    if not getattr(app.state, "db_pool", None):
        raise HTTPException(status_code=500, detail="db_pool_not_initialized")

    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT id FROM clubs WHERE id=%s LIMIT 1", (club_id,))
            club = await cur.fetchone()
            if not club:
                raise HTTPException(status_code=404, detail="club_not_found")

            await cur.execute(
                "DELETE FROM club_signup_allowlist WHERE club_id=%s AND email=%s",
                (club_id, email),
            )
            deleted = cur.rowcount
        await conn.commit()

    if deleted == 0:
        raise HTTPException(status_code=404, detail="allowlist_entry_not_found")

    return {"ok": True, "club_id": club_id, "email": email}


@app.post("/admin/clubs/{club_id}/signup-allowlist/invite")
async def admin_send_signup_allowlist_invite(
    club_id: int,
    payload: SignupAllowlistPayload,
    _: Dict[str, Any] = Depends(require_super_admin),
):
    if not _auth0_management_configured():
        raise HTTPException(status_code=500, detail="auth0_management_not_configured")

    email = _normalize_email(str(payload.email))
    if not email:
        raise HTTPException(status_code=400, detail="invalid_email")

    if not getattr(app.state, "db_pool", None):
        raise HTTPException(status_code=500, detail="db_pool_not_initialized")

    club_name: Optional[str] = None
    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT id, name FROM clubs WHERE id=%s LIMIT 1", (club_id,))
            club = await cur.fetchone()
            if not club:
                raise HTTPException(status_code=404, detail="club_not_found")

            await cur.execute(
                "SELECT id FROM club_signup_allowlist WHERE club_id=%s AND email=%s LIMIT 1",
                (club_id, email),
            )
            allowlist_entry = await cur.fetchone()
            if not allowlist_entry:
                raise HTTPException(status_code=404, detail="allowlist_entry_not_found")

            club_name = club.get("name")

    token = await _get_auth0_management_token()

    existing_auth0_user = await _auth0_get_user_by_email(email, token)
    user_created = False
    if not existing_auth0_user:
        created = await _auth0_create_user(email, token)
        if created is not None:
            user_created = True

    message = await _auth0_send_password_change_email(email)

    return {
        "ok": True,
        "club_id": club_id,
        "email": email,
        "user_created": user_created,
        "message": message,
        "club_name": club_name,
    }


@app.put("/admin/users/{user_id}/memberships")
async def admin_update_membership(
    user_id: int,
    body: MembershipRoleUpdate,
    _: Dict[str, Any] = Depends(require_super_admin),
):
    role = _normalize_membership_role(body.role)
    await _set_membership_role(
        app.state.db_pool,
        user_id=user_id,
        club_id=body.club_id,
        role=role,
        make_primary=body.make_primary,
    )
    users = await _collect_users_with_memberships(app.state.db_pool, {user_id})
    if not users:
        raise HTTPException(status_code=404, detail="user_not_found")
    return users[0]


@app.delete("/admin/users/{user_id}/memberships/{club_id}")
async def admin_delete_membership(
    user_id: int,
    club_id: int,
    _: Dict[str, Any] = Depends(require_super_admin),
):
    if not getattr(app.state, "db_pool", None):
        raise HTTPException(status_code=500, detail="db_pool_not_initialized")

    async with app.state.db_pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                "SELECT id, is_primary FROM user_memberships WHERE user_id=%s AND club_id=%s LIMIT 1",
                (user_id, club_id),
            )
            membership = await cur.fetchone()
            if not membership:
                raise HTTPException(status_code=404, detail="membership_not_found")

            was_primary = bool(membership.get("is_primary"))
            membership_id = membership.get("id")
            await cur.execute("DELETE FROM user_memberships WHERE id=%s", (membership_id,))
            if cur.rowcount == 0:
                raise HTTPException(status_code=404, detail="membership_not_found")

            if was_primary:
                await cur.execute(
                    "SELECT id FROM user_memberships WHERE user_id=%s ORDER BY is_primary DESC, id ASC LIMIT 1",
                    (user_id,),
                )
                replacement = await cur.fetchone()
                if replacement and replacement.get("id"):
                    await cur.execute(
                        "UPDATE user_memberships SET is_primary = CASE WHEN id=%s THEN 1 ELSE 0 END WHERE user_id=%s",
                        (replacement["id"], user_id),
                    )

        await conn.commit()

    return {"ok": True, "user_id": user_id, "club_id": club_id}


@app.delete("/admin/users/{user_id}")
async def admin_delete_user(
    user_id: int,
    ctx: Dict[str, Any] = Depends(require_super_admin),
):
    current_user_id = (ctx.get("user") or {}).get("id")
    if current_user_id and int(current_user_id) == int(user_id):
        raise HTTPException(status_code=400, detail="cannot_delete_self")

    deleted = await _delete_user(app.state.db_pool, user_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="user_not_found")
    return {"ok": True, "deleted_user_id": user_id}
