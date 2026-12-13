"use client";

import React from "react";
import Link from "next/link";
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  DollarSign,
  Eye,
  FileCheck,
  FileCheck2,
  Globe,
  HardDrive,
  Lock,
  RefreshCw,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
  Zap,
} from "lucide-react";
import StatsOverview from "./StatsOverview";
import AnalyticsForecastPanel from "./AnalyticsForecastPanel";
import ThreatScannerPanel from "./ThreatScannerPanel";

export default function BackupsPanel(props: any) {
  const {
    backupData,
    backupFeedAvailable,
    backupFeedReason,
    backupLoading,
    backupAutoPoll,
    backupLastSync,
    setBackupAutoPoll,
    loadBackupStatus,
  } = props;
  return (
            <div className="space-y-4 max-w-7xl mx-auto">
              {/* Top Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <HardDrive className="w-4 h-4 text-orange-500" />
                      <span>Ekonnet Automated Backup &amp; DB Snapshot Monitor</span>
                    </h2>
                    <span className="px-2 py-0.5 rounded-[4px] text-[10px] font-mono font-bold bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 flex items-center gap-1">
                      <Lock className="w-3 h-3" /> READ-ONLY ISOLATED FEED
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Live telemetry for daily (24h) MongoDB + MariaDB snapshots, daily encrypted archives, SHA-256 verification, and storage health. Vault stays strictly root-locked (`0700`).
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => setBackupAutoPoll(!backupAutoPoll)}
                    className={`px-2.5 py-1.5 rounded-[4px] text-[11px] font-mono font-semibold border transition cursor-pointer flex items-center gap-1.5 ${
                      backupAutoPoll
                        ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-500"
                        : "bg-slate-100 dark:bg-white/5 border-slate-200 dark:border-white/10 text-slate-500"
                    }`}
                    title="Auto-refresh every 15 seconds"
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${backupAutoPoll ? "bg-emerald-500 animate-pulse" : "bg-slate-400"}`} />
                    <span>{backupAutoPoll ? "Live 15s Poll ON" : "Live Poll OFF"}</span>
                  </button>

                  <button
                    onClick={() => loadBackupStatus(false)}
                    disabled={backupLoading}
                    className="px-3 py-1.5 rounded-[4px] bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 border border-slate-200 dark:border-white/10 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${backupLoading ? "animate-spin" : ""}`} />
                    <span>Refresh</span>
                  </button>
                </div>
              </div>

              {backupFeedAvailable === false && (
                <div className="p-4 rounded-[4px] bg-amber-500/10 border border-amber-500/30 text-xs text-amber-600 dark:text-amber-300 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{backupFeedReason || "Backup telemetry feed is not available on this host."}</span>
                </div>
              )}

              {backupData && (
                <>
                  {/* 4 Compact Tier Summary Cards */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {/* Daily DB Snapshots (24h) */}
                    <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm space-y-1.5">
                      <div className="flex justify-between items-center text-[11px] text-slate-400">
                        <span>Daily DB Backups (24h)</span>
                        <Database className="w-4 h-4 text-orange-500" />
                      </div>
                      <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
                        {backupData.tiers?.db_15m?.count ?? 0} / {backupData.tiers?.db_15m?.retention_max ?? 30}
                      </div>
                      <div className="text-[11px] font-mono text-emerald-500 font-semibold">
                        24h Runs: {backupData.tiers?.db_15m?.last_24h_count ?? 0} &bull; {((backupData.tiers?.db_15m?.latest_size_bytes ?? 0) / 1024).toFixed(0)} KB
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono truncate" title={backupData.tiers?.db_15m?.latest_time_utc || ""}>
                        Last: {backupData.tiers?.db_15m?.latest_time_utc ? new Date(backupData.tiers.db_15m.latest_time_utc).toLocaleString() : "—"}
                      </div>
                    </div>

                    {/* Daily Files Backup */}
                    <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm space-y-1.5">
                      <div className="flex justify-between items-center text-[11px] text-slate-400">
                        <span>Daily Files &amp; Configs</span>
                        <FileCheck className="w-4 h-4 text-cyan-500" />
                      </div>
                      <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
                        {backupData.tiers?.files_daily?.count ?? 0} / {backupData.tiers?.files_daily?.retention_max ?? 7} Days
                      </div>
                      <div className="text-[11px] font-mono text-cyan-500 font-semibold">
                        Latest: {((backupData.tiers?.files_daily?.latest_size_bytes ?? 0) / (1024 * 1024)).toFixed(1)} MB
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono truncate">
                        Last: {backupData.tiers?.files_daily?.latest_time_utc ? new Date(backupData.tiers.files_daily.latest_time_utc).toLocaleString() : "—"}
                      </div>
                    </div>

                    {/* Daily Plesk Archive */}
                    <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm space-y-1.5">
                      <div className="flex justify-between items-center text-[11px] text-slate-400">
                        <span>Plesk Domain Backups</span>
                        <Server className="w-4 h-4 text-purple-400" />
                      </div>
                      <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
                        {backupData.tiers?.plesk_daily?.count ?? 0}D / {backupData.tiers?.plesk_weekly?.count ?? 0}W / {backupData.tiers?.plesk_monthly?.count ?? 0}M
                      </div>
                      <div className="text-[11px] font-mono text-purple-400 font-semibold">
                        Latest: {((backupData.tiers?.plesk_daily?.latest_size_bytes ?? 0) / (1024 * 1024)).toFixed(1)} MB
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono truncate">
                        Last: {backupData.tiers?.plesk_daily?.latest_time_utc ? new Date(backupData.tiers.plesk_daily.latest_time_utc).toLocaleString() : "—"}
                      </div>
                    </div>

                    {/* Vault Disk & Health */}
                    <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm space-y-1.5">
                      <div className="flex justify-between items-center text-[11px] text-slate-400">
                        <span>Server Disk &amp; Health</span>
                        <ShieldCheck className="w-4 h-4 text-emerald-500" />
                      </div>
                      <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
                        {backupData.health?.disk_free_gb ?? "—"} GB Free
                      </div>
                      <div className={`text-[11px] font-mono font-semibold ${backupData.health?.errors_detected > 0 ? "text-rose-500" : "text-emerald-500"}`}>
                        {backupData.health?.errors_detected > 0 ? `${backupData.health.errors_detected} Errors Detected` : "0 Errors • SHA-256 Clean"}
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono truncate">
                        Used: {backupData.health?.disk_used_pct ?? 0}% of {backupData.health?.disk_total_gb ?? 0} GB
                      </div>
                    </div>
                  </div>

                  {/* Protected Databases, Encryption & Staging Recovery Verification Row */}
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                    <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm space-y-2.5 lg:col-span-2">
                      <div className="flex items-center justify-between border-b border-slate-100 dark:border-white/5 pb-2">
                        <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2">
                          <Database className="w-3.5 h-3.5 text-orange-500" />
                          <span>Protected Databases (Daily 24h Consistent Snapshots)</span>
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          {backupLastSync ? `UI Synced: ${backupLastSync}` : ""}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        <div className="p-3 rounded-[4px] bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10 space-y-1.5">
                          <div className="text-[10px] font-mono uppercase font-bold text-emerald-500">MongoDB (v7.0.48)</div>
                          <div className="flex flex-wrap gap-1.5">
                            {(backupData.covered_databases?.mongodb || []).map((dbName: string) => (
                              <span key={dbName} className="px-2 py-0.5 rounded-[4px] text-[10px] font-mono bg-emerald-500/10 text-emerald-500 border border-emerald-500/20">
                                {dbName}
                              </span>
                            ))}
                          </div>
                        </div>

                        <div className="p-3 rounded-[4px] bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10 space-y-1.5">
                          <div className="text-[10px] font-mono uppercase font-bold text-cyan-500">MariaDB (10.6.23)</div>
                          <div className="flex flex-wrap gap-1.5">
                            {(backupData.covered_databases?.mariadb || []).map((dbName: string) => (
                              <span key={dbName} className="px-2 py-0.5 rounded-[4px] text-[10px] font-mono bg-cyan-500/10 text-cyan-500 border border-cyan-500/20">
                                {dbName}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Security & Latest Staging Recovery Card */}
                    <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm space-y-2.5">
                      <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2 border-b border-slate-100 dark:border-white/5 pb-2">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                        <span>Security &amp; Last Recovery Test</span>
                      </div>
                      <div className="space-y-1.5 text-[11px] font-mono">
                        <div className="flex justify-between">
                          <span className="text-slate-400">Encryption:</span>
                          <span className="text-slate-900 dark:text-white font-semibold">{backupData.security?.encryption}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">Storage Vault:</span>
                          <span className="text-emerald-500 font-semibold">
                            {backupData.health?.remote_configured ? "LOCAL + REMOTE ACTIVE" : "LOCAL ENCRYPTED (0700)"}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">Deploy Snaps:</span>
                          <span className="text-slate-900 dark:text-white font-semibold">{backupData.tiers?.deploy_snapshots?.count ?? 0} saved</span>
                        </div>
                      </div>
                      {backupData.last_staging_test && (
                        <div className="p-2.5 rounded-[4px] bg-emerald-500/5 border border-emerald-500/20 text-[10px] space-y-0.5">
                          <div className="font-bold text-emerald-500 flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Staging Test: {backupData.last_staging_test.status}</span>
                          </div>
                          <div className="text-slate-500 dark:text-slate-400">{backupData.last_staging_test.message}</div>
                          <div className="text-slate-400 font-mono">
                            {backupData.last_staging_test.timestamp ? new Date(backupData.last_staging_test.timestamp).toLocaleString() : ""}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Live Audit Stream of Backup Executions */}
                  <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2">
                        <Clock className="w-3.5 h-3.5 text-orange-500" />
                        <span>Live Backup &amp; Verification Stream (Last 30 Events)</span>
                      </h3>
                      <span className="text-[10px] font-mono text-slate-400">
                        Feed Generated: {backupData.generated_at_utc ? new Date(backupData.generated_at_utc).toLocaleString() : "—"}
                      </span>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs font-mono">
                        <thead className="bg-slate-100 dark:bg-black/30 text-slate-600 dark:text-slate-400 uppercase text-[10px] border-b border-slate-200 dark:border-white/10">
                          <tr>
                            <th className="py-2 px-3">Time</th>
                            <th className="py-2 px-3">Event Type</th>
                            <th className="py-2 px-3">Archive File</th>
                            <th className="py-2 px-3">Size</th>
                            <th className="py-2 px-3">SHA-256</th>
                            <th className="py-2 px-3">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                          {(backupData.recent_events || [])
                            .filter((ev: any) => ev.status !== "SKIPPED_UNCONFIGURED")
                            .map((ev: any, idx: number) => (
                            <tr key={`${ev.timestamp}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-white/[0.03] transition">
                              <td className="py-2 px-3 text-slate-500 whitespace-nowrap">
                                {ev.timestamp ? new Date(ev.timestamp).toLocaleString() : "—"}
                              </td>
                              <td className="py-2 px-3 font-bold text-slate-900 dark:text-white whitespace-nowrap">{ev.event}</td>
                              <td className="py-2 px-3 text-slate-600 dark:text-slate-300 max-w-[240px] truncate" title={ev.message}>
                                {ev.file_name || ev.message}
                              </td>
                              <td className="py-2 px-3 text-slate-500 whitespace-nowrap">
                                {ev.size_bytes > 0
                                  ? ev.size_bytes > 1048576
                                    ? `${(ev.size_bytes / 1048576).toFixed(1)} MB`
                                    : `${(ev.size_bytes / 1024).toFixed(0)} KB`
                                  : "—"}
                              </td>
                              <td className="py-2 px-3 text-slate-400 whitespace-nowrap">
                                {ev.sha256 ? `${ev.sha256.slice(0, 12)}...` : "—"}
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <span
                                  className={`px-2 py-0.5 rounded-[4px] text-[10px] font-bold ${
                                    ev.status === "SUCCESS"
                                      ? "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20"
                                      : ev.status === "SKIPPED_UNCONFIGURED"
                                      ? "bg-slate-500/10 text-slate-400 border border-slate-500/20"
                                      : "bg-rose-500/10 text-rose-500 border border-rose-500/20"
                                  }`}
                                >
                                  {ev.status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
  );
}
