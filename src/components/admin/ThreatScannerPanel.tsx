"use client";

import React, { useState } from "react";
import { ShieldAlert, ShieldCheck, RefreshCw, Lock } from "lucide-react";

interface ScanReport {
  scannedAt: string;
  status: string;
  checks: {
    lockedOrSuspendedAccounts: number;
    securityAnomalyEvents: number;
    quarantinedInThisRun: number;
    tlsAndEncryption: string;
  };
}

export default function ThreatScannerPanel() {
  const [report, setReport] = useState<ScanReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runScan = async (quarantine = false) => {
    setScanning(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/security/scan${quarantine ? "?quarantine=true" : ""}`, {
        method: "POST",
      });
      const json = await res.json();
      if (json.success) {
        setReport(json.data);
      } else {
        setError(json.error || "Scan failed");
      }
    } catch {
      setError("Network error while running threat scan");
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-orange-400" />
            Automated Threat & Vulnerability Scanner
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Scan accounts, failed login spikes, and audit anomalies with optional auto-quarantine.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => runScan(false)}
            disabled={scanning}
            className="inline-flex items-center gap-2 rounded-xl bg-slate-800 hover:bg-slate-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? "animate-spin" : ""}`} />
            {scanning ? "Scanning..." : "Run Security Scan"}
          </button>
          <button
            onClick={() => runScan(true)}
            disabled={scanning}
            className="inline-flex items-center gap-2 rounded-xl bg-rose-600 hover:bg-rose-500 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
          >
            <Lock className="w-3.5 h-3.5" />
            Scan & Auto-Quarantine
          </button>
        </div>
      </div>

      {error && <p className="text-xs text-rose-400">{error}</p>}

      {report && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
            <p className="text-[11px] text-slate-400">System Posture</p>
            <p className="text-sm font-bold text-emerald-400 mt-1 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4" />
              {report.status}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
            <p className="text-[11px] text-slate-400">Locked / Suspended Accounts</p>
            <p className="text-lg font-bold text-white mt-1">
              {report.checks.lockedOrSuspendedAccounts}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
            <p className="text-[11px] text-slate-400">Security Anomaly Events</p>
            <p className="text-lg font-bold text-amber-400 mt-1">
              {report.checks.securityAnomalyEvents}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
            <p className="text-[11px] text-slate-400">Quarantined This Run</p>
            <p className="text-lg font-bold text-rose-400 mt-1">
              {report.checks.quarantinedInThisRun}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
