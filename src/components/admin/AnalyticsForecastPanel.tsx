"use client";

import React, { useEffect, useState } from "react";
import { BarChart3, TrendingUp, RefreshCw, Printer } from "lucide-react";

interface AnalyticsData {
  generatedAt: string;
  users: { total: number; active: number; suspended: number };
  finance: { totalDeposits: number; approvedDeposits: number };
  support: { totalTickets: number };
  forecast: Array<{
    monthOffset: string;
    projectedUsers: number;
    projectedDeposits: number;
  }>;
}

export default function AnalyticsForecastPanel() {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);

  const loadAnalytics = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/analytics", { cache: "no-store" });
      const json = await res.json();
      if (json.success) setData(json.data);
    } catch (err) {
      console.error("Analytics fetch error:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAnalytics();
  }, []);

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-sky-400" />
            Enterprise Analytics & 3-Month Extrapolation Forecast
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Live platform cohort metrics and projected growth trajectory.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
          >
            <Printer className="w-3.5 h-3.5" /> Print Report
          </button>
          <button
            onClick={loadAnalytics}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-3 py-1.5 text-xs text-white hover:bg-slate-700"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </div>

      {data && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
              <p className="text-[11px] text-slate-400">Total Users</p>
              <p className="text-xl font-bold text-white mt-1">{data.users.total}</p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
              <p className="text-[11px] text-slate-400">Active Users</p>
              <p className="text-xl font-bold text-emerald-400 mt-1">{data.users.active}</p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
              <p className="text-[11px] text-slate-400">Approved Deposits</p>
              <p className="text-xl font-bold text-sky-400 mt-1">
                {data.finance.approvedDeposits} / {data.finance.totalDeposits}
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
              <p className="text-[11px] text-slate-400">Support Tickets</p>
              <p className="text-xl font-bold text-orange-400 mt-1">{data.support.totalTickets}</p>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
              <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
              3-Month Growth Extrapolation (18% Monthly Model)
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              {data.forecast.map((f) => (
                <div key={f.monthOffset} className="rounded-lg border border-slate-800/80 p-3 text-xs">
                  <p className="font-bold text-orange-400">{f.monthOffset}</p>
                  <p className="text-slate-300 mt-1">Projected Users: <strong>{f.projectedUsers}</strong></p>
                  <p className="text-slate-400">Projected Deposits: <strong>{f.projectedDeposits}</strong></p>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
