"use client";

import React, { useEffect, useState } from "react";
import { Megaphone, Send, Download, Printer, Trash2, RefreshCw } from "lucide-react";

interface BroadcastItem {
  id: string;
  title: string;
  message: string;
  category: string;
  targetGroup: string;
  targetUserId?: string | null;
  createdBy: string;
  createdAt: string;
}

export default function BroadcastBoard({ isAdmin = true }: { isAdmin?: boolean }) {
  const [items, setItems] = useState<BroadcastItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [category, setCategory] = useState("announcement");
  const [targetGroup, setTargetGroup] = useState("all");
  const [targetUserId, setTargetUserId] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadBroadcasts = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/broadcasts", { cache: "no-store" });
      const json = await res.json();
      if (json.success) setItems(json.data || []);
    } catch (err) {
      console.error("Failed to load broadcasts:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBroadcasts();
  }, []);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !message.trim()) return;
    setSending(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/broadcasts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          message,
          category,
          targetGroup,
          targetUserId: targetGroup === "specific" ? targetUserId : null,
        }),
      });
      const json = await res.json();
      if (json.success) {
        setTitle("");
        setMessage("");
        setTargetUserId("");
        setFeedback("Broadcast sent successfully.");
        loadBroadcasts();
      } else {
        setFeedback(json.error || "Failed to send broadcast.");
      }
    } catch {
      setFeedback("Network error while sending broadcast.");
    } finally {
      setSending(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await fetch(`/api/admin/broadcasts?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      setItems((prev) => prev.filter((i) => i.id !== id));
    } catch (err) {
      console.error("Delete broadcast error:", err);
    }
  };

  const handleDownload = (item: BroadcastItem) => {
    const content = `EKONNET PLATFORM — ${item.category.toUpperCase()}\nTitle: ${item.title}\nDate: ${new Date(item.createdAt).toLocaleString()}\nTarget: ${item.targetGroup}\nFrom: ${item.createdBy}\n\n${item.message}\n`;
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ekonnet-${item.category}-${item.id.slice(-6)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePrint = (item: BroadcastItem) => {
    const win = window.open("", "_blank", "width=720,height=600");
    if (!win) return;
    win.document.write(`
      <html><head><title>${item.title}</title>
      <style>body{font-family:sans-serif;padding:32px;color:#111}h1{font-size:20px;margin-bottom:8px}.meta{color:#555;font-size:12px;margin-bottom:20px}pre{white-space:pre-wrap;font-family:inherit;line-height:1.6}</style>
      </head><body>
      <h1>${item.title}</h1>
      <div class="meta">${item.category.toUpperCase()} • ${new Date(item.createdAt).toLocaleString()} • From: ${item.createdBy}</div>
      <pre>${item.message}</pre>
      <script>window.print();</script>
      </body></html>
    `);
    win.document.close();
  };

  return (
    <div className="space-y-6">
      {isAdmin && (
        <form
          onSubmit={handleSend}
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <Megaphone className="w-4 h-4 text-orange-400" />
              Send Newsletter / Broadcast Announcement
            </h3>
            {feedback && <span className="text-xs text-emerald-400">{feedback}</span>}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              type="text"
              placeholder="Announcement / Newsletter Title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="md:col-span-2 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none"
              required
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-orange-500 focus:outline-none"
            >
              <option value="announcement">Announcement</option>
              <option value="newsletter">Newsletter</option>
              <option value="security">Security Notice</option>
            </select>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <select
              value={targetGroup}
              onChange={(e) => setTargetGroup(e.target.value)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-orange-500 focus:outline-none"
            >
              <option value="all">All Users & Staff</option>
              <option value="users">All Traders / Users</option>
              <option value="staff">Employee Staff Only</option>
              <option value="specific">Specific User / Staff ID</option>
            </select>
            {targetGroup === "specific" && (
              <input
                type="text"
                placeholder="Enter User / Staff ID"
                value={targetUserId}
                onChange={(e) => setTargetUserId(e.target.value)}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none"
                required
              />
            )}
          </div>

          <textarea
            rows={4}
            placeholder="Write your newsletter or announcement message..."
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-orange-500 focus:outline-none"
            required
          />

          <button
            type="submit"
            disabled={sending}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-orange-500 to-rose-500 px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
          >
            <Send className="w-4 h-4" />
            {sending ? "Sending..." : "Publish Broadcast"}
          </button>
        </form>
      )}

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-white uppercase tracking-wider">
            Published Broadcasts & Newsletters
          </h3>
          <button
            onClick={loadBroadcasts}
            className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
        </div>

        {loading ? (
          <p className="text-sm text-slate-400">Loading broadcasts...</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-slate-500">No broadcasts published yet.</p>
        ) : (
          <div className="space-y-3">
            {items.map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-orange-400 mr-2">
                      {item.category}
                    </span>
                    <span className="text-sm font-bold text-white">{item.title}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleDownload(item)}
                      title="Download"
                      className="p-1.5 rounded-lg border border-slate-800 text-slate-400 hover:text-white hover:border-slate-600"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handlePrint(item)}
                      title="Print"
                      className="p-1.5 rounded-lg border border-slate-800 text-slate-400 hover:text-white hover:border-slate-600"
                    >
                      <Printer className="w-3.5 h-3.5" />
                    </button>
                    {isAdmin && (
                      <button
                        onClick={() => handleDelete(item.id)}
                        title="Delete"
                        className="p-1.5 rounded-lg border border-slate-800 text-rose-400 hover:bg-rose-500/10"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-xs text-slate-300 whitespace-pre-wrap">{item.message}</p>
                <div className="text-[11px] text-slate-500">
                  Target: {item.targetGroup}
                  {item.targetUserId ? ` (${item.targetUserId})` : ""} •{" "}
                  {new Date(item.createdAt).toLocaleString()}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
