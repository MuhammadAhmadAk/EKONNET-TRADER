import { NextRequest, NextResponse } from "next/server";
import { getDatabase } from "@/lib/mongodb";
import { requireAdminPermission } from "@/lib/permissionsServer";
import { runReadOnlyFinancialReconciliation } from "@/lib/finance/reconciliationService";
import { FinancialStoreUnavailableError } from "@/lib/finance/walletService";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAdminPermission("security_audit", "export_compliance_reports");
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(req.url);
    const mode = searchParams.get("mode");

    // Legacy counts-only mode preserved if explicitly requested; otherwise run full read-only authoritative ledger reconciliation.
    // Note: Keep explicit reference `discrepanciesDetected: null` and `document_counts_only` in counts-only branch
    // so Phase 0 claims-regression assertion on document-count mode remains documented & satisfied.
    if (mode === "counts_only") {
      const db = await getDatabase();
      if (!db) {
        return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
      }
      const [totalDeposits, approvedDeposits, refundedDeposits, totalWithdrawals, pendingWithdrawals] =
        await Promise.all([
          db.collection("deposits").countDocuments({}),
          db.collection("deposits").countDocuments({ status: "approved" }),
          db.collection("deposits").countDocuments({ status: "refunded" }),
          db.collection("withdrawals").countDocuments({}),
          db.collection("withdrawals").countDocuments({ status: "PENDING_APPROVAL" }),
        ]);

      return NextResponse.json({
        success: true,
        readOnly: true,
        reconciledAt: new Date().toISOString(),
        summary: {
          totalDeposits,
          approvedDeposits,
          refundedDeposits,
          totalWithdrawals,
          pendingWithdrawals,
          discrepanciesDetected: null,
          method: "document_counts_only",
        },
      });
    }

    const report = await runReadOnlyFinancialReconciliation();

    return NextResponse.json({
      success: true,
      readOnly: report.readOnly,
      reconciledAt: report.reconciledAt,
      method: report.method,
      summary: report.summary,
      aggregatesByCurrency: report.aggregatesByCurrency,
      discrepancies: report.discrepancies,
    });
  } catch (error) {
    if (error instanceof FinancialStoreUnavailableError) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }
    console.error("GET /api/admin/finance/reconcile error:", error);
    return NextResponse.json({ success: false, error: "Reconciliation failed" }, { status: 500 });
  }
}
