import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import crypto from "crypto";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_ADMIN_COOKIE_NAME, AUTH_COOKIE_NAME } from "@/lib/jwt";
import {
  resolveSsoClientRedirectUri,
  SsoClientConfigError,
  SsoClientRejectedError,
} from "@/lib/ssoClients";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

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

    const limited = await enforceRequestRateLimit(req, {
      scope: "sso.authorize",
      limit: 20,
      windowMs: 60 * 1000,
      account: payload.userId,
      accountLimit: 10,
      accountWindowMs: 60 * 1000,
    });
    if (limited.response) return limited.response;

    if (!clientId || !redirectUri) {
      return NextResponse.json(
        { success: false, error: "clientId and redirectUri are required" },
        { status: 400 }
      );
    }

    let boundRedirectUri: string;
    try {
      boundRedirectUri = resolveSsoClientRedirectUri(clientId, redirectUri);
    } catch (error) {
      if (error instanceof SsoClientConfigError) {
        return NextResponse.json(
          { success: false, error: "SSO clients are not configured" },
          { status: 503 }
        );
      }
      if (error instanceof SsoClientRejectedError) {
        return NextResponse.json(
          { success: false, error: "Unregistered client or redirect URI" },
          { status: 400 }
        );
      }
      throw error;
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
      redirectUri: boundRedirectUri,
      userId: payload.userId,
      email: payload.email || null,
      role: payload.role || "user",
      expiresAt,
      createdAt: new Date().toISOString(),
    });

    const sep = boundRedirectUri.includes("?") ? "&" : "?";
    const response = NextResponse.json({
      success: true,
      code,
      expiresAt,
      redirectUrl: `${boundRedirectUri}${sep}code=${encodeURIComponent(code)}`,
    });
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) {
    console.error("POST /api/sso/authorize error:", error);
    return NextResponse.json({ success: false, error: "SSO authorization failed" }, { status: 500 });
  }
}
