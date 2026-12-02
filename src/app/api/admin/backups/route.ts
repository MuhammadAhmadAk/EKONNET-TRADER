import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import { requireAdminPermission } from "@/lib/permissionsServer";

export const dynamic = "force-dynamic";

const STATUS_FEED_PATH = "/var/backups/ekonnet_status_feed/status.json";

export async function GET() {
  const auth = await requireAdminPermission("security_audit", "view_audit_logs");
  if (!auth.ok) return auth.response;

  try {
    try {
      const raw = await fs.readFile(STATUS_FEED_PATH, "utf-8");
      const parsed = JSON.parse(raw);
      return NextResponse.json(
        {
          success: true,
          available: true,
          readOnly: true,
          data: parsed,
        },
        {
          headers: {
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          },
        }
      );
    } catch (readErr: any) {
      return NextResponse.json(
        {
          success: true,
          available: false,
          readOnly: true,
          reason:
            readErr?.code === "ENOENT"
              ? "Backup telemetry feed file is not generated yet on this host."
              : "Unable to read backup telemetry feed.",
        },
        {
          headers: {
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
          },
        }
      );
    }
  } catch (error) {
    console.error("GET /api/admin/backups error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to load read-only backup status" },
      { status: 500 }
    );
  }
}
