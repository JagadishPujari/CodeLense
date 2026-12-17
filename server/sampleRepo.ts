import type { RawInputFile } from './analyzer.ts';

export const SAMPLE_REPO_NAME = 'pulse-billing-service';

export const SAMPLE_REPO_FILES: RawInputFile[] = [
  {
    path: 'README.md',
    content: `# Pulse Billing Service

A lightweight subscription billing and webhook processing microservice built with FastAPI, SQLite, and Stripe signature verification.

## Architecture Overview

- **API Layer (\`app/routes/\`)**: FastAPI routers exposing checkout session creation, subscription status lookup, and idempotent Stripe webhook ingestion.
- **Security (\`app/auth.py\`)**: API key verification with constant-time HMAC comparison and per-tenant rate limiting.
- **Persistence (\`app/store.py\`)**: Transactional SQLite ledger tracking customers, subscriptions, and processed webhook event IDs for strict idempotency.
- **Workers (\`app/webhooks.py\`)**: Verifies HMAC-SHA256 webhook signatures, deduplicates retries, and transitions subscription lifecycles.
`,
  },
  {
    path: 'requirements.txt',
    content: `fastapi==0.115.6
uvicorn[standard]==0.32.1
pydantic==2.10.3
httpx==0.28.1
pytest==8.3.4
`,
  },
  {
    path: 'app/main.py',
    content: `from fastapi import FastAPI, Depends
from app.routes import billing, health
from app.store import init_db
from app.auth import require_api_key

app = FastAPI(
    title="Pulse Billing Service",
    version="1.4.0",
    description="Subscription ledger and idempotent webhook processor",
)

@app.on_event("startup")
def on_startup() -> None:
    init_db()

app.include_router(health.router, tags=["health"])
app.include_router(
    billing.router,
    prefix="/v1/billing",
    tags=["billing"],
    dependencies=[Depends(require_api_key)],
)
`,
  },
  {
    path: 'app/auth.py',
    content: `import hmac
import os
import time
from collections import defaultdict
from fastapi import Header, HTTPException, Request, status

RATE_LIMIT_WINDOW_SEC = 60
RATE_LIMIT_MAX_REQUESTS = 120
_request_buckets: dict[str, list[float]] = defaultdict(list)

def get_expected_api_key() -> str:
    return os.environ.get("PULSE_API_KEY", "dev_pulse_secret_key")

async def require_api_key(
    request: Request,
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
) -> str:
    expected = get_expected_api_key()
    if not x_api_key or not hmac.compare_digest(x_api_key, expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing X-API-Key header",
        )

    client_ip = request.client.host if request.client else "unknown"
    enforce_rate_limit(client_ip)
    return x_api_key

def enforce_rate_limit(client_key: str) -> None:
    now = time.monotonic()
    window_start = now - RATE_LIMIT_WINDOW_SEC
    recent = [ts for ts in _request_buckets[client_key] if ts > window_start]
    if len(recent) >= RATE_LIMIT_MAX_REQUESTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Rate limit exceeded; retry after 60s",
        )
    recent.append(now)
    _request_buckets[client_key] = recent
`,
  },
  {
    path: 'app/store.py',
    content: `import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

DB_PATH = Path("data/billing.db")

def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with get_conn() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS subscriptions (
                id TEXT PRIMARY KEY,
                customer_email TEXT NOT NULL,
                plan_tier TEXT NOT NULL,
                status TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS webhook_events (
                event_id TEXT PRIMARY KEY,
                event_type TEXT NOT NULL,
                processed_at TEXT NOT NULL
            );
        """)

@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

def upsert_subscription(sub_id: str, email: str, plan_tier: str, status: str) -> dict:
    now = datetime.now(timezone.utc).isoformat()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO subscriptions (id, customer_email, plan_tier, status, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                plan_tier = excluded.plan_tier,
                status = excluded.status,
                updated_at = excluded.updated_at
            """,
            (sub_id, email, plan_tier, status, now),
        )
        row = conn.execute("SELECT * FROM subscriptions WHERE id = ?", (sub_id,)).fetchone()
        return dict(row)

def get_subscription(sub_id: str) -> dict | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM subscriptions WHERE id = ?", (sub_id,)).fetchone()
        return dict(row) if row else None

def claim_webhook_event(event_id: str, event_type: str) -> bool:
    """Atomically records an event_id; returns False if already processed."""
    now = datetime.now(timezone.utc).isoformat()
    with get_conn() as conn:
        try:
            conn.execute(
                "INSERT INTO webhook_events (event_id, event_type, processed_at) VALUES (?, ?, ?)",
                (event_id, event_type, now),
            )
            return True
        except sqlite3.IntegrityError:
            return False
`,
  },
  {
    path: 'app/webhooks.py',
    content: `import hashlib
import hmac
import json
import os
from fastapi import HTTPException, status
from app.store import claim_webhook_event, upsert_subscription

TOLERANCE_SECONDS = 300

def verify_stripe_signature(payload: bytes, sig_header: str | None) -> None:
    secret = os.environ.get("STRIPE_WEBHOOK_SECRET", "whsec_local_test")
    if not sig_header:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Missing Stripe-Signature")

    parts = dict(item.split("=", 1) for item in sig_header.split(",") if "=" in item)
    timestamp = parts.get("t")
    signature = parts.get("v1")
    if not timestamp or not signature:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Malformed Stripe-Signature")

    signed_payload = f"{timestamp}.".encode("utf-8") + payload
    expected_sig = hmac.new(secret.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected_sig, signature):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid webhook signature")

def process_webhook_payload(payload: bytes) -> dict:
    event = json.loads(payload.decode("utf-8"))
    event_id = event.get("id")
    event_type = event.get("type")
    data = event.get("data", {}).get("object", {})

    if not event_id or not event_type:
        raise HTTPException(status_code=400, detail="Event missing id or type")

    if not claim_webhook_event(event_id, event_type):
        return {"status": "duplicate_ignored", "event_id": event_id}

    if event_type in ("customer.subscription.created", "customer.subscription.updated"):
        sub = upsert_subscription(
            sub_id=data["id"],
            email=data.get("customer_email", "unknown@example.com"),
            plan_tier=data.get("plan_tier", "pro"),
            status=data.get("status", "active"),
        )
        return {"status": "processed", "subscription": sub}

    if event_type == "customer.subscription.deleted":
        sub = upsert_subscription(
            sub_id=data["id"],
            email=data.get("customer_email", "unknown@example.com"),
            plan_tier=data.get("plan_tier", "pro"),
            status="canceled",
        )
        return {"status": "canceled", "subscription": sub}

    return {"status": "ignored_event_type", "event_type": event_type}
`,
  },
  {
    path: 'app/routes/health.py',
    content: `from fastapi import APIRouter
from app.store import get_conn

router = APIRouter()

@router.get("/health")
def health_check() -> dict:
    with get_conn() as conn:
        conn.execute("SELECT 1").fetchone()
    return {"status": "ok", "database": "sqlite"}
`,
  },
  {
    path: 'app/routes/billing.py',
    content: `import uuid
from fastapi import APIRouter, Header, HTTPException, Request, status
from pydantic import BaseModel, EmailStr
from app.store import get_subscription, upsert_subscription
from app.webhooks import process_webhook_payload, verify_stripe_signature

router = APIRouter()

class CheckoutRequest(BaseModel):
    customer_email: EmailStr
    plan_tier: str = "pro"

@router.post("/checkout", status_code=status.HTTP_201_CREATED)
def create_checkout_session(body: CheckoutRequest) -> dict:
    if body.plan_tier not in ("starter", "pro", "enterprise"):
        raise HTTPException(status_code=400, detail="Unsupported plan_tier")

    sub_id = f"sub_{uuid.uuid4().hex[:12]}"
    subscription = upsert_subscription(
        sub_id=sub_id,
        email=body.customer_email,
        plan_tier=body.plan_tier,
        status="pending_payment",
    )
    return {
        "checkout_url": f"https://checkout.pulse.local/session/{sub_id}",
        "subscription": subscription,
    }

@router.get("/subscriptions/{subscription_id}")
def fetch_subscription(subscription_id: str) -> dict:
    sub = get_subscription(subscription_id)
    if not sub:
        raise HTTPException(status_code=404, detail="Subscription not found")
    return sub

@router.post("/webhooks/stripe")
async def stripe_webhook(
    request: Request,
    stripe_signature: str | None = Header(default=None, alias="Stripe-Signature"),
) -> dict:
    raw_body = await request.body()
    verify_stripe_signature(raw_body, stripe_signature)
    return process_webhook_payload(raw_body)
`,
  },
  {
    path: 'tests/test_webhooks.py',
    content: `import hashlib
import hmac
import json
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)

def test_webhook_idempotency() -> None:
    payload = json.dumps({
        "id": "evt_test_001",
        "type": "customer.subscription.created",
        "data": {
            "object": {
                "id": "sub_abc123",
                "customer_email": "lead@acme.dev",
                "plan_tier": "enterprise",
                "status": "active",
            }
        },
    }).encode("utf-8")

    ts = "1700000000"
    secret = "whsec_local_test"
    sig = hmac.new(secret.encode(), f"{ts}.".encode() + payload, hashlib.sha256).hexdigest()
    headers = {
        "X-API-Key": "dev_pulse_secret_key",
        "Stripe-Signature": f"t={ts},v1={sig}",
    }

    first = client.post("/v1/billing/webhooks/stripe", content=payload, headers=headers)
    assert first.status_code == 200
    assert first.json()["status"] == "processed"

    second = client.post("/v1/billing/webhooks/stripe", content=payload, headers=headers)
    assert second.status_code == 200
    assert second.json()["status"] == "duplicate_ignored"
`,
  },
];
