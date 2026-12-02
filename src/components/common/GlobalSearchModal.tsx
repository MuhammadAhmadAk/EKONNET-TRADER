"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Search, X, ArrowRight, User } from "lucide-react";

interface SearchResult {
  id: string;
  title: string;
  category: string;
  url: string;
}

interface UserResult {
  id: string;
  username: string;
  email: string;
  role: string;
  country?: string;
}

export default function GlobalSearchModal() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [users, setUsers] = useState<UserResult[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(
          `/api/search?q=${encodeURIComponent(query)}&category=${encodeURIComponent(category)}`
        );
        const json = await res.json();
        if (json.success) {
          setResults(json.results || []);
          setUsers(json.users || []);
        }
      } catch (err) {
        console.error("Search error:", err);
      } finally {
        setLoading(false);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [query, category, open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2 rounded-xl border border-slate-700/70 bg-slate-900/60 px-3 py-1.5 text-xs text-slate-300 hover:border-orange-500/60 hover:text-white transition"
        title="Global Search (Ctrl+K)"
      >
        <Search className="w-3.5 h-3.5 text-orange-400" />
        <span className="hidden sm:inline">Search</span>
        <kbd className="hidden md:inline rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
          Ctrl+K
        </kbd>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-sm p-4 pt-20"
          onClick={() => setOpen(false)}
        >
          <div
            className="w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 border-b border-slate-800 px-4 py-3">
              <Search className="w-4 h-4 text-orange-400 shrink-0" />
              <input
                autoFocus
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search trading tools, currencies, tutorials, or users..."
                className="w-full bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5 border-b border-slate-800/80 px-4 py-2 bg-slate-900/50">
              {["all", "trading", "payments", "education", "security", "users"].map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-medium capitalize transition ${
                    category === cat
                      ? "bg-orange-500 text-white"
                      : "bg-slate-900 text-slate-400 hover:text-white"
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="max-h-96 overflow-y-auto p-3 space-y-2">
              {loading && <p className="text-xs text-slate-400 px-2">Searching...</p>}

              {!loading && results.length === 0 && users.length === 0 && (
                <p className="text-xs text-slate-500 px-2 py-4 text-center">
                  No matching tools, pages, or accounts found.
                </p>
              )}

              {results.map((item) => (
                <Link
                  key={item.id}
                  href={item.url}
                  onClick={() => setOpen(false)}
                  className="flex items-center justify-between rounded-xl border border-slate-800/80 bg-slate-900/40 px-3.5 py-2.5 hover:border-orange-500/50 hover:bg-slate-900 transition"
                >
                  <div>
                    <p className="text-sm font-semibold text-white">{item.title}</p>
                    <p className="text-[11px] text-orange-400">{item.category}</p>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-500" />
                </Link>
              ))}

              {users.length > 0 && (
                <div className="pt-2 border-t border-slate-800 space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 px-1">
                    Matched Accounts (Admin/Staff)
                  </p>
                  {users.map((u) => (
                    <div
                      key={u.id}
                      className="flex items-center justify-between rounded-xl border border-slate-800/70 bg-slate-900/30 px-3.5 py-2"
                    >
                      <div className="flex items-center gap-2.5">
                        <User className="w-4 h-4 text-sky-400" />
                        <div>
                          <p className="text-xs font-semibold text-white">
                            {u.username} <span className="text-slate-500">({u.id})</span>
                          </p>
                          <p className="text-[11px] text-slate-400">
                            {u.email} • {u.role}
                            {u.country ? ` • ${u.country}` : ""}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
