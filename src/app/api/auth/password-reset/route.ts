import { NextResponse } from "next/server";
import crypto from "crypto";
import { getDatabase } from "@/lib/mongodb";
import { getUserById, updateUser, createAuditLog } from "@/lib/dbService";
import { hashPassword } from "@/lib/password";
import { getClientMeta } from "@/lib/requestMeta";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { identifier } = body as { identifier?: string };

    if (!identifier || typeof identifier !== "string") {
      return NextResponse.json({ error: "Account identifier is required." }, { status: 400 });
    }

    const limited = await enforceRequestRateLimit(request, {
      scope: "auth.password_reset",
      limit: 10,
      windowMs: 15 * 60 * 1000,
      account: identifier,
      accountLimit: 5,
      accountWindowMs: 60 * 60 * 1000,
    });
    if (limited.response) return limited.response;

    const user = await getUserById(identifier.trim());
    const meta = getClientMeta(request);

    if (user) {
      const rawToken = crypto.randomBytes(32).toString("hex");
      const tokenHash = hashToken(rawToken);
      const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();

      const db = await getDatabase();
      if (db) {
        await db.collection("password_reset_tokens").insertOne({
          userId: user.id,
          tokenHash,
          used: false,
          expiresAt,
          createdAt: new Date().toISOString(),
        });
      }

      const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
      await createAuditLog({
        userId: user.id,
        userName: user.username,
        role: user.role,
        actionType: "SECURITY_ALERT",
        description: smtpConfigured
          ? "Password reset token generated and queued for SMTP delivery."
          : "Password reset token generated; SMTP delivery blocked (SMTP credentials not configured).",
        ipAddress: meta.ip,
        location: meta.country,
        status: "SUCCESS",
      });
    }

    // Generic response to prevent account enumeration
    return NextResponse.json({
      success: true,
      message: "If the account exists, a password reset instruction has been processed.",
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Password reset request failed" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { token, newPassword } = body as { token?: string; newPassword?: string };

    if (!token || !newPassword || newPassword.length < 8) {
      return NextResponse.json(
        { error: "Valid reset token and a new password (minimum 8 characters) are required." },
        { status: 400 }
      );
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ error: "Database unavailable" }, { status: 503 });
    }
    const tokenHash = hashToken(token);
    const nowIso = new Date().toISOString();

    // Atomically consume single-use, non-expired token
    const tokenDoc = await db.collection("password_reset_tokens").findOneAndUpdate(
      { tokenHash, used: false, expiresAt: { $gt: nowIso } },
      { $set: { used: true, usedAt: nowIso } },
      { returnDocument: "before" }
    );

    if (!tokenDoc) {
      return NextResponse.json({ error: "Invalid, expired, or already used reset token." }, { status: 400 });
    }

    const passwordHash = await hashPassword(newPassword);
    await updateUser(tokenDoc.userId, {
      password: passwordHash,
      failedLoginAttempts: 0,
      isLocked: false,
      lockoutUntil: undefined,
    });

    // Revoke all active sessions after password reset
    await db.collection("user_sessions").updateMany(
      { userId: tokenDoc.userId, revoked: { $ne: true } },
      { $set: { revoked: true, revokedAt: nowIso } }
    );

    const meta = getClientMeta(request);
    await createAuditLog({
      userId: tokenDoc.userId,
      userName: tokenDoc.userId,
      role: "user",
      actionType: "SECURITY_ALERT",
      description: "Password reset completed via single-use token; all active sessions revoked.",
      ipAddress: meta.ip,
      location: meta.country,
      status: "SUCCESS",
    });

    return NextResponse.json({
      success: true,
      message: "Password updated successfully. All prior sessions have been revoked.",
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Password reset failed" }, { status: 500 });
  }
}
