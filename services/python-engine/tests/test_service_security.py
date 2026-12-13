import os
import sys
import unittest
from pathlib import Path

# Keep the request-size limits small so the test suite never needs large payloads.
os.environ.setdefault("MAX_REQUEST_BYTES", "4096")
os.environ.setdefault("MAX_IMAGE_BYTES", "2048")

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402

import main  # noqa: E402

client = TestClient(main.app)

SECRET = "test-python-service-secret-0123456789abcdef"
HEADERS = {main.SERVICE_KEY_HEADER: SECRET}
# 1x1 transparent PNG; decodable by OpenCV/Pillow when those extras are installed.
TINY_IMAGE = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8"
    "/x8AAusB9Wl2nWQAAAAASUVORK5CYII="
)
ADVISORY_STATUSES = {"UNVERIFIED", "MANUAL_REVIEW_REQUIRED"}


class ServiceSecurityTests(unittest.TestCase):
    def setUp(self):
        os.environ["PYTHON_SERVICE_SECRET"] = SECRET

    def tearDown(self):
        os.environ["PYTHON_SERVICE_SECRET"] = SECRET

    def assert_unauthorized(self, path, payload):
        response = client.post(path, json=payload)
        self.assertEqual(response.status_code, 401, path)

        response = client.post(path, json=payload, headers={main.SERVICE_KEY_HEADER: "wrong-key"})
        self.assertEqual(response.status_code, 401, path)

    def test_health_is_minimal(self):
        response = client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})

    def test_api_docs_are_disabled_by_default(self):
        self.assertEqual(client.get("/docs").status_code, 404)
        self.assertEqual(client.get("/openapi.json").status_code, 404)

    def test_unconfigured_secret_fails_closed_with_503(self):
        del os.environ["PYTHON_SERVICE_SECRET"]
        for path, payload in [
            ("/api/finance/verify-receipt", {"image_base64": TINY_IMAGE}),
            ("/api/kyc/verify-document", {"image_base64": TINY_IMAGE}),
            ("/api/kyc/verify-selfie", {"image_base64": TINY_IMAGE}),
            ("/summarize-ticket", {"subject": "x", "messages": []}),
        ]:
            response = client.post(path, json=payload, headers=HEADERS)
            self.assertEqual(response.status_code, 503, path)

    def test_short_configured_secret_is_rejected(self):
        os.environ["PYTHON_SERVICE_SECRET"] = "short-secret"
        response = client.post(
            "/api/finance/verify-receipt",
            json={"image_base64": TINY_IMAGE},
            headers={main.SERVICE_KEY_HEADER: "short-secret"},
        )
        self.assertEqual(response.status_code, 503)

    def test_ai_summary_endpoint_requires_service_key(self):
        self.assert_unauthorized(
            "/api/ai/summarize-ticket",
            {"subject": "ticket", "messages": [{"text": "hello"}]},
        )

    def test_cors_allowlist_rejects_wildcards(self):
        self.assertEqual(
            main.resolve_allowed_origins(
                " https://app.example, *,https://admin.example , "
            ),
            ["https://app.example", "https://admin.example"],
        )
        self.assertEqual(main.resolve_allowed_origins("*"), [])
        self.assertEqual(main.resolve_allowed_origins(""), [])

    def test_receipt_endpoint_requires_service_key(self):
        self.assert_unauthorized("/api/finance/verify-receipt", {"image_base64": TINY_IMAGE})

    def test_document_and_selfie_endpoints_require_service_key(self):
        self.assert_unauthorized("/api/kyc/verify-document", {"image_base64": TINY_IMAGE})
        self.assert_unauthorized("/api/kyc/verify-selfie", {"image_base64": TINY_IMAGE})

    def test_reconcile_requires_service_key(self):
        payload = {
            "total_deposits": 100,
            "total_withdrawals": 40,
            "total_trades_volume": 0,
            "wallets_aggregate_usd": 60,
            "platform_fee_reserve_usd": 0,
        }
        self.assert_unauthorized("/api/finance/reconcile-ledger", payload)

    def test_receipt_never_claims_auto_approval_or_pass(self):
        response = client.post(
            "/api/finance/verify-receipt",
            json={"image_base64": TINY_IMAGE, "payment_rail": "Direct Wire"},
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertIn(body["status"], ADVISORY_STATUSES)
        self.assertNotEqual(body["status"], "PASS")
        self.assertEqual(body["recommendation"], "MANUAL_REVIEW_REQUIRED")
        self.assertTrue(body["advisory"])
        self.assertNotIn("AUTO_APPROVE_ELIGIBLE", str(body))

    def test_document_analysis_is_advisory_only(self):
        response = client.post(
            "/api/kyc/verify-document",
            json={"image_base64": TINY_IMAGE, "document_type": "passport"},
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertIn(body["status"], ADVISORY_STATUSES)
        self.assertNotEqual(body["status"], "PASS")
        self.assertFalse(body["compliance_ready"])
        self.assertTrue(body["advisory"])

    def test_selfie_never_claims_liveness(self):
        response = client.post(
            "/api/kyc/verify-selfie",
            json={"image_base64": TINY_IMAGE},
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertIn(body["status"], ADVISORY_STATUSES)
        self.assertNotEqual(body["status"], "PASS")
        self.assertEqual(body["liveness_check"], "NOT_PERFORMED")
        self.assertFalse(body["compliance_ready"])

    def test_invalid_base64_is_rejected_without_echoing_input(self):
        response = client.post(
            "/api/finance/verify-receipt",
            json={"image_base64": "!!!not-base64!!!"},
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 400)
        self.assertNotIn("!!!not-base64!!!", response.text)

    def test_oversized_declared_body_is_rejected(self):
        response = client.post(
            "/api/finance/verify-receipt",
            content=b"x" * (main.MAX_REQUEST_BYTES + 1),
            headers={**HEADERS, "Content-Type": "application/json"},
        )
        self.assertEqual(response.status_code, 413)

    def test_cors_is_not_wildcarded_by_default(self):
        response = client.get("/health", headers={"Origin": "https://evil.example"})
        self.assertNotIn("access-control-allow-origin", response.headers)

    def test_reconcile_is_arithmetic_only(self):
        response = client.post(
            "/api/finance/reconcile-ledger",
            json={
                "total_deposits": 1000,
                "total_withdrawals": 250,
                "total_trades_volume": 500,
                "wallets_aggregate_usd": 740,
                "platform_fee_reserve_usd": 10,
            },
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["status"], "BALANCED")
        self.assertEqual(body["method"], "arithmetic_reconciliation_of_supplied_totals")
        self.assertTrue(body["audit_passed"])


if __name__ == "__main__":
    unittest.main()
