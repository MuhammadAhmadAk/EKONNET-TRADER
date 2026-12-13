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
  CreditCard,
  Coins,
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

export default function OverviewPanel(props: any) {
  const {
    users = [],
    tickets = [],
    depositsList = [],
    auditLogs = [],
    pendingKycCount = 0,
    isApprovingDeposit = null,
    setActiveNav,
    loadDeposits,
    handleApproveDeposit,
    setSelectedKycUser,
  } = props;
  return (
            <div className="space-y-6 max-w-7xl mx-auto">
              {/* Stat Cards Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div 
                  onClick={() => setActiveNav("users")}
                  className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-2 cursor-pointer hover:border-orange-500/50 transition group"
                >
                  <div className="flex justify-between items-center text-slate-400 text-xs">
                    <span className="group-hover:text-orange-500 transition-colors">Registered Traders</span>
                    <Users className="w-4 h-4 text-orange-600 dark:text-orange-400" />
                  </div>
                  <div className="text-lg font-bold text-slate-900 dark:text-white font-mono">{users.length || "1,428"}</div>
                  <div className="text-[11px] text-emerald-400 flex items-center gap-1 font-semibold">
                    <TrendingUp className="w-3 h-3" /> {users.filter((u: any) => u.kycStatus === 'approved').length} Verified Traders
                  </div>
                </div>

                <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-2">
                  <div className="flex justify-between items-center text-slate-400 text-xs">
                    <span>24h Platform Volume</span>
                    <BarChart3 className="w-4 h-4 text-purple-400" />
                  </div>
                  <div className="text-lg font-bold text-slate-900 dark:text-white font-mono">$4,892,100</div>
                  <div className="text-[11px] text-emerald-400 flex items-center gap-1 font-semibold">
                    <TrendingUp className="w-3 h-3" /> +8.7% P2P &amp; Spot Flow
                  </div>
                </div>

                <div 
                  onClick={() => { setActiveNav("deposits"); loadDeposits(); }}
                  className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-2 cursor-pointer hover:border-orange-500/50 transition group"
                >
                  <div className="flex justify-between items-center text-slate-400 text-xs">
                    <span className="group-hover:text-orange-500 transition-colors">Pending Deposits</span>
                    <CreditCard className="w-4 h-4 text-orange-500" />
                  </div>
                  <div className="text-lg font-bold text-slate-900 dark:text-white font-mono">
                    {depositsList.filter((d: any) => d.status === "PENDING").length} Slips
                  </div>
                  <div className="text-[11px] text-orange-500 font-semibold flex items-center gap-1">
                    <Clock className="w-3 h-3" /> Bank Wire &amp; Crypto Clearing
                  </div>
                </div>

                <div 
                  onClick={() => setActiveNav("kyc")}
                  className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-2 cursor-pointer hover:border-orange-500/50 transition group"
                >
                  <div className="flex justify-between items-center text-slate-400 text-xs">
                    <span className="group-hover:text-orange-500 transition-colors">Pending KYC Dossiers</span>
                    <FileCheck className="w-4 h-4 text-amber-400" />
                  </div>
                  <div className="text-lg font-bold text-slate-900 dark:text-white font-mono">{pendingKycCount} Dossiers</div>
                  <div className="text-[11px] text-amber-400 font-semibold flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> Photo ID &amp; Handwritten Notes
                  </div>
                </div>
              </div>

              {/* ACTION CENTER: PENDING TASKS QUEUE (DEPOSITS & KYC) */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                
                {/* 1. Deposits Awaiting Clearance */}
                <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-4">
                  <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-white/5">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2 rounded-[4px] bg-orange-500/10 text-orange-500">
                        <CreditCard className="w-4 h-4" />
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white">Deposit Clearance Queue</h3>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">Manual wire and receipt submissions awaiting staff credit</p>
                      </div>
                    </div>
                    <button 
                      onClick={() => { setActiveNav("deposits"); loadDeposits(); }}
                      className="text-xs text-orange-600 dark:text-orange-400 hover:text-orange-500 font-semibold"
                    >
                      View All Slips &rarr;
                    </button>
                  </div>

                  {depositsList.filter((d: any) => d.status === "PENDING").length === 0 ? (
                    <div className="p-4 rounded-[4px] bg-emerald-500/5 border border-emerald-500/20 text-center space-y-2">
                      <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                      <div className="text-xs font-bold text-emerald-600 dark:text-emerald-400">All Deposits Cleared &amp; Settled</div>
                      <div className="text-[11px] text-slate-500">Zero pending deposit slips in queue. Instant balance credits up to date.</div>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {depositsList.filter((d: any) => d.status === "PENDING").slice(0, 3).map((dep: any) => (
                        <div key={dep.id} className="p-3.5 rounded-[4px] bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10 flex items-center justify-between gap-3">
                          <div className="space-y-0.5">
                            <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2">
                              <span>User: {dep.userId}</span>
                              <span className="px-1.5 py-0.2 rounded text-[9px] font-mono bg-orange-500/10 text-orange-500 font-bold uppercase">{dep.paymentMethod}</span>
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono">
                              Slip: <strong className="text-slate-800 dark:text-slate-200">{dep.id}</strong> • {new Date(dep.submittedAt).toLocaleTimeString()}
                            </div>
                          </div>
                          <div className="flex items-center gap-3">
                            <div className="text-right">
                              <div className="text-xs font-bold font-mono text-emerald-500">+{Number(dep.amount).toLocaleString()} {dep.currency}</div>
                              <div className="text-[10px] text-amber-500 font-mono">PENDING</div>
                            </div>
                            <button
                              disabled={isApprovingDeposit === dep.id}
                              onClick={() => handleApproveDeposit(dep.id)}
                              className="px-3 py-1.5 rounded-[4px] bg-gradient-to-r from-orange-500 to-rose-500 hover:from-orange-600 hover:to-rose-600 text-white font-bold text-[11px] tracking-wide transition shrink-0 disabled:opacity-50"
                            >
                              {isApprovingDeposit === dep.id ? "Approving..." : "Approve & Credit"}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 2. KYC Dossiers Awaiting Review */}
                <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-4">
                  <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-white/5">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2 rounded-[4px] bg-amber-500/10 text-amber-500">
                        <FileCheck className="w-4 h-4" />
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white">Identity KYC Verification Queue</h3>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">Government ID &amp; handwritten security notes awaiting review</p>
                      </div>
                    </div>
                    <button 
                      onClick={() => setActiveNav("kyc")}
                      className="text-xs text-orange-600 dark:text-orange-400 hover:text-orange-500 font-semibold"
                    >
                      View All Dossiers &rarr;
                    </button>
                  </div>

                  {users.filter((u: any) => u.kycStatus === "pending").length === 0 ? (
                    <div className="p-4 rounded-[4px] bg-emerald-500/5 border border-emerald-500/20 text-center space-y-2">
                      <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                      <div className="text-xs font-bold text-emerald-600 dark:text-emerald-400">All KYC Dossiers Processed</div>
                      <div className="text-[11px] text-slate-500">No customers are currently pending manual identity review.</div>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {users.filter((u: any) => u.kycStatus === "pending").slice(0, 3).map((u: any) => (
                        <div key={u.id} className="p-3.5 rounded-[4px] bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10 flex items-center justify-between gap-3">
                          <div className="space-y-0.5">
                            <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2">
                              <span>{u.fullName || u.username}</span>
                              <span className="px-1.5 py-0.2 rounded text-[9px] font-mono bg-purple-500/10 text-purple-400 font-bold uppercase">{u.packageTier || "Standard"}</span>
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono">
                              ID: <strong className="text-slate-800 dark:text-slate-200">{u.id}</strong> • @{u.username} • {u.country || "Global"}
                            </div>
                          </div>
                          <button
                            onClick={() => { setSelectedKycUser(u); setActiveNav("kyc"); }}
                            className="px-3 py-1.5 rounded-[4px] bg-orange-500/10 hover:bg-orange-500/20 border border-orange-500/20 text-orange-600 dark:text-orange-400 font-bold text-[11px] transition shrink-0"
                          >
                            Review Dossier
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* 5 BASE PAIRS TREASURY RESERVES SNAPSHOT */}
              <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-[4px] bg-emerald-500/10 text-emerald-500">
                      <Coins className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-slate-900 dark:text-white">Treasury Cold &amp; Hot Vault Reserves</h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Strict 1:1 backed liquidity reserves across the 5 core platform pairs</p>
                    </div>
                  </div>
                  <button 
                    onClick={() => setActiveNav("reserves")}
                    className="text-xs text-orange-600 dark:text-orange-400 hover:text-orange-500 font-semibold"
                  >
                    Manage Multi-Sig Vaults &rarr;
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 font-mono">
                  <div className="p-4 rounded-[4px] bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10 space-y-1">
                    <div className="text-[11px] text-slate-400 font-bold">USD Fiat Custody</div>
                    <div className="text-lg font-black text-slate-900 dark:text-white">$4,250,000</div>
                    <div className="text-[10px] text-emerald-400 font-bold">100% Backed (Escrow)</div>
                  </div>

                  <div className="p-4 rounded-[4px] bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10 space-y-1">
                    <div className="text-[11px] text-amber-500 font-bold">Bitcoin (BTC)</div>
                    <div className="text-lg font-black text-slate-900 dark:text-white">142.50 BTC</div>
                    <div className="text-[10px] text-emerald-400 font-bold">Multi-Sig Cold Vault</div>
                  </div>

                  <div className="p-4 rounded-[4px] bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10 space-y-1">
                    <div className="text-[11px] text-cyan-400 font-bold">Ripple (XRP)</div>
                    <div className="text-lg font-black text-slate-900 dark:text-white">1,850,000 XRP</div>
                    <div className="text-[10px] text-emerald-400 font-bold">Ledger Trustline Active</div>
                  </div>

                  <div className="p-4 rounded-[4px] bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10 space-y-1">
                    <div className="text-[11px] text-purple-400 font-bold">Ethereum (ETH)</div>
                    <div className="text-lg font-black text-slate-900 dark:text-white">820.00 ETH</div>
                    <div className="text-[10px] text-emerald-400 font-bold">Multi-Sig Hot Pool</div>
                  </div>

                  <div className="p-4 rounded-[4px] bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10 space-y-1">
                    <div className="text-[11px] text-emerald-400 font-bold">Bitcoin Cash (BCH)</div>
                    <div className="text-lg font-black text-slate-900 dark:text-white">3,140.00 BCH</div>
                    <div className="text-[10px] text-emerald-400 font-bold">Cold Vault Synced</div>
                  </div>
                </div>
              </div>

              {/* RECENT AUDIT TRAIL STREAM */}
              <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Database className="w-4 h-4 text-purple-400" />
                    <span>Recent Administrative &amp; Trading Audit Events</span>
                  </h3>
                  <button 
                    onClick={() => setActiveNav("audit")}
                    className="text-xs text-orange-600 dark:text-orange-400 hover:text-orange-400 font-semibold"
                  >
                    View All Logs &rarr;
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-mono">
                    <thead className="bg-slate-100 dark:bg-black/30 text-slate-600 dark:text-slate-400 uppercase text-[10px] border-b border-slate-200 dark:border-white/10">
                      <tr>
                        <th className="py-2.5 px-3">Event ID</th>
                        <th className="py-2.5 px-3">Timestamp</th>
                        <th className="py-2.5 px-3">Operator / User</th>
                        <th className="py-2.5 px-3">Action Type</th>
                        <th className="py-2.5 px-3">IP Address</th>
                        <th className="py-2.5 px-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                      {auditLogs.slice(0, 4).map((log: any) => (
                        <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-white/[0.03] transition">
                          <td className="py-2 px-3 text-orange-600 dark:text-orange-400 font-bold">{log.id}</td>
                          <td className="py-2 px-3 text-slate-400">{log.timestamp.split("T")[1]?.slice(0, 8)}</td>
                          <td className="py-2 px-3 text-slate-900 dark:text-white font-bold">{log.userId}</td>
                          <td className="py-2 px-3 text-slate-700 dark:text-slate-300">{log.actionType}</td>
                          <td className="py-2 px-3 text-slate-400">{log.ipAddress}</td>
                          <td className="py-2 px-3">
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                              {log.status.toUpperCase()}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* COMPACT DEVOPS & INFRASTRUCTURE STATUS RIBBON (PLACED AT BOTTOM) */}
              <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/60 border border-slate-200/80 dark:border-white/10 shadow-sm flex flex-col md:flex-row items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-[4px] bg-slate-100 dark:bg-white/5 flex items-center justify-center text-slate-500">
                    <Server className="w-4 h-4 text-emerald-400" />
                  </div>
                  <div>
                    <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <span>Infrastructure Cluster</span>
                      <span className="px-2 py-0.2 rounded-[4px] text-[9px] font-mono bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-bold">100% ONLINE</span>
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      EU Master Node (82.165.10.77) • US Replica Mirror Synced • 6 Microservices Active
                    </div>
                  </div>
                </div>

                <button
                  onClick={() => setActiveNav("telemetry")}
                  className="px-3 py-1.5 rounded-[4px] bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 text-slate-700 dark:text-slate-300 font-semibold text-xs flex items-center gap-1.5 transition whitespace-nowrap"
                >
                  <Cpu className="w-3.5 h-3.5" />
                  <span>Open DevOps Hardware &amp; Telemetry &rarr;</span>
                </button>
              </div>
            </div>
  );
}
