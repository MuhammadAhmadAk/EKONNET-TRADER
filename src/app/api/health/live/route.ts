import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Liveness only: proves the Node process can serve requests. It deliberately
 * performs no dependency checks so a downstream outage cannot kill the pod.
 */
export async function GET() {
  return NextResponse.json(
    {
      status: "ok",
      check: "liveness",
      service: "ekonnet-trader",
      timestamp: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
