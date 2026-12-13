import { NextRequest, NextResponse } from "next/server";
import { getDatabase } from "@/lib/mongodb";
import { scanContent } from "@/lib/moderation";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const name = String(body.name || "").trim();
    const email = String(body.email || "").trim();
    const subject = String(body.subject || "").trim();
    const message = String(body.message || "").trim();

    const limited = await enforceRequestRateLimit(req, {
      scope: "contact.submit",
      limit: 20,
      windowMs: 60 * 60 * 1000,
      account: email || null,
      accountLimit: 5,
      accountWindowMs: 60 * 60 * 1000,
    });
    if (limited.response) return limited.response;

    if (!name || !email || !message) {
      return NextResponse.json({ success: false, error: "Name, email, and message are required" }, { status: 400 });
    }

    const mod = scanContent(`${subject} ${message}`);
    if (mod.blocked) {
      return NextResponse.json(
        { success: false, error: "Message contains prohibited language and was blocked by moderation." },
        { status: 400 }
      );
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const now = new Date().toISOString();
    const doc = { name, email, subject: subject || "General Inquiry", message, status: "NEW", createdAt: now };
    const res = await db.collection("contact_submissions").insertOne(doc);

    await db.collection("audit_logs").insertOne({
      actorId: email,
      actorRole: "public",
      action: "CONTACT_FORM_SUBMITTED",
      details: `Contact inquiry: ${doc.subject}`,
      timestamp: now,
    });

    return NextResponse.json({ success: true, id: res.insertedId.toString(), message: "Inquiry submitted." });
  } catch (error) {
    console.error("POST /api/contact error:", error);
    return NextResponse.json({ success: false, error: "Failed to submit contact form" }, { status: 500 });
  }
}
