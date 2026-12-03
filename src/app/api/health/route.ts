import { NextResponse } from "next/server";
import { getDatabase } from "@/lib/mongodb";

export const dynamic = "force-dynamic";

export async function GET() {
  const startedAt = Date.now();
  let mongoStatus = "disconnected";
  let pythonStatus = "unreachable";

  try {
    const db = await getDatabase();
    if (db) {
      await db.command({ ping: 1 });
      mongoStatus = "connected";
    }
  } catch {
    mongoStatus = "error";
  }

  try {
    const pyUrl = process.env.PYTHON_ENGINE_URL || "http://127.0.0.1:8000";
    const res = await fetch(`${pyUrl}/docs`, { signal: AbortSignal.timeout(2000) });
    if (res.ok) pythonStatus = "online";
  } catch {
    pythonStatus = "offline";
  }

  return NextResponse.json({
    success: true,
    service: "ekonnet-trader",
    timestamp: new Date().toISOString(),
    latencyMs: Date.now() - startedAt,
    dependencies: {
      mongodb: mongoStatus,
      pythonEngine: pythonStatus,
    },
  });
}
