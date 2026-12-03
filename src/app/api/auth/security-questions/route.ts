import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import crypto from "crypto";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_COOKIE_NAME } from "@/lib/jwt";

export const dynamic = "force-dynamic";

function hashAnswer(answer: string, salt: string): string {
  return crypto
    .createHash("sha256")
    .update(`${salt}:${answer.trim().toLowerCase()}`)
    .digest("hex");
}

export async function POST(req: NextRequest) {
  try {
    const token = cookies().get(AUTH_COOKIE_NAME)?.value;
    if (!token) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    const payload = await verifyAuthToken(token);
    if (!payload?.userId) return NextResponse.json({ success: false, error: "Invalid session" }, { status: 401 });

    const body = await req.json();
    const items = Array.isArray(body.questions) ? body.questions : [];
    if (items.length < 3 || items.length > 5) {
      return NextResponse.json(
        { success: false, error: "Please configure between 3 and 5 security questions." },
        { status: 400 }
      );
    }

    const hashedQuestions = items.map((q: { question: string; answer: string }) => {
      const salt = crypto.randomBytes(16).toString("hex");
      return {
        question: String(q.question || "").trim(),
        salt,
        answerHash: hashAnswer(String(q.answer || ""), salt),
      };
    });

    const db = await getDatabase();
    if (!db) return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });

    const now = new Date().toISOString();
    await db.collection("users").updateOne(
      { id: payload.userId },
      { $set: { securityQuestions: hashedQuestions, updatedAt: now } }
    );

    await db.collection("audit_logs").insertOne({
      actorId: payload.userId,
      actorRole: payload.role || "user",
      action: "SECURITY_QUESTIONS_UPDATED",
      details: `Configured ${hashedQuestions.length} hashed security questions`,
      timestamp: now,
    });

    return NextResponse.json({ success: true, count: hashedQuestions.length });
  } catch (error) {
    console.error("POST /api/auth/security-questions error:", error);
    return NextResponse.json({ success: false, error: "Failed to save security questions" }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const token = cookies().get(AUTH_COOKIE_NAME)?.value;
    if (!token) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    const payload = await verifyAuthToken(token);
    if (!payload?.userId) return NextResponse.json({ success: false, error: "Invalid session" }, { status: 401 });

    const body = await req.json();
    const index = Number(body.index ?? 0);
    const answer = String(body.answer || "");

    const db = await getDatabase();
    if (!db) return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });

    const user = await db.collection("users").findOne({ id: payload.userId });
    const questions = Array.isArray(user?.securityQuestions) ? user.securityQuestions : [];
    const target = questions[index];
    if (!target) {
      return NextResponse.json({ success: false, error: "Security question not found" }, { status: 404 });
    }

    const candidateHash = hashAnswer(answer, target.salt);
    const verified = candidateHash === target.answerHash;

    await db.collection("audit_logs").insertOne({
      actorId: payload.userId,
      actorRole: payload.role || "user",
      action: verified ? "SECURITY_QUESTION_VERIFIED" : "SECURITY_QUESTION_FAILED",
      details: `Security question #${index + 1} verification ${verified ? "passed" : "failed"}`,
      timestamp: new Date().toISOString(),
    });

    if (!verified) {
      return NextResponse.json({ success: false, error: "Incorrect security answer" }, { status: 401 });
    }

    return NextResponse.json({ success: true, verified: true });
  } catch (error) {
    console.error("PUT /api/auth/security-questions error:", error);
    return NextResponse.json({ success: false, error: "Verification failed" }, { status: 500 });
  }
}
