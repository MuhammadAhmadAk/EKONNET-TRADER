import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { AUTH_ADMIN_COOKIE_NAME, verifyAuthToken } from "@/lib/jwt";
import { createAuditLog } from "@/lib/dbService";
import { getClientMeta } from "@/lib/requestMeta";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const cookieStore = cookies();
    const token = cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value;

    if (token) {
      const payload = await verifyAuthToken(token);
      if (payload) {
        const meta = getClientMeta(request);
        await createAuditLog({
          userId: payload.userId,
          userName: payload.username,
          role: payload.role,
          actionType: "LOGIN",
          description: `Admin explicitly logged out from management gate.`,
          ipAddress: meta.ip,
          location: `Verified Sovereign Node · ${meta.country}`,
          status: "SUCCESS"
        });
      }
    }

    const response = NextResponse.json({
      success: true,
      message: "Admin session cleared successfully"
    });

    // Clear dedicated admin cookie
    response.cookies.set({
      name: AUTH_ADMIN_COOKIE_NAME,
      value: "",
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 0
    });

    return response;

  } catch (error) {
    console.error("Admin Logout API error:", error);
    return NextResponse.json({ error: "Failed to log out admin session" }, { status: 500 });
  }
}
