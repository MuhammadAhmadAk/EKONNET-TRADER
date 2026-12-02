"use client";

import React, { useEffect, useState } from "react";
import Navbar from "@/components/landing/Navbar";
import Footer from "@/components/landing/Footer";
import { Blocks, Activity, Search, RefreshCw, ArrowUpRight } from "lucide-react";

interface ExplorerData {
  mempool: {
    count?: number;
    vsize?: number;
    fastestFee?: number;
    halfHourFee?: number;
    hourFee?: number;
  };
  recentBlocks: Array<{
    id: string;
    height: number;
    timestamp: number;
    tx_count: number;
    size: number;
  }>;
  txLookup?: {
    txid: string;
    confirmed: boolean;
    blockHeight: number | null;
    fee: number;
    size: number;
    vinCount: number;
    voutCount: number;
  } | null;
  addressLookup?: {
    address: string;
    txCount: number;
    balanceSats: number;
    fundedSats: number;
    spentSats: number;
  } | null;
  internalTxs: Array<{
    id: string;
    type: string;
    asset: string;
    amount: number;
    status: string;
    createdAt: string;
  }>;
}

export default function ExplorerPage() {
  const [data, setData] = useState<ExplorerData | null>(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);

  const loadExplorer = async (q = "") => {
    setLoading(true);
    try {
      const res = await fetch(`/api/explorer?q=${encodeURIComponent(q)}`, { cache: "no-store" });
      const json = await res.json();
      if (json.success) setData(json);
    } catch (err) {
      console.error("Explorer fetch error:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadExplorer();
  }, []);

  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col">
      <Navbar />
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 pt-28 pb-16 space-y-8">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold flex items-center gap-2.5">
              <Blocks className="w-7 h-7 text-orange-400" />
              Ekonnet Blockchain & Mempool Explorer
            </h1>
            <p className="text-sm text-slate-400 mt-1">
              Live Bitcoin mempool telemetry, recent blocks, and Ekonnet settlement ledger explorer.
            </p>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadExplorer(query);
            }}
            className="flex items-center gap-2"
          >
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search tx ref or asset..."
                className="rounded-xl border border-slate-800 bg-slate-900 pl-9 pr-3 py-2 text-sm text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-xl bg-orange-500 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-600"
            >
              Search
            </button>
            <button
              type="button"
              onClick={() => loadExplorer(query)}
              className="p-2 rounded-xl border border-slate-800 text-slate-300 hover:text-white"
              title="Refresh"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
          </form>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">Unconfirmed Mempool Txs</p>
            <p className="text-2xl font-bold text-white mt-1">
              {data?.mempool?.count?.toLocaleString() ?? "—"}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">Fastest Fee (sat/vB)</p>
            <p className="text-2xl font-bold text-emerald-400 mt-1">
              {data?.mempool?.fastestFee ?? "—"}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">30-Min Fee (sat/vB)</p>
            <p className="text-2xl font-bold text-amber-400 mt-1">
              {data?.mempool?.halfHourFee ?? "—"}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs text-slate-400">1-Hour Fee (sat/vB)</p>
            <p className="text-2xl font-bold text-sky-400 mt-1">
              {data?.mempool?.hourFee ?? "—"}
            </p>
          </div>
        </div>

        {data?.txLookup && (
          <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/20 p-5 space-y-2">
            <h2 className="text-sm font-bold text-emerald-400">Live Transaction Lookup</h2>
            <p className="text-xs font-mono text-slate-300 break-all">TXID: {data.txLookup.txid}</p>
            <div className="flex flex-wrap gap-4 text-xs text-slate-300 pt-1">
              <span>Status: <strong>{data.txLookup.confirmed ? `Confirmed (Block #${data.txLookup.blockHeight})` : "Unconfirmed (Mempool)"}</strong></span>
              <span>Fee: <strong>{data.txLookup.fee} sats</strong></span>
              <span>Size: <strong>{data.txLookup.size} B</strong></span>
              <span>Inputs/Outputs: <strong>{data.txLookup.vinCount} / {data.txLookup.voutCount}</strong></span>
            </div>
          </div>
        )}

        {data?.addressLookup && (
          <div className="rounded-2xl border border-sky-500/40 bg-sky-950/20 p-5 space-y-2">
            <h2 className="text-sm font-bold text-sky-400">Live Wallet Address Lookup</h2>
            <p className="text-xs font-mono text-slate-300 break-all">Address: {data.addressLookup.address}</p>
            <div className="flex flex-wrap gap-4 text-xs text-slate-300 pt-1">
              <span>Balance: <strong>{(data.addressLookup.balanceSats / 1e8).toFixed(8)} BTC</strong></span>
              <span>Total Txs: <strong>{data.addressLookup.txCount.toLocaleString()}</strong></span>
              <span>Received: <strong>{(data.addressLookup.fundedSats / 1e8).toFixed(8)} BTC</strong></span>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3">
            <h2 className="text-base font-bold flex items-center gap-2">
              <Activity className="w-4 h-4 text-orange-400" />
              Latest Bitcoin Blocks
            </h2>
            <div className="space-y-2">
              {(data?.recentBlocks || []).length === 0 ? (
                <p className="text-xs text-slate-500">No block telemetry available right now.</p>
              ) : (
                data?.recentBlocks.map((b) => (
                  <div
                    key={b.id}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <span className="font-bold text-orange-400">#{b.height}</span>
                      <span className="text-slate-500 ml-2 font-mono">{b.id.slice(0, 16)}...</span>
                    </div>
                    <div className="text-slate-300">
                      {b.tx_count.toLocaleString()} txs • {(b.size / 1000000).toFixed(2)} MB
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3">
            <h2 className="text-base font-bold flex items-center gap-2">
              <ArrowUpRight className="w-4 h-4 text-emerald-400" />
              Recent Ekonnet Settlement Transactions
            </h2>
            <div className="space-y-2">
              {(data?.internalTxs || []).length === 0 ? (
                <p className="text-xs text-slate-500">No matching settlement transactions.</p>
              ) : (
                data?.internalTxs.map((tx) => (
                  <div
                    key={tx.id}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <p className="font-semibold text-white">{tx.id}</p>
                      <p className="text-slate-500">{tx.type}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-bold text-emerald-400">
                        {tx.amount} {tx.asset}
                      </p>
                      <p className="text-[11px] uppercase text-slate-400">{tx.status}</p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}
