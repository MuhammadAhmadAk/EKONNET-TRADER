import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifyAuthToken, AUTH_ADMIN_COOKIE_NAME, AUTH_COOKIE_NAME } from "@/lib/jwt";

export const dynamic = "force-dynamic";

const PYTHON_ENGINE_URL = process.env.PYTHON_ENGINE_URL || "http://127.0.0.1:8000";

function buildLocalFallbackSummary(subject: string, messages: Array<{ sender?: string; text?: string }>) {
  const count = messages.length;
  const firstText = messages[0]?.text || "";
  const lastText = messages[count - 1]?.text || "";
  return {
    summary: `Ticket "${subject}" has ${count} message(s). Initial inquiry: "${firstText.slice(0, 120)}${firstText.length > 120 ? "..." : ""}". Latest update: "${lastText.slice(0, 120)}${lastText.length > 120 ? "..." : ""}".`,
    key_points: [
      `Total messages: ${count}`,
      `Subject: ${subject}`,
      lastText ? `Latest context: ${lastText.slice(0, 90)}` : "Awaiting staff response",
    ],
    engine: "local-fallback",
  };
}

export async function POST(req: NextRequest) {
  try {
    const cookieStore = cookies();
    const token =
      cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value ||
      cookieStore.get(AUTH_COOKIE_NAME)?.value;

    if (!token) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const payload = await verifyAuthToken(token);
    if (
      !payload ||
      (payload.role !== "master_admin" && payload.role !== "management" && payload.role !== "staff")
    ) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }

    const body = await req.json();
    const subject = String(body.subject || "Support Ticket").trim();
    const messages = Array.isArray(body.messages) ? body.messages : [];

    try {
      const pyRes = await fetch(`${PYTHON_ENGINE_URL}/summarize-ticket`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject, messages }),
        signal: AbortSignal.timeout(4000),
      });
      if (pyRes.ok) {
        const pyJson = await pyRes.json();
        return NextResponse.json({ success: true, data: { ...pyJson, engine: "python-fastapi" } });
      }
    } catch {
      // Fallback if Python microservice is busy or unreachable
    }

    return NextResponse.json({
      success: true,
      data: buildLocalFallbackSummary(subject, messages),
    });
  } catch (error) {
    console.error("POST /api/admin/tickets/summarize error:", error);
    return NextResponse.json({ success: false, error: "Failed to summarize ticket" }, { status: 500 });
  }
}
