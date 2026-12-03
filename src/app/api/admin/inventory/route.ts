import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_ADMIN_COOKIE_NAME, AUTH_COOKIE_NAME } from "@/lib/jwt";
import { getPlatformInventory, recordInventoryMovement } from "@/lib/finance/inventoryService";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const cookieStore = cookies();
    const token =
      cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value ||
      cookieStore.get(AUTH_COOKIE_NAME)?.value;
    if (!token) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const payload = await verifyAuthToken(token);
    if (!payload || !["master_admin", "management", "staff"].includes(payload.role || "")) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }

    const inventory = await getPlatformInventory();
    const db = await getDatabase();
    const movements = db
      ? await db.collection("inventory_movements").find({}).sort({ createdAt: -1 }).limit(30).toArray()
      : [];

    return NextResponse.json({ success: true, inventory, movements });
  } catch (error) {
    console.error("GET /api/admin/inventory error:", error);
    return NextResponse.json({ success: false, error: "Failed to load inventory" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const cookieStore = cookies();
    const token =
      cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value ||
      cookieStore.get(AUTH_COOKIE_NAME)?.value;
    if (!token) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const payload = await verifyAuthToken(token);
    if (!payload || !["master_admin", "management"].includes(payload.role || "")) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }

    const body = await req.json();
    const asset = String(body.asset || "").toUpperCase();
    const assetType = body.assetType === "forex" ? "forex" : "crypto";
    const quantity = Number(body.quantity);
    const movementType = body.movementType === "EXTERNAL_PURCHASE" ? "EXTERNAL_PURCHASE" : "INITIAL_ALLOCATION";

    if (!asset || !Number.isFinite(quantity) || quantity <= 0) {
      return NextResponse.json({ success: false, error: "Valid asset and positive quantity required" }, { status: 400 });
    }

    const ref = `INV-${Date.now().toString().slice(-8)}`;
    await recordInventoryMovement({
      asset,
      assetType,
      movementType,
      quantity,
      referenceId: ref,
      actorId: payload.userId,
    });

    return NextResponse.json({ success: true, referenceId: ref, asset, quantity, movementType });
  } catch (error) {
    console.error("POST /api/admin/inventory error:", error);
    return NextResponse.json({ success: false, error: "Failed to update inventory" }, { status: 500 });
  }
}
