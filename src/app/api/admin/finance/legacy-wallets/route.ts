import { NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/permissionsServer";
import { buildLegacyWalletReport } from "@/lib/finance/legacyWalletReport";
import { financeErrorResponse } from "@/lib/finance/apiErrors";

export const dynamic = "force-dynamic";

/** Read-only legacy-vs-authoritative wallet report. Never modifies any balance. */
export async function GET() {
  const auth = await requireAdminPermission("security_audit", "export_compliance_reports");
  if (!auth.ok) return auth.response;
  try {
    const rows = await buildLegacyWalletReport();
    return NextResponse.json({
      success: true,
      readOnly: true,
      conflicts: rows.filter((r) => r.conflictStatus !== "NONE" && r.conflictStatus !== "NO_LEGACY_DATA").length,
      rows,
    });
  } catch (e) {
    return financeErrorResponse(e, "GET legacy-wallets");
  }
}
