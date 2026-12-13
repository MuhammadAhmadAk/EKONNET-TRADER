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

export default function DepositsPanel(props: any) {
  const {
    depositsList,
    isApprovingDeposit,
    loadDeposits,
    handleApproveDeposit,
  } = props;
  return (
            <div className="space-y-6 max-w-7xl mx-auto">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    Treasury Deposit Queue &amp; Receipt Review
                  </h2>
                  <p className="text-xs text-slate-400">
                    Advisory image-quality metrics never confirm a payment. Crediting requires a verified state or an explicit, audited manual review.
                  </p>
                </div>
                <button
                  onClick={loadDeposits}
                  className="px-3.5 py-2 rounded-[4px] bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/20 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2 transition cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Sync Ledger</span>
                </button>
              </div>

              {/* Metric Highlights */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Deposits</div>
                  <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">{depositsList.length} Slips</div>
                  <div className="text-[11px] text-slate-500 font-mono">Recorded in ekonnet_ledger</div>
                </div>

                <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Pending Clearance</div>
                  <div className="text-lg font-bold font-mono text-orange-600 dark:text-orange-400">
                    {depositsList.filter((d: any) => d.status === "PENDING").length} Pending
                  </div>
                  <div className="text-[11px] text-orange-500 font-semibold">Requires Staff Sign-off</div>
                </div>

                <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Awaiting Manual Review</div>
                  <div className="text-xl font-bold font-mono text-amber-600 dark:text-amber-400">
                    {depositsList.filter((d: any) => d.cvVerification?.status === "MANUAL_REVIEW_REQUIRED").length} Slips
                  </div>
                  <div className="text-[11px] text-slate-400">Advisory metrics only; staff decision required</div>
                </div>

                <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Crediting Blocked</div>
                  <div className="text-xl font-bold font-mono text-slate-600 dark:text-slate-300">
                    {depositsList.filter((d: any) => !d.cvVerification || ["UNVERIFIED", "ERROR", "REJECTED"].includes(d.cvVerification.status)).length} Slips
                  </div>
                  <div className="text-[11px] text-slate-400">No successful verification state</div>
                </div>
              </div>

              {/* Deposits Table */}
              <div className="rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl overflow-hidden p-5 space-y-4">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-white/10 text-slate-400 dark:text-slate-500 text-[10px] font-mono uppercase tracking-wider">
                        <th className="py-3 pr-4">DEPOSIT ID / DATE</th>
                        <th className="py-3 px-4">TRADER</th>
                        <th className="py-3 px-4">AMOUNT &amp; RAIL</th>
                        <th className="py-3 px-4">TRANSACTION REF</th>
                        <th className="py-3 px-4">VERIFICATION STATE</th>
                        <th className="py-3 px-4">STATUS</th>
                        <th className="py-3 pl-4 text-right">ACTION</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/5 font-mono">
                      {depositsList.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-slate-400 text-xs">
                            No deposit slips found in ledger queue.
                          </td>
                        </tr>
                      ) : (
                        depositsList.map((dep: any) => (
                          <tr key={dep.id} className="hover:bg-slate-50 dark:hover:bg-white/[0.02] transition">
                            <td className="py-3.5 pr-4">
                              <div className="font-bold text-slate-900 dark:text-white text-xs">{dep.id}</div>
                              <div className="text-[10px] text-slate-400 font-sans">
                                {dep.createdAt ? new Date(dep.createdAt).toLocaleString() : "Just now"}
                              </div>
                            </td>

                            <td className="py-3.5 px-4 font-sans">
                              <div className="font-bold text-slate-800 dark:text-slate-200">{dep.userName}</div>
                              <div className="text-[10px] font-mono text-slate-400">{dep.userId}</div>
                            </td>

                            <td className="py-3.5 px-4">
                              <div className="font-bold text-emerald-600 dark:text-emerald-400 text-sm">
                                +${dep.amount.toLocaleString("en-US", { minimumFractionDigits: 2 })} {dep.currency}
                              </div>
                              <div className="text-[10px] text-slate-500 font-sans">{dep.paymentRail}</div>
                            </td>

                            <td className="py-3.5 px-4 text-slate-700 dark:text-slate-300">
                              <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-black/30 border border-slate-200 dark:border-white/10 text-xs">
                                {dep.transactionRef}
                              </span>
                            </td>

                            <td className="py-3.5 px-4 font-sans">
                              {dep.cvVerification ? (
                                <div className="space-y-0.5">
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] text-[10px] font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                                    Advisory · {dep.cvVerification.status}
                                  </span>
                                  <div className="text-[10px] text-slate-400 truncate max-w-[180px]">
                                    {dep.cvVerification.details}
                                  </div>
                                </div>
                              ) : (
                                <span className="text-[10px] font-semibold text-slate-400">
                                  No verification record — crediting blocked
                                </span>
                              )}
                            </td>

                            <td className="py-3.5 px-4">
                              <span className={`px-2.5 py-1 rounded-[4px] text-[10px] font-bold ${
                                dep.status === "APPROVED"
                                  ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20"
                                  : "bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 animate-pulse"
                              }`}>
                                {dep.status === "APPROVED" ? "APPROVED" : "PENDING CLEARING"}
                              </span>
                            </td>

                            <td className="py-3.5 pl-4 text-right">
                              {dep.status === "APPROVED" ? (
                                <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 font-sans">
                                  ✓ Cleared ({dep.approvedBy || "Master Admin"})
                                </span>
                              ) : dep.cvVerification?.status === "VERIFIED" ||
                                dep.cvVerification?.status === "MANUAL_REVIEW_REQUIRED" ? (
                                <button
                                  onClick={() => handleApproveDeposit(dep.id)}
                                  disabled={isApprovingDeposit === dep.id}
                                  className="px-3.5 py-1.5 rounded-[4px] bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold text-xs shadow-md shadow-emerald-600/20 transition cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                                >
                                  {isApprovingDeposit === dep.id ? (
                                    <>
                                      <RefreshCw className="w-3 h-3 animate-spin" />
                                      <span>Crediting...</span>
                                    </>
                                  ) : (
                                    <>
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                      <span>
                                        {dep.cvVerification?.status === "VERIFIED"
                                          ? "Approve & Credit"
                                          : "Review & Credit"}
                                      </span>
                                    </>
                                  )}
                                </button>
                              ) : (
                                <span className="text-[10px] font-semibold text-slate-400 font-sans">
                                  Verification required
                                </span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
  );
}
