import { NextResponse } from "next/server";
import { getDatabase } from "@/lib/mongodb";
import { evaluateHealth, MongoHealthStatus, PythonHealthStatus } from "@/lib/healthCheck";

export const dynamic = "force-dynamic";

async function checkMongo(): Promise<MongoHealthStatus> {
  try {
    const db = await getDatabase();
    if (!db) return "disconnected";
    await db.command({ ping: 1 });
    return "connected";
  } catch {
    return "error";
  }
}

async function checkPython(): Promise<PythonHealthStatus> {
  try {
    const pyUrl = process.env.PYTHON_ENGINE_URL || "http://127.0.0.1:8000";
    const res = await fetch(`${pyUrl}/health`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return "offline";
    const payload = await res.json().catch(() => null);
    return payload?.status === "ok" ? "online" : "offline";
  } catch {
    return "offline";
  }
}

export async function GET() {
  const result = await evaluateHealth({ checkMongo, checkPython });
  return NextResponse.json(
    { ...result.body, check: "readiness" },
    { status: result.httpStatus, headers: { "Cache-Control": "no-store" } }
  );
}
