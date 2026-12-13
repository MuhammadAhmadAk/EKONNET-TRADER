import { NextResponse } from "next/server";
import { getSessionPayload, getAdminSessionPayload } from "@/lib/session";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const runtime = "nodejs";
export const maxDuration = 30; // 30 seconds max duration

export async function POST(request: Request) {
  const session = (await getSessionPayload()) || (await getAdminSessionPayload());
  if (!session) {
    return NextResponse.json(
      { error: "Unauthorized: An authenticated session is required to run document analysis." },
      { status: 401 }
    );
  }

  try {
    const limited = await enforceRequestRateLimit(request, {
      scope: "kyc.analyze",
      limit: 12,
      windowMs: 60_000,
      account: session.userId,
      accountLimit: 6,
      accountWindowMs: 60_000,
    });
    if (limited.response) return limited.response;

    const body = await request.json();
    const { mode = "document", image, documentType = "smart_cnic", side = "front" } = body;

    if (!image) {
      return NextResponse.json({ error: "Image data is required" }, { status: 400 });
    }

    const pythonEngineUrl = process.env.PYTHON_ENGINE_URL || "http://127.0.0.1:8000";
    const serviceSecret = (process.env.PYTHON_SERVICE_SECRET || "").trim();
    if (serviceSecret.length < 32) {
      return NextResponse.json(
        {
          success: false,
          status: "UNVERIFIED",
          advisory: true,
          error: "Document analysis is not configured.",
        },
        { status: 503 }
      );
    }

    const targetEndpoint = mode === "selfie" 
      ? `${pythonEngineUrl}/api/kyc/verify-selfie` 
      : `${pythonEngineUrl}/api/kyc/verify-document`;

    const payload = mode === "selfie"
      ? { image_base64: image }
      : { image_base64: image, document_type: documentType, side };

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);

      const pyResponse = await fetch(targetEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Ekonnet-Service-Key": serviceSecret,
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!pyResponse.ok) {
        return NextResponse.json(
          {
            success: false,
            status: "UNVERIFIED",
            advisory: true,
            reason: `engine_error_${pyResponse.status}`,
            error: "Document analysis is temporarily unavailable.",
          },
          { status: pyResponse.status === 400 || pyResponse.status === 413 ? 400 : 503 }
        );
      }

      const pyData = await pyResponse.json();
      return NextResponse.json({
        success: true,
        advisory: true,
        source: "python-cv-engine",
        data: pyData
      });
    } catch {
      return NextResponse.json(
        {
          success: false,
          status: "UNVERIFIED",
          advisory: true,
          reason: "engine_timeout_or_unreachable",
          error: "Document analysis is temporarily unavailable.",
        },
        { status: 503 }
      );
    }

  } catch (error: any) {
    return NextResponse.json({ error: error.message || "Failed to analyze image" }, { status: 500 });
  }
}
