import { NextRequest, NextResponse } from "next/server";
import { getLedgerDb } from "@/lib/database";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const q = (searchParams.get("q") || "").trim();

    let mempoolStats: {
      count?: number;
      vsize?: number;
      total_fee?: number;
      fastestFee?: number;
      halfHourFee?: number;
      hourFee?: number;
    } = {};
    let recentBlocks: Array<{ id: string; height: number; timestamp: number; tx_count: number; size: number }> = [];
    let txLookup: Record<string, unknown> | null = null;
    let addressLookup: Record<string, unknown> | null = null;

    try {
      const [memRes, feeRes, blkRes] = await Promise.all([
        fetch("https://mempool.space/api/mempool", { signal: AbortSignal.timeout(3000) }),
        fetch("https://mempool.space/api/v1/fees/recommended", { signal: AbortSignal.timeout(3000) }),
        fetch("https://mempool.space/api/v1/blocks", { signal: AbortSignal.timeout(3000) }),
      ]);
      if (memRes.ok) {
        const m = await memRes.json();
        mempoolStats.count = m.count;
        mempoolStats.vsize = m.vsize;
        mempoolStats.total_fee = m.total_fee;
      }
      if (feeRes.ok) {
        const f = await feeRes.json();
        mempoolStats.fastestFee = f.fastestFee;
        mempoolStats.halfHourFee = f.halfHourFee;
        mempoolStats.hourFee = f.hourFee;
      }
      if (blkRes.ok) {
        const b = await blkRes.json();
        recentBlocks = Array.isArray(b) ? b.slice(0, 6) : [];
      }

      // If query looks like a 64-char hex TXID
      if (/^[a-fA-F0-9]{64}$/.test(q)) {
        const txRes = await fetch(`https://mempool.space/api/tx/${q}`, {
          signal: AbortSignal.timeout(3500),
        });
        if (txRes.ok) {
          const tx = await txRes.json();
          txLookup = {
            txid: tx.txid,
            confirmed: Boolean(tx.status?.confirmed),
            blockHeight: tx.status?.block_height || null,
            fee: tx.fee,
            size: tx.size,
            vinCount: Array.isArray(tx.vin) ? tx.vin.length : 0,
            voutCount: Array.isArray(tx.vout) ? tx.vout.length : 0,
          };
        }
      } else if (/^(1|3|bc1)[a-zA-Z0-9]{20,62}$/.test(q)) {
        const addrRes = await fetch(`https://mempool.space/api/address/${q}`, {
          signal: AbortSignal.timeout(3500),
        });
        if (addrRes.ok) {
          const a = await addrRes.json();
          const funded = a.chain_stats?.funded_txo_sum || 0;
          const spent = a.chain_stats?.spent_txo_sum || 0;
          addressLookup = {
            address: a.address,
            txCount: a.chain_stats?.tx_count || 0,
            balanceSats: funded - spent,
            fundedSats: funded,
            spentSats: spent,
          };
        }
      }
    } catch {
      // Graceful fallback if external mempool.space is unreachable
    }

    let internalTxs: Array<{
      id: string;
      type: string;
      asset: string;
      amount: number;
      status: string;
      createdAt: string;
    }> = [];

    const ledgerDb = await getLedgerDb();
    if (ledgerDb) {
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const filter = q
        ? {
            $or: [
              { id: new RegExp(escaped, "i") },
              { transactionRef: new RegExp(escaped, "i") },
              { currency: new RegExp(escaped, "i") },
            ],
          }
        : {};
      const deposits = await ledgerDb
        .collection("deposit_requests")
        .find(filter)
        .sort({ createdAt: -1 })
        .limit(12)
        .toArray();

      internalTxs = deposits.map((d: any) => ({
        id: d.id || d._id.toString(),
        type: d.paymentRail || "Direct Settlement",
        asset: d.currency || "USD",
        amount: Number(d.amount || 0),
        status: d.status || "PENDING",
        createdAt: d.createdAt || new Date().toISOString(),
      }));
    }

    return NextResponse.json({
      success: true,
      mempool: mempoolStats,
      recentBlocks,
      txLookup,
      addressLookup,
      internalTxs,
    });
  } catch (error) {
    console.error("GET /api/explorer error:", error);
    return NextResponse.json({ success: false, error: "Explorer query failed" }, { status: 500 });
  }
}
