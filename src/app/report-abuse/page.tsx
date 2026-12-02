"use client";

import React, { useState } from "react";
import Navbar from "@/components/landing/Navbar";
import Footer from "@/components/landing/Footer";
import { AlertTriangle, Upload, Send, CheckCircle2 } from "lucide-react";

export default function ReportAbusePage() {
  const [reporterEmail, setReporterEmail] = useState("");
  const [targetAccount, setTargetAccount] = useState("");
  const [category, setCategory] = useState("fraud");
  const [description, setDescription] = useState("");
  const [evidenceFileName, setEvidenceFileName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setResult(null);
    try {
      const res = await fetch("/api/report-abuse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reporterEmail,
          targetAccount,
          category,
          description,
          evidenceFileName: evidenceFileName || null,
        }),
      });
      const json = await res.json();
      if (json.success) {
        setResult({ ok: true, msg: `Report #${json.reportId.slice(-6)} submitted successfully.` });
        setDescription("");
        setTargetAccount("");
        setEvidenceFileName("");
      } else {
        setResult({ ok: false, msg: json.error || "Submission failed." });
      }
    } catch {
      setResult({ ok: false, msg: "Network error while submitting report." });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col">
      <Navbar />
      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 pt-28 pb-16 space-y-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold flex items-center gap-2.5">
            <AlertTriangle className="w-7 h-7 text-rose-400" />
            Report Abuse & Compliance Violation
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Submit suspicious activity, policy violations, or supporting evidence directly to Ekonnet Management.
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <input
              type="email"
              required
              placeholder="Your Email Address"
              value={reporterEmail}
              onChange={(e) => setReporterEmail(e.target.value)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none"
            />
            <input
              type="text"
              placeholder="Reported Username / Account ID (optional)"
              value={targetAccount}
              onChange={(e) => setTargetAccount(e.target.value)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none"
            />
          </div>

          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-orange-500 focus:outline-none"
          >
            <option value="fraud">Suspicious / Fraudulent Activity</option>
            <option value="harassment">Abusive Language / Harassment</option>
            <option value="phishing">Phishing / Impersonation</option>
            <option value="other">Other Policy Violation</option>
          </select>

          <textarea
            rows={5}
            required
            placeholder="Describe the incident in detail..."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none"
          />

          <label className="flex items-center gap-3 rounded-xl border border-dashed border-slate-700 bg-slate-950/60 px-4 py-3 text-xs text-slate-400 cursor-pointer hover:border-orange-500/50">
            <Upload className="w-4 h-4 text-orange-400" />
            <span>
              {evidenceFileName ? `Attached: ${evidenceFileName}` : "Attach Evidence (Image, PDF, Document, Video)"}
            </span>
            <input
              type="file"
              className="hidden"
              onChange={(e) => setEvidenceFileName(e.target.files?.[0]?.name || "")}
            />
          </label>

          {result && (
            <div
              className={`rounded-xl px-4 py-2.5 text-xs flex items-center gap-2 ${
                result.ok ? "bg-emerald-500/10 text-emerald-400" : "bg-rose-500/10 text-rose-400"
              }`}
            >
              {result.ok && <CheckCircle2 className="w-4 h-4" />}
              <span>{result.msg}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-orange-500 to-rose-500 px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
          >
            <Send className="w-4 h-4" />
            {submitting ? "Submitting..." : "Submit Abuse Report"}
          </button>
        </form>
      </main>
      <Footer />
    </div>
  );
}
