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

export default function ReservesPanel(props: any) {
  const { depositsList } = props;
  return (
            <div className="space-y-6 max-w-7xl mx-auto">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">5 Core Base Pairs Liquidity Reserves</h2>
                <p className="text-xs text-slate-400">All trades execute strictly across USD, BTC, XRP, ETH, and BCH liquidity pools.</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                {[
                  { pair: "USD", name: "US Dollar Fiat", balance: "$450,000.00", hot: "25%", cold: "75%", color: "text-emerald-400" },
                  { pair: "BTC", name: "Bitcoin Vault", balance: "12.4500 BTC", hot: "15%", cold: "85%", color: "text-amber-400" },
                  { pair: "XRP", name: "Ripple XRP Rail", balance: "185,400 XRP", hot: "30%", cold: "70%", color: "text-cyan-400" },
                  { pair: "ETH", name: "Ethereum Pool", balance: "94.2000 ETH", hot: "20%", cold: "80%", color: "text-purple-400" },
                  { pair: "BCH", name: "Bitcoin Cash", balance: "340.500 BCH", hot: "25%", cold: "75%", color: "text-emerald-300" },
                ].map((pool) => (
                  <div key={pool.pair} className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-3">
                    <div className="flex justify-between items-center">
                      <span className={`text-base font-black font-mono ${pool.color}`}>{pool.pair}</span>
                    </div>
                    <div>
                      <div className="text-xs text-slate-400">{pool.name}</div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white font-mono mt-0.5">{pool.balance}</div>
                    </div>
                    <div className="pt-2 border-t border-slate-200 dark:border-white/10 text-[10px] font-mono text-slate-400 flex justify-between">
                      <span>Hot: {pool.hot}</span>
                      <span>Cold: {pool.cold}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
  );
}
