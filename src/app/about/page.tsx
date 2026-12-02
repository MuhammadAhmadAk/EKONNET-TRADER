"use client";

import React from "react";
import Navbar from "@/components/landing/Navbar";
import Footer from "@/components/landing/Footer";
import { ShieldCheck, Globe2, HelpCircle, FileText } from "lucide-react";

const FAQS = [
  {
    q: "How does Ekonnet Direct P2P Settlement work?",
    a: "Traders connect directly with verified counterparties using protected peer-to-peer settlement protocols without third-party intermediary delays.",
  },
  {
    q: "What security protections are active on my account?",
    a: "Every account supports TOTP 2FA, 3-attempt automatic 30-minute lockout, 5 security questions, and AES-256 encrypted backups.",
  },
  {
    q: "Which markets can I access on Ekonnet?",
    a: "You can trade Crypto (Direct, P2P, Third-Party CEX routing), 168+ Forex currency pairs, and Global Shares & Equities.",
  },
  {
    q: "How do I verify my identity (KYC)?",
    a: "Visit /kyc/verify to complete the 4-step verification workflow including government ID upload and biometric selfie check.",
  },
];

export default function AboutPage() {
  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col">
      <Navbar />
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 pt-28 pb-16 space-y-12">
        <section className="space-y-4">
          <div className="inline-flex items-center gap-2 rounded-full border border-orange-500/30 bg-orange-500/10 px-3 py-1 text-xs text-orange-400">
            <Globe2 className="w-3.5 h-3.5" /> About Ekonnet Platform
          </div>
          <h1 className="text-3xl sm:text-4xl font-bold">
            Multi-Asset Trading & Sovereign Payments Infrastructure
          </h1>
          <p className="text-slate-300 text-sm sm:text-base leading-relaxed">
            Ekonnet combines institutional-grade Cryptocurrency, Forex, and Shares trading with an
            in-house multi-currency settlement engine, 4-step KYC compliance, and 24/7 live support.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-xl font-bold flex items-center gap-2">
            <HelpCircle className="w-5 h-5 text-orange-400" />
            Frequently Asked Questions (FAQ)
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {FAQS.map((item) => (
              <div
                key={item.q}
                className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-2"
              >
                <h3 className="text-sm font-bold text-white">{item.q}</h3>
                <p className="text-xs text-slate-400 leading-relaxed">{item.a}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-800 bg-slate-900/40 p-6 space-y-2">
          <h2 className="text-base font-bold flex items-center gap-2 text-slate-200">
            <FileText className="w-4 h-4 text-sky-400" />
            Legal Disclaimer & Risk Notice
          </h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            Trading cryptocurrencies, foreign exchange, and equities involves market risk. All users
            must be 18 years or older and comply with applicable regional regulations. Ekonnet
            enforces strict anti-abuse, KYC, and audit-trail compliance across all accounts.
          </p>
          <div className="pt-2 flex items-center gap-2 text-xs text-emerald-400">
            <ShieldCheck className="w-4 h-4" />
            <span>18+ Verified Platform • AES-256 Protected</span>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
