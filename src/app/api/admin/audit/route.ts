import { NextResponse } from "next/server";
import { getAuditLogs } from "@/lib/dbService";
import { requireAdminPermission } from "@/lib/permissionsServer";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdminPermission("security_audit", "view_audit_logs");
  if (!auth.ok) return auth.response;

  try {
    const logs = await getAuditLogs();
    return NextResponse.json({
      success: true,
      data: logs
    });
  } catch (error) {
    return NextResponse.json({ error: "Failed to retrieve audit trail" }, { status: 500 });
  }
}
