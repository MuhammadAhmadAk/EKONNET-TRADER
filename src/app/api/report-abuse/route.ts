import { NextRequest, NextResponse } from "next/server";
import { getDatabase } from "@/lib/mongodb";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const limited = await enforceRequestRateLimit(req, {
      scope: "public.report_abuse",
      limit: 5,
      windowMs: 10 * 60_000,
    });
    if (limited.response) return limited.response;

    const body = await req.json();
    const reporterEmail = String(body.reporterEmail || "").trim();
    const targetAccount = String(body.targetAccount || "").trim();
    const category = String(body.category || "abuse").trim();
    const description = String(body.description || "").trim();
    const evidenceFileName = body.evidenceFileName ? String(body.evidenceFileName).trim() : null;

    if (!reporterEmail || !description) {
      return NextResponse.json(
        { success: false, error: "Reporter email and description are required" },
        { status: 400 }
      );
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const doc = {
      reporterEmail,
      targetAccount: targetAccount || "N/A",
      category,
      description,
      evidenceFileName,
      status: "open",
      createdAt: new Date().toISOString(),
    };

    const res = await db.collection("abuse_reports").insertOne(doc);

    await db.collection("audit_logs").insertOne({
      actorId: reporterEmail,
      actorRole: "public",
      action: "ABUSE_REPORT_SUBMITTED",
      details: `Category: ${category}, Target: ${targetAccount || "N/A"}`,
      timestamp: doc.createdAt,
    });

    return NextResponse.json({
      success: true,
      reportId: res.insertedId.toString(),
      message: "Abuse report submitted and logged for management review.",
    });
  } catch (error) {
    console.error("POST /api/report-abuse error:", error);
    return NextResponse.json({ success: false, error: "Failed to submit report" }, { status: 500 });
  }
}
