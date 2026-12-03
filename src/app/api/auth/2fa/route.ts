import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import crypto from "crypto";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_COOKIE_NAME } from "@/lib/jwt";

export const dynamic = "force-dynamic";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function generateBase32Secret(length = 20): string {
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += BASE32_ALPHABET[bytes[i] % 32];
  }
  return out;
}

function base32ToBuffer(base32: string): Buffer {
  const clean = base32.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

function verifyTotp(secret: string, code: string): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  const key = base32ToBuffer(secret);
  const counter = Math.floor(Date.now() / 1000 / 30);

  for (let offset = -1; offset <= 1; offset++) {
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64BE(BigInt(counter + offset));
    const hmac = crypto.createHmac("sha1", key).update(buf).digest();
    const pos = hmac[hmac.length - 1] & 0x0f;
    const bin =
      ((hmac[pos] & 0x7f) << 24) |
      ((hmac[pos + 1] & 0xff) << 16) |
      ((hmac[pos + 2] & 0xff) << 8) |
      (hmac[pos + 3] & 0xff);
    const otp = String(bin % 1_000_000).padStart(6, "0");
    if (otp === code) return true;
  }
  return false;
}

export async function GET() {
  try {
    const token = cookies().get(AUTH_COOKIE_NAME)?.value;
    if (!token) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    const payload = await verifyAuthToken(token);
    if (!payload?.userId) return NextResponse.json({ success: false, error: "Invalid session" }, { status: 401 });

    const secret = generateBase32Secret(20);
    const label = encodeURIComponent(`Ekonnet:${payload.email || payload.userId}`);
    const otpauthUri = `otpauth://totp/${label}?secret=${secret}&issuer=Ekonnet&algorithm=SHA1&digits=6&period=30`;

    const db = await getDatabase();
    if (db) {
      await db.collection("users").updateOne(
        { id: payload.userId },
        { $set: { pendingTwoFactorSecret: secret, updatedAt: new Date().toISOString() } }
      );
    }

    return NextResponse.json({ success: true, otpauthUri, secret });
  } catch (error) {
    console.error("GET /api/auth/2fa error:", error);
    return NextResponse.json({ success: false, error: "Failed to initialize 2FA" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const token = cookies().get(AUTH_COOKIE_NAME)?.value;
    if (!token) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    const payload = await verifyAuthToken(token);
    if (!payload?.userId) return NextResponse.json({ success: false, error: "Invalid session" }, { status: 401 });

    const body = await req.json();
    const code = String(body.code || "").trim();

    const db = await getDatabase();
    if (!db) return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });

    const user = await db.collection("users").findOne({ id: payload.userId });
    const secret = user?.pendingTwoFactorSecret || user?.twoFactorSecret;
    if (!secret || !verifyTotp(secret, code)) {
      return NextResponse.json({ success: false, error: "Invalid 6-digit authenticator code" }, { status: 400 });
    }

    const recoveryCodes = Array.from({ length: 8 }, () =>
      crypto.randomBytes(4).toString("hex").toUpperCase()
    );
    const hashedRecoveryCodes = recoveryCodes.map((c) =>
      crypto.createHash("sha256").update(c).digest("hex")
    );

    const now = new Date().toISOString();
    await db.collection("users").updateOne(
      { id: payload.userId },
      {
        $set: {
          twoFactorEnabled: true,
          twoFactorSecret: secret,
          twoFactorRecoveryHashes: hashedRecoveryCodes,
          updatedAt: now,
        },
        $unset: { pendingTwoFactorSecret: "" },
      }
    );

    await db.collection("audit_logs").insertOne({
      actorId: payload.userId,
      actorRole: payload.role || "user",
      action: "2FA_ENABLED",
      details: "TOTP 2FA verified and enabled with 8 recovery codes",
      timestamp: now,
    });

    return NextResponse.json({
      success: true,
      message: "2FA enabled successfully. Save your recovery codes securely.",
      recoveryCodes,
    });
  } catch (error) {
    console.error("POST /api/auth/2fa error:", error);
    return NextResponse.json({ success: false, error: "Failed to verify 2FA" }, { status: 500 });
  }
}
