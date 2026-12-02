import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import crypto from "crypto";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_ADMIN_COOKIE_NAME, AUTH_COOKIE_NAME } from "@/lib/jwt";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const cookieStore = cookies();
    const token =
      cookieStore.get(AUTH_COOKIE_NAME)?.value ||
      cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value;

    if (!token) {
      return NextResponse.json({ success: false, error: "Ekonnet login required" }, { status: 401 });
    }

    const payload = await verifyAuthToken(token);
    if (!payload || !payload.userId) {
      return NextResponse.json({ success: false, error: "Invalid session" }, { status: 401 });
    }

    const body = await req.json();
    const clientId = String(body.clientId || "").trim();
    const redirectUri = String(body.redirectUri || "").trim();

    if (!clientId || !redirectUri) {
      return NextResponse.json(
        { success: false, error: "clientId and redirectUri are required" },
        { status: 400 }
      );
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const code = crypto.randomBytes(24).toString("hex");
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();

    await db.collection("sso_codes").insertOne({
      code,
      clientId,
      redirectUri,
      userId: payload.userId,
      email: payload.email || null,
      role: payload.role || "user",
      expiresAt,
      createdAt: new Date().toISOString(),
    });

    const sep = redirectUri.includes("?") ? "&" : "?";
    return NextResponse.json({
      success: true,
      code,
      expiresAt,
      redirectUrl: `${redirectUri}${sep}code=${code}`,
    });
  } catch (error) {
    console.error("POST /api/sso/authorize error:", error);
    return NextResponse.json({ success: false, error: "SSO authorization failed" }, { status: 500 });
  }
}
