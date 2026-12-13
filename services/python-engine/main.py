# Ekonnet Python Microservice Engine (FastAPI)
# Responsibilities:
# - Image-quality heuristics for KYC uploads and payment receipts (advisory only)
# - Heuristic support-ticket summarization
# - Arithmetic ledger reconciliation
#
# This service never authenticates a payment, a document, or a human presence.
# Every analysis output is advisory and requires human review.

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from typing import Any, Dict, List, Optional
import base64
import datetime
import hmac
import io
import os
import re

try:
    import numpy as np
    import cv2
    OPENCV_AVAILABLE = True
except ImportError:
    OPENCV_AVAILABLE = False

try:
    from PIL import Image, ImageStat
    PIL_AVAILABLE = True
except ImportError:
    PIL_AVAILABLE = False

SERVICE_KEY_HEADER = "X-Ekonnet-Service-Key"
MIN_SERVICE_SECRET_LENGTH = 32
MAX_REQUEST_BYTES = int(os.environ.get("MAX_REQUEST_BYTES", str(8 * 1024 * 1024)))
MAX_IMAGE_BYTES = int(os.environ.get("MAX_IMAGE_BYTES", str(6 * 1024 * 1024)))
MAX_BASE64_CHARS = ((MAX_REQUEST_BYTES * 4) // 3) + 16

ENABLE_API_DOCS = os.environ.get("ENABLE_API_DOCS") == "true"

app = FastAPI(
    title="Ekonnet Python Engine",
    version="1.3.0",
    description="Advisory image heuristics, ticket summarization, and ledger arithmetic for Ekonnet.",
    docs_url="/docs" if ENABLE_API_DOCS else None,
    redoc_url=None,
    openapi_url="/openapi.json" if ENABLE_API_DOCS else None,
)

def resolve_allowed_origins(raw: str) -> List[str]:
    """Explicit origins only; wildcards are always discarded."""
    return [
        origin.strip()
        for origin in (raw or "").split(",")
        if origin.strip() and origin.strip() != "*"
    ]


# CORS is disabled unless an explicit allowlist is configured. Wildcards are
# never accepted because the service must not be callable from arbitrary sites.
allowed_origins = resolve_allowed_origins(os.environ.get("ALLOWED_ORIGINS") or "")
if allowed_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type", SERVICE_KEY_HEADER],
    )


@app.middleware("http")
async def reject_oversized_requests(request, call_next):
    declared = request.headers.get("content-length")
    if declared:
        try:
            if int(declared) > MAX_REQUEST_BYTES:
                return JSONResponse({"detail": "Request body too large"}, status_code=413)
        except ValueError:
            return JSONResponse({"detail": "Invalid Content-Length"}, status_code=400)
    return await call_next(request)


# ----------------- Service Authentication -----------------

def require_service_key(
    x_ekonnet_service_key: Optional[str] = Header(default=None, alias=SERVICE_KEY_HEADER),
) -> None:
    expected = (os.environ.get("PYTHON_SERVICE_SECRET") or "").strip()
    if len(expected) < MIN_SERVICE_SECRET_LENGTH:
        raise HTTPException(status_code=503, detail="Service authentication is not configured")
    provided = (x_ekonnet_service_key or "").strip()
    if not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=401, detail="Unauthorized service call")


# ----------------- Models -----------------

class TicketSummaryRequest(BaseModel):
    subject: str = Field(default="Support Ticket", max_length=200)
    messages: List[Dict[str, Any]] = Field(default_factory=list, max_length=200)

class DocumentVerifyRequest(BaseModel):
    image_base64: str = Field(..., max_length=MAX_BASE64_CHARS)
    document_type: str = Field(default="smart_cnic", max_length=32)
    side: str = Field(default="front", max_length=16)

class SelfieVerifyRequest(BaseModel):
    image_base64: str = Field(..., max_length=MAX_BASE64_CHARS)

class ReceiptVerifyRequest(BaseModel):
    image_base64: str = Field(..., max_length=MAX_BASE64_CHARS)
    payment_rail: str = Field(default="Direct Wire", max_length=64)
    expected_amount: Optional[float] = None
    currency: str = Field(default="USD", max_length=8)
    transaction_ref: Optional[str] = Field(default=None, max_length=128)

class LedgerReconcileRequest(BaseModel):
    total_deposits: float
    total_withdrawals: float
    total_trades_volume: float
    wallets_aggregate_usd: float
    platform_fee_reserve_usd: float


# ----------------- Helpers -----------------

def clean_base64(raw_b64: str) -> bytes:
    """Strip a data-URI prefix and decode strict base64. Errors never echo input."""
    if "," in raw_b64:
        raw_b64 = raw_b64.split(",", 1)[1]
    compact = re.sub(r"\s+", "", raw_b64)
    return base64.b64decode(compact, validate=True)


def decode_image_or_none(image_bytes: bytes):
    if not OPENCV_AVAILABLE:
        return None
    nparr = np.frombuffer(image_bytes, np.uint8)
    return cv2.imdecode(nparr, cv2.IMREAD_COLOR)


face_cascade = None
if OPENCV_AVAILABLE:
    try:
        cascade_path = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
        face_cascade = cv2.CascadeClassifier(cascade_path)
        if face_cascade.empty():
            face_cascade = None
    except Exception:
        face_cascade = None


def image_bytes_from_request(image_base64: str) -> bytes:
    try:
        image_bytes = clean_base64(image_base64)
    except Exception:
        raise HTTPException(status_code=400, detail="Image could not be decoded")
    if len(image_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image payload too large")
    return image_bytes


# ----------------- Base Endpoints -----------------

@app.get("/health")
def health_check():
    # Minimal liveness only. Dependency internals are not disclosed.
    return {"status": "ok"}


@app.post("/api/ai/summarize-ticket")
def summarize_support_ticket(
    req: TicketSummaryRequest,
    _: None = Depends(require_service_key),
):
    """Heuristic extractive preview of a support thread."""
    if not req.messages:
        raise HTTPException(status_code=400, detail="No message content provided")

    texts = [
        str(message.get("text", ""))[:2000]
        for message in req.messages
        if isinstance(message, dict)
    ]
    return {
        "ticket_id": req.subject[:64],
        "executive_summary": f"Thread contains {len(req.messages)} message(s). Heuristic preview only; no AI model inference was performed.",
        "sentiment": "NOT_EVALUATED",
        "generated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "key_points": [text[:120] for text in texts[-3:]],
        "advisory": True,
    }


# ----------------- Image Heuristics (advisory) -----------------

@app.post("/api/kyc/verify-document")
def verify_document_vision(
    req: DocumentVerifyRequest,
    _: None = Depends(require_service_key),
):
    """Advisory image-quality metrics. Never issues a verification decision."""
    image_bytes = image_bytes_from_request(req.image_base64)

    if OPENCV_AVAILABLE:
        img = decode_image_or_none(image_bytes)
        if img is None:
            raise HTTPException(status_code=400, detail="Image could not be decoded")

        h, w = img.shape[:2]
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)

        lap_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
        sharpness_score = min(100, int((lap_var / 250.0) * 100))
        if sharpness_score < 30:
            sharpness_status = "Potential Motion Blur"
        elif sharpness_score < 60:
            sharpness_status = "Acceptable Legibility"
        else:
            sharpness_status = "High Definition & Crisp"

        mean_brightness = float(np.mean(gray))
        glare_pixel_ratio = float(np.sum(gray > 248) / gray.size)
        if mean_brightness < 45:
            lighting_status = "Under-exposed / Too Dark"
            brightness_score = 45
        elif mean_brightness > 215 or glare_pixel_ratio > 0.15:
            lighting_status = "Over-exposed / Glare Detected"
            brightness_score = 55
        else:
            lighting_status = "Optimal Studio / Ambient Lighting"
            brightness_score = min(98, max(75, int(100 - abs(135 - mean_brightness) * 0.4)))

        edges = cv2.Canny(gray, 50, 150)
        edge_ratio = float(np.sum(edges > 0) / edges.size)
        aspect_ratio = round(w / float(h), 2)

        confidence_score = int((sharpness_score * 0.5) + (brightness_score * 0.35) + (15 if edge_ratio > 0.015 else 5))
        confidence_score = min(99, max(50, confidence_score))

        return {
            "status": "MANUAL_REVIEW_REQUIRED",
            "advisory": True,
            "reason": "heuristic_image_quality_only",
            "document_type": req.document_type,
            "side": req.side,
            "resolution": f"{w}x{h}",
            "aspect_ratio": aspect_ratio,
            "clarity_score": sharpness_score,
            "sharpness_status": sharpness_status,
            "lighting_status": lighting_status,
            "glare_detected": glare_pixel_ratio > 0.15,
            "edges_aligned": edge_ratio > 0.015,
            "confidence_score": confidence_score,
            "compliance_ready": False,
            "verification_mode": "OpenCV image-quality heuristics",
            "officer_note": "Advisory image-quality metrics only; no automated PASS is issued. Manual compliance review is required.",
            "processed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        }

    if PIL_AVAILABLE:
        try:
            image = Image.open(io.BytesIO(image_bytes))
            w, h = image.size
            stat = ImageStat.Stat(image.convert("L"))
            return {
                "status": "UNVERIFIED",
                "advisory": True,
                "reason": "opencv_unavailable_luminance_only",
                "document_type": req.document_type,
                "side": req.side,
                "resolution": f"{w}x{h}",
                "clarity_score": None,
                "brightness_score": round(stat.mean[0], 2),
                "confidence_score": None,
                "compliance_ready": False,
                "verification_mode": "PIL luminance statistics only",
                "officer_note": "Only luminance statistics were computed. Manual review is required.",
                "processed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            }
        except Exception:
            raise HTTPException(status_code=400, detail="Image could not be decoded")

    return {
        "status": "UNVERIFIED",
        "advisory": True,
        "reason": "image_engine_unavailable",
        "document_type": req.document_type,
        "side": req.side,
        "compliance_ready": False,
        "verification_mode": "unavailable",
        "officer_note": "No image-analysis engine is installed. Manual review is required.",
        "processed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }


@app.post("/api/kyc/verify-selfie")
def verify_selfie_vision(
    req: SelfieVerifyRequest,
    _: None = Depends(require_service_key),
):
    """Advisory face-presence detection. Liveness is never asserted."""
    image_bytes = image_bytes_from_request(req.image_base64)

    if not OPENCV_AVAILABLE:
        return {
            "status": "UNVERIFIED",
            "advisory": True,
            "reason": "image_engine_unavailable",
            "face_detected": False,
            "faces_count": 0,
            "liveness_check": "NOT_PERFORMED",
            "confidence_score": None,
            "compliance_ready": False,
            "verification_mode": "unavailable",
            "officer_note": "No image-analysis engine is installed. Manual review is required.",
            "processed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        }

    img = decode_image_or_none(image_bytes)
    if img is None:
        raise HTTPException(status_code=400, detail="Image could not be decoded")

    h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)

    lap_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    clarity_score = min(99, max(50, int((lap_var / 200.0) * 100)))
    mean_brightness = float(np.mean(gray))

    faces = []
    if face_cascade is not None:
        faces = face_cascade.detectMultiScale(
            gray,
            scaleFactor=1.1,
            minNeighbors=3,
            minSize=(int(w * 0.15), int(h * 0.15)),
        )

    face_detected = len(faces) > 0
    faces_count = len(faces)
    centering_status = "Not evaluated"
    coverage_status = "Not evaluated"

    if face_detected:
        largest_face = max(faces, key=lambda f: f[2] * f[3])
        fx, fy, fw, fh = largest_face
        face_cx = fx + fw / 2.0
        face_cy = fy + fh / 2.0
        offset_x = abs(face_cx - w / 2.0) / float(w)
        offset_y = abs(face_cy - h / 2.0) / float(h)

        centering_status = "Slightly Off-Center" if (offset_x > 0.25 or offset_y > 0.25) else "Centered"
        area_ratio = (fw * fh) / float(w * h)
        if area_ratio < 0.08:
            coverage_status = "Move Closer to Camera"
        elif area_ratio > 0.70:
            coverage_status = "Move Slightly Back"
        else:
            coverage_status = "Optimal Framing"

    return {
        "status": "MANUAL_REVIEW_REQUIRED",
        "advisory": True,
        "reason": "face_detection_only_no_liveness",
        "face_detected": face_detected,
        "faces_count": faces_count,
        "centering": centering_status,
        "distance": coverage_status,
        "resolution": f"{w}x{h}",
        "clarity_score": clarity_score,
        "lighting": "Acceptable" if 60 <= mean_brightness <= 210 else "Suboptimal",
        "liveness_check": "NOT_PERFORMED",
        "confidence_score": None,
        "compliance_ready": False,
        "verification_mode": "OpenCV face-presence heuristics",
        "officer_note": "Face presence heuristics only; liveness and identity matching were not performed. Manual review is required.",
        "processed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }


# ----------------- Financial Analysis -----------------

@app.post("/api/finance/verify-receipt")
def verify_deposit_receipt(
    req: ReceiptVerifyRequest,
    _: None = Depends(require_service_key),
):
    """Advisory receipt image-quality metrics. Never authenticates a payment."""
    image_bytes = image_bytes_from_request(req.image_base64)

    base = {
        "advisory": True,
        "payment_rail": req.payment_rail,
        "currency": req.currency,
        "expected_amount": req.expected_amount,
        "transaction_ref": req.transaction_ref,
        "recommendation": "MANUAL_REVIEW_REQUIRED",
        "processed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }

    if not OPENCV_AVAILABLE:
        return {
            **base,
            "status": "UNVERIFIED",
            "reason": "image_engine_unavailable",
            "resolution": None,
            "clarity_score": None,
            "brightness_score": None,
            "text_density_score": None,
            "tampering_risk": None,
            "confidence_score": None,
        }

    img = decode_image_or_none(image_bytes)
    if img is None:
        return {
            **base,
            "status": "UNVERIFIED",
            "reason": "image_decode_failed",
            "resolution": None,
            "clarity_score": None,
            "brightness_score": None,
            "text_density_score": None,
            "tampering_risk": None,
            "confidence_score": None,
        }

    h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)

    lap_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    clarity_score = min(99, max(30, int((lap_var / 180.0) * 100)))

    mean_b = float(np.mean(gray))
    brightness_score = min(98, max(40, int(100 - abs(140 - mean_b) * 0.45)))

    _, thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    text_density = float(np.sum(thresh > 0) / thresh.size)
    text_density_score = min(99, int(text_density * 400))

    if clarity_score < 40:
        tampering_risk = "ELEVATED_BLUR"
    elif text_density_score < 15:
        tampering_risk = "LOW_TEXT_CONTENT"
    else:
        tampering_risk = "LOW"

    confidence_score = int((clarity_score * 0.4) + (brightness_score * 0.3) + (text_density_score * 0.3))
    confidence_score = min(98, max(50, confidence_score))

    return {
        **base,
        "status": "MANUAL_REVIEW_REQUIRED",
        "reason": "heuristic_image_quality_only",
        "resolution": f"{w}x{h}",
        "clarity_score": clarity_score,
        "brightness_score": brightness_score,
        "text_density_score": text_density_score,
        "tampering_risk": tampering_risk,
        "confidence_score": confidence_score,
    }


@app.post("/api/finance/reconcile-ledger")
def reconcile_platform_ledger(
    req: LedgerReconcileRequest,
    _: None = Depends(require_service_key),
):
    """Arithmetic reconciliation of supplied totals. Performs no banking access."""
    net_inflow = req.total_deposits - req.total_withdrawals
    expected_custody = net_inflow - req.platform_fee_reserve_usd
    variance = round(abs(req.wallets_aggregate_usd - expected_custody), 4)
    is_balanced = variance <= 1.0

    return {
        "status": "BALANCED" if is_balanced else "DISCREPANCY_FLAGGED",
        "method": "arithmetic_reconciliation_of_supplied_totals",
        "net_inflow": round(net_inflow, 2),
        "expected_custody_usd": round(expected_custody, 2),
        "actual_wallets_aggregate_usd": round(req.wallets_aggregate_usd, 2),
        "platform_fee_reserve_usd": round(req.platform_fee_reserve_usd, 2),
        "variance_usd": variance,
        "audit_passed": is_balanced,
        "reconciled_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }


@app.post("/summarize-ticket")
def summarize_ticket(
    req: TicketSummaryRequest,
    _: None = Depends(require_service_key),
):
    """Heuristic extractive summary of support ticket text."""
    messages = req.messages or []
    count = len(messages)
    texts = [str(m.get("text", ""))[:2000] for m in messages if isinstance(m, dict)]
    first_txt = texts[0] if texts else ""
    last_txt = texts[-1] if texts else ""
    combined = " ".join(texts).lower()

    urgency = "HIGH" if any(w in combined for w in ["urgent", "locked", "fraud", "missing", "failed", "stuck"]) else "NORMAL"
    summary = (
        f"Ticket '{req.subject[:120]}' ({count} messages, heuristic priority: {urgency}). "
        f"Opening: '{first_txt[:110]}'. Latest: '{last_txt[:110]}'."
    )
    return {
        "summary": summary,
        "urgency": urgency,
        "key_points": [
            f"Messages analyzed: {count}",
            f"Detected urgency: {urgency}",
            f"Latest context: {last_txt[:90] or 'N/A'}",
        ],
        "advisory": True,
    }


if __name__ == "__main__":
    import uvicorn

    host = os.environ.get("PYTHON_ENGINE_HOST", "127.0.0.1")
    port = int(os.environ.get("PYTHON_ENGINE_PORT", "8000"))
    uvicorn.run("main:app", host=host, port=port, reload=False)
