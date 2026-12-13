"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  RefreshCw,
  Server,
} from "lucide-react";

interface HealthSnapshot {
  check?: string;
  status?: string;
  success?: boolean;
  latencyMs?: number;
  timestamp?: string;
  dependencies?: {
    mongodb?: string;
    pythonEngine?: string;
  };
}

export default function TelemetryPanel() {
  const [health, setHealth] = useState<HealthSnapshot | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");

  const loadHealth = useCallback(async () => {
    setIsLoading(true);
    setError("");
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (data) setHealth(data);
      else setError("Health endpoint returned an unreadable response.");
    } catch {
      setError("Health endpoint unreachable.");
      setHealth(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHealth();
  }, [loadHealth]);

  const mongo = health?.dependencies?.mongodb || "unknown";
  const python = health?.dependencies?.pythonEngine || "unknown";
  const ready = health?.success === true;

  const statusStyles = (value: string) =>
    value === "connected" || value === "online"
      ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20"
      : "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20";

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      <div className="flex justify-between items-center">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white">Service Readiness</h2>
          <p className="text-xs text-slate-400">
            Readiness reflects live dependency checks. Process liveness is exposed separately at /api/health/live.
          </p>
        </div>
        <button
          onClick={loadHealth}
          disabled={isLoading}
          className="px-3 py-1.5 bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/20 text-slate-700 dark:text-slate-200 rounded-[4px] text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-[4px] bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-400 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" />
          {error}
        </div>
      )}

      <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Activity className="w-4 h-4 text-orange-600 dark:text-orange-400" />
            Overall readiness
          </h3>
          <span
            className={`px-2 py-0.5 rounded-[4px] text-[10px] font-mono font-bold border ${
              ready
                ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20"
                : "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20"
            }`}
          >
            {health?.status?.toUpperCase() || (isLoading ? "CHECKING" : "UNKNOWN")}
          </span>
        </div>
        <div className="text-[11px] font-mono text-slate-400 flex flex-wrap gap-x-6 gap-y-1">
          <span>Check: {health?.check || "readiness"}</span>
          <span>Latency: {typeof health?.latencyMs === "number" ? `${health.latencyMs}ms` : "n/a"}</span>
          <span>Checked: {health?.timestamp ? new Date(health.timestamp).toLocaleString() : "n/a"}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-3">
          <div className="flex justify-between items-center text-xs">
            <span className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Database className="w-4 h-4 text-slate-400" /> Database (MongoDB)
            </span>
            <span className={`px-2 py-0.5 rounded-[4px] text-[10px] font-mono border ${statusStyles(mongo)}`}>
              {mongo.toUpperCase()}
            </span>
          </div>
          <p className="text-[11px] text-slate-400">
            Verified with a live ping. A disconnected or errored database marks readiness as failed.
          </p>
        </div>

        <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-3">
          <div className="flex justify-between items-center text-xs">
            <span className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Server className="w-4 h-4 text-slate-400" /> Python advisory engine
            </span>
            <span className={`px-2 py-0.5 rounded-[4px] text-[10px] font-mono border ${statusStyles(python)}`}>
              {python.toUpperCase()}
            </span>
          </div>
          <p className="text-[11px] text-slate-400">
            Image analysis is advisory only. Offline status means verification is unavailable, not that a payment is confirmed.
          </p>
        </div>
      </div>

      <div className="p-4 rounded-[4px] bg-slate-50 dark:bg-black/20 border border-slate-200/80 dark:border-white/10 text-[11px] text-slate-500 flex items-start gap-2">
        {ready ? (
          <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
        ) : (
          <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
        )}
        <span>
          No CPU, RAM, replication, failover or uptime figures are displayed here because the platform does not collect those metrics.
        </span>
      </div>
    </div>
  );
}
