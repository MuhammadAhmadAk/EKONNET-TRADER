"use client";

import React from "react";
import Link from "next/link";
import Navbar from "@/components/landing/Navbar";
import Footer from "@/components/landing/Footer";
import { Headphones, MessageSquare, ShieldAlert, BookOpen } from "lucide-react";

export default function SupportPage() {
  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col">
      <Navbar />
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 pt-28 pb-16 space-y-8">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-2.5">
            <Headphones className="w-7 h-7 text-orange-400" />
            Ekonnet Support Services
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            24/7 live staff assistance, persistent support tickets, and compliance reporting.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3">
            <MessageSquare className="w-6 h-6 text-emerald-400" />
            <h2 className="text-base font-bold">24/7 Live Chat & Tickets</h2>
            <p className="text-xs text-slate-400">
              Use the floating Live Chat widget at the bottom-right corner to chat with staff or open a persistent support ticket.
            </p>
          </div>

          <Link
            href="/report-abuse"
            className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3 hover:border-rose-500/50 transition"
          >
            <ShieldAlert className="w-6 h-6 text-rose-400" />
            <h2 className="text-base font-bold">Report Abuse</h2>
            <p className="text-xs text-slate-400">
              Report suspicious accounts, fraud, or policy violations with supporting evidence files.
            </p>
          </Link>

          <Link
            href="/tutorials"
            className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3 hover:border-orange-500/50 transition"
          >
            <BookOpen className="w-6 h-6 text-sky-400" />
            <h2 className="text-base font-bold">Tutorials & Guides</h2>
            <p className="text-xs text-slate-400">
              Step-by-step video walkthroughs and written guides for all Ekonnet trading tools.
            </p>
          </Link>
        </div>
      </main>
      <Footer />
    </div>
  );
}
