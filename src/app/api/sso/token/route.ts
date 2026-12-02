import { NextRequest, NextResponse } from "next/server";
import { getDatabase } from "@/lib/mongodb";
import { SignJWT } from "jose";

export const dynamic = "force-dynamic";

const SSO_SECRET = new TextEncoder().encode(
  process.env.JWT_SECRET || "ekonnet-enterprise-sso-fallback-secret-key-2026"
);

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const code = String(body.code || "").trim();
    const clientId = String(body.clientId || "").trim();

    if (!code || !clientId) {
      return NextResponse.json(
        { success: false, error: "code and clientId are required" },
        { status: 400 }
      );
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const record = await db.collection("sso_codes").findOne({ code, clientId });
    if (!record) {
      return NextResponse.json({ success: false, error: "Invalid or expired SSO code" }, { status: 401 });
    }

    // One-time use: delete immediately
    await db.collection("sso_codes").deleteOne({ _id: record._id });

    if (new Date(record.expiresAt).getTime() < Date.now()) {
      return NextResponse.json({ success: false, error: "SSO code expired" }, { status: 401 });
    }

    const ssoToken = await new SignJWT({
      sub: record.userId,
      email: record.email,
      role: record.role,
      aud: clientId,
      iss: "ekonnet.com",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("2h")
      .sign(SSO_SECRET);

    return NextResponse.json({
      success: true,
      access_token: ssoToken,
      token_type: "Bearer",
      expires_in: 7200,
      user: {
        userId: record.userId,
        email: record.email,
        role: record.role,
      },
    });
  } catch (error) {
    console.error("POST /api/sso/token error:", error);
    return NextResponse.json({ success: false, error: "SSO token exchange failed" }, { status: 500 });
  }
}
