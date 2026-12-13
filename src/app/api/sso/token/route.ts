import { NextRequest, NextResponse } from "next/server";
import { getDatabase } from "@/lib/mongodb";
import { signSsoToken, SsoConfigError, SSO_TOKEN_TTL_SECONDS } from "@/lib/ssoJwt";
import {
  resolveSsoClientRedirectUri,
  SsoClientConfigError,
  SsoClientRejectedError,
} from "@/lib/ssoClients";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const code = String(body.code || "").trim();
    const clientId = String(body.clientId || "").trim();
    const suppliedRedirectUri = String(body.redirectUri || "").trim();

    const limited = await enforceRequestRateLimit(req, {
      scope: "sso.token",
      limit: 30,
      windowMs: 60 * 1000,
      account: clientId || null,
      accountLimit: 10,
      accountWindowMs: 60 * 1000,
    });
    if (limited.response) return limited.response;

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

    // Atomic one-time redemption: concurrent exchanges cannot both receive a token.
    const record = await db.collection("sso_codes").findOneAndDelete({ code, clientId });
    if (!record) {
      return NextResponse.json({ success: false, error: "Invalid or expired SSO code" }, { status: 401 });
    }

    if (new Date(record.expiresAt).getTime() < Date.now()) {
      return NextResponse.json({ success: false, error: "SSO code expired" }, { status: 401 });
    }

    if (suppliedRedirectUri && suppliedRedirectUri !== record.redirectUri) {
      return NextResponse.json({ success: false, error: "Redirect URI mismatch" }, { status: 401 });
    }

    try {
      resolveSsoClientRedirectUri(clientId, String(record.redirectUri || ""));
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
          { status: 401 }
        );
      }
      throw error;
    }

    const ssoToken = await signSsoToken({
      userId: record.userId,
      email: record.email,
      role: record.role,
      clientId,
    });

    return NextResponse.json({
      success: true,
      access_token: ssoToken,
      token_type: "Bearer",
      expires_in: SSO_TOKEN_TTL_SECONDS,
      user: {
        userId: record.userId,
        email: record.email,
        role: record.role,
      },
    });
  } catch (error) {
    if (error instanceof SsoConfigError) {
      return NextResponse.json(
        { success: false, error: "SSO token signing is not configured" },
        { status: 503 }
      );
    }
    console.error("POST /api/sso/token error:", error);
    return NextResponse.json({ success: false, error: "SSO token exchange failed" }, { status: 500 });
  }
}
