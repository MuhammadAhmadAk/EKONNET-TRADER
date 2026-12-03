import { getDatabase } from "@/lib/mongodb";

export interface InventoryRecord {
  asset: string;
  assetType: "crypto" | "forex";
  totalOwned: number;
  available: number;
  reserved: number;
  updatedAt: string;
}

export function roundAsset(val: number, asset: string): number {
  const isCrypto = ["BTC", "ETH", "XRP", "BCH", "USDT"].includes(asset.toUpperCase());
  const factor = isCrypto ? 1e8 : 100;
  return Math.round(val * factor) / factor;
}

export async function getPlatformInventory(): Promise<InventoryRecord[]> {
  const db = await getDatabase();
  if (!db) return [];
  const rows = await db.collection("platform_inventory").find({}).toArray();
  return rows.map((r: any) => ({
    asset: r.asset,
    assetType: r.assetType || "crypto",
    totalOwned: Number(r.totalOwned || 0),
    available: Number(r.available || 0),
    reserved: Number(r.reserved || 0),
    updatedAt: r.updatedAt || new Date().toISOString(),
  }));
}

export async function recordInventoryMovement(params: {
  asset: string;
  assetType: "crypto" | "forex";
  movementType:
    | "INITIAL_ALLOCATION"
    | "EXTERNAL_PURCHASE"
    | "USER_BUY"
    | "USER_SELL"
    | "INVENTORY_RESERVATION"
    | "INVENTORY_RELEASE"
    | "RECONCILIATION_ADJUSTMENT";
  quantity: number;
  referenceId: string;
  actorId: string;
}) {
  const db = await getDatabase();
  if (!db) throw new Error("Database unavailable");

  const asset = params.asset.toUpperCase();
  const qty = roundAsset(params.quantity, asset);
  const now = new Date().toISOString();

  await db.collection("inventory_movements").insertOne({
    asset,
    assetType: params.assetType,
    movementType: params.movementType,
    quantity: qty,
    referenceId: params.referenceId,
    actorId: params.actorId,
    createdAt: now,
  });

  if (
    params.movementType === "INITIAL_ALLOCATION" ||
    params.movementType === "EXTERNAL_PURCHASE" ||
    params.movementType === "USER_SELL"
  ) {
    await db.collection("platform_inventory").updateOne(
      { asset },
      {
        $inc: { totalOwned: qty, available: qty },
        $set: { asset, assetType: params.assetType, updatedAt: now },
      },
      { upsert: true }
    );
  } else if (params.movementType === "USER_BUY") {
    await db.collection("platform_inventory").updateOne(
      { asset, available: { $gte: qty } },
      {
        $inc: { totalOwned: -qty, available: -qty },
        $set: { updatedAt: now },
      }
    );
  }
}
