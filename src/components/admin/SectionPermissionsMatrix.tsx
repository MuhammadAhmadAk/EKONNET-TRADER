"use client";

import React, { useState } from "react";
import {
  ShieldCheck,
  Check,
  X,
  Save,
  ChevronDown,
  ChevronUp,
  Layers,
  Users,
  UserCog,
  UserPlus,
  CheckSquare,
  Square,
} from "lucide-react";
import { StaffPermission } from "@/lib/types";
import {
  EKONNET_SECTIONS,
  SectionPermissionsMap,
  countEnabledBoxes,
  createEmptySectionPermissions,
  createFullSectionPermissions,
} from "@/lib/permissionRegistry";

interface SectionPermissionsMatrixProps {
  permissions: StaffPermission[];
  registeredUsersCount: number;
  onUpdatePermissions: (updatedList: StaffPermission[]) => void;
  showToast: (msg: string) => void;
}

function deriveLegacyBooleans(
  existing: StaffPermission,
  sectionPerms: SectionPermissionsMap
): Partial<StaffPermission> {
  return {
    canViewUsers: !!sectionPerms.users_governance?.view_profiles,
    canFreezeAccounts: !!sectionPerms.users_governance?.freeze_accounts,
    canWriteInternalNotes: !!sectionPerms.users_governance?.write_internal_notes,
    canApproveKYC: !!sectionPerms.kyc_compliance?.approve_kyc,
    canExecuteReimbursements: !!sectionPerms.payments_deposits?.execute_reimbursements,
    canAccessLiveChat: !!sectionPerms.support_desk?.access_live_chat,
    canManageTickets: !!sectionPerms.support_desk?.manage_tickets,
    canViewAuditLogs: !!sectionPerms.security_audit?.view_audit_logs,
  };
}

function hydrateSectionPermissions(account: StaffPermission): SectionPermissionsMap {
  const base = createEmptySectionPermissions();
  if (account.sectionPermissions) {
    for (const section of EKONNET_SECTIONS) {
      for (const box of section.boxes) {
        if (typeof account.sectionPermissions[section.id]?.[box.key] === "boolean") {
          base[section.id][box.key] = account.sectionPermissions[section.id][box.key];
        }
      }
    }
    return base;
  }

  // Fallback mapping from legacy 8 booleans if account has no sectionPermissions yet
  base.users_governance.view_profiles = !!account.canViewUsers;
  base.users_governance.freeze_accounts = !!account.canFreezeAccounts;
  base.users_governance.write_internal_notes = !!account.canWriteInternalNotes;
  base.kyc_compliance.approve_kyc = !!account.canApproveKYC;
  base.kyc_compliance.view_kyc_docs = !!account.canApproveKYC;
  base.payments_deposits.execute_reimbursements = !!account.canExecuteReimbursements;
  base.support_desk.access_live_chat = !!account.canAccessLiveChat;
  base.support_desk.manage_tickets = !!account.canManageTickets;
  base.security_audit.view_audit_logs = !!account.canViewAuditLogs;
  return base;
}

export default function SectionPermissionsMatrix({
  permissions,
  registeredUsersCount,
  onUpdatePermissions,
  showToast,
}: SectionPermissionsMatrixProps) {
  const [roleFilter, setRoleFilter] = useState<"all" | "management" | "staff">("all");
  const [selectedAccount, setSelectedAccount] = useState<StaffPermission | null>(null);
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const s of EKONNET_SECTIONS) initial[s.id] = true;
    return initial;
  });
  const [saving, setSaving] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [newStaffForm, setNewStaffForm] = useState({
    fullName: "",
    username: "",
    email: "",
    password: "",
    role: "staff" as "staff" | "management",
  });

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError("");
    setCreating(true);
    try {
      const res = await fetch("/api/admin/permissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newStaffForm),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setCreateError(data.error || "Failed to create account");
        return;
      }
      const updatedList: StaffPermission[] = data.data || [];
      onUpdatePermissions(updatedList);
      setShowCreateModal(false);
      setNewStaffForm({ fullName: "", username: "", email: "", password: "", role: "staff" });
      showToast(data.message || "Staff account created!");
      const created = updatedList.find((acc) => acc.staffId === data.createdStaffId);
      if (created) {
        openAccountDrawer(created);
      }
    } catch {
      setCreateError("Network error while creating account.");
    } finally {
      setCreating(false);
    }
  };

  const assignableAccounts = permissions.filter((p) => (p.role as string) !== "master_admin");
  const managementCount = assignableAccounts.filter((p) => p.role === "management").length;
  const staffCount = assignableAccounts.filter((p) => p.role !== "management").length;
  const totalTickBoxes = EKONNET_SECTIONS.reduce((sum, sec) => sum + sec.boxes.length, 0);

  const filteredAccounts = assignableAccounts.filter((p) => {
    if (roleFilter === "management") return p.role === "management";
    if (roleFilter === "staff") return p.role !== "management";
    return true;
  });

  const openAccountDrawer = (account: StaffPermission) => {
    const hydrated: StaffPermission = {
      ...account,
      role: account.role || "staff",
      sectionPermissions: hydrateSectionPermissions(account),
    };
    setSelectedAccount(hydrated);
  };

  const toggleBox = (sectionId: string, boxKey: string) => {
    if (!selectedAccount) return;
    const currentMap = hydrateSectionPermissions(selectedAccount);
    const updatedMap: SectionPermissionsMap = {
      ...currentMap,
      [sectionId]: {
        ...currentMap[sectionId],
        [boxKey]: !currentMap[sectionId]?.[boxKey],
      },
    };
    const updatedAccount: StaffPermission = {
      ...selectedAccount,
      ...deriveLegacyBooleans(selectedAccount, updatedMap),
      sectionPermissions: updatedMap,
      updatedAt: new Date().toLocaleTimeString(),
      lastUpdatedBy: "Master Admin (EKON-000001)",
    };
    setSelectedAccount(updatedAccount);
  };

  const toggleWholeSection = (sectionId: string, grantAll: boolean) => {
    if (!selectedAccount) return;
    const section = EKONNET_SECTIONS.find((s) => s.id === sectionId);
    if (!section) return;

    const currentMap = hydrateSectionPermissions(selectedAccount);
    const updatedSection: Record<string, boolean> = {};
    for (const box of section.boxes) {
      updatedSection[box.key] = grantAll;
    }
    const updatedMap: SectionPermissionsMap = {
      ...currentMap,
      [sectionId]: updatedSection,
    };
    setSelectedAccount({
      ...selectedAccount,
      ...deriveLegacyBooleans(selectedAccount, updatedMap),
      sectionPermissions: updatedMap,
      updatedAt: new Date().toLocaleTimeString(),
      lastUpdatedBy: "Master Admin (EKON-000001)",
    });
  };

  const handleSelectAllGlobal = (grantAll: boolean) => {
    if (!selectedAccount) return;
    const updatedMap = grantAll
      ? createFullSectionPermissions()
      : createEmptySectionPermissions();
    setSelectedAccount({
      ...selectedAccount,
      ...deriveLegacyBooleans(selectedAccount, updatedMap),
      sectionPermissions: updatedMap,
      updatedAt: new Date().toLocaleTimeString(),
      lastUpdatedBy: "Master Admin (EKON-000001)",
    });
  };

  const handleSaveAccount = async () => {
    if (!selectedAccount) return;
    setSaving(true);
    try {
      const res = await fetch("/api/admin/permissions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          staffId: selectedAccount.staffId,
          permissions: selectedAccount,
          updatedBy: "Master Admin (EKON-000001)",
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.data) {
          onUpdatePermissions(data.data);
        } else {
          onUpdatePermissions(
            permissions.map((p) =>
              p.staffId === selectedAccount.staffId ? selectedAccount : p
            )
          );
        }
        showToast(
          `Section permissions for ${selectedAccount.staffName} saved to MongoDB!`
        );
      } else {
        onUpdatePermissions(
          permissions.map((p) =>
            p.staffId === selectedAccount.staffId ? selectedAccount : p
          )
        );
        showToast(`Permissions updated locally for ${selectedAccount.staffName}.`);
      }
      setSelectedAccount(null);
    } catch {
      onUpdatePermissions(
        permissions.map((p) =>
          p.staffId === selectedAccount.staffId ? selectedAccount : p
        )
      );
      showToast(`Permissions updated locally for ${selectedAccount.staffName}.`);
      setSelectedAccount(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4 max-w-7xl mx-auto">
      {/* 4-Tier Account Hierarchy Metric Cards (Top) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="p-3.5 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm space-y-1">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>Tier 1: Master Admin</span>
            <ShieldCheck className="w-4 h-4 text-purple-500" />
          </div>
          <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
            1 Account
          </div>
          <div className="text-[11px] font-mono text-purple-500 font-semibold">
            EKON-000001 &bull; Full Control
          </div>
        </div>

        <div className="p-3.5 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm space-y-1">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>Tier 2: Management</span>
            <UserCog className="w-4 h-4 text-orange-500" />
          </div>
          <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
            {managementCount} Sub-Admins
          </div>
          <div className="text-[11px] font-mono text-orange-500 font-semibold">
            Section Delegation
          </div>
        </div>

        <div className="p-3.5 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm space-y-1">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>Tier 3: Employee Staff</span>
            <Users className="w-4 h-4 text-cyan-500" />
          </div>
          <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
            {staffCount} Staff
          </div>
          <div className="text-[11px] font-mono text-cyan-500 font-semibold">
            Task Execution
          </div>
        </div>

        <div className="p-3.5 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm space-y-1">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>Ekonnet Sections</span>
            <Layers className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
            {EKONNET_SECTIONS.length} Sections
          </div>
          <div className="text-[11px] font-mono text-emerald-500 font-semibold">
            {totalTickBoxes} Task Boxes
          </div>
        </div>
      </div>

      {/* Accounts Table */}
      <div className="rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-2">
          {/* Lightweight Role Filter Tabs */}
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-black/40 p-0.5 rounded-[4px] border border-slate-200/80 dark:border-white/10">
            <button
              onClick={() => setRoleFilter("all")}
              className={`px-2.5 py-1 rounded-[3px] text-[11px] font-semibold transition cursor-pointer ${
                roleFilter === "all"
                  ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm"
                  : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              All ({assignableAccounts.length})
            </button>
            <button
              onClick={() => setRoleFilter("management")}
              className={`px-2.5 py-1 rounded-[3px] text-[11px] font-semibold transition cursor-pointer ${
                roleFilter === "management"
                  ? "bg-white dark:bg-slate-800 text-orange-600 dark:text-orange-400 shadow-sm"
                  : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              Management ({managementCount})
            </button>
            <button
              onClick={() => setRoleFilter("staff")}
              className={`px-2.5 py-1 rounded-[3px] text-[11px] font-semibold transition cursor-pointer ${
                roleFilter === "staff"
                  ? "bg-white dark:bg-slate-800 text-cyan-600 dark:text-cyan-400 shadow-sm"
                  : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              Staff ({staffCount})
            </button>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-[11px] font-mono text-emerald-500 hidden sm:flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Live Sync
            </span>
            <button
              onClick={() => {
                setCreateError("");
                setShowCreateModal(true);
              }}
              className="px-3 py-1.5 rounded-[4px] bg-gradient-to-r from-orange-500 to-rose-500 hover:from-orange-600 hover:to-rose-600 text-white text-[11px] font-semibold transition flex items-center gap-1.5 cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Add Staff</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-100 dark:bg-black/30 text-slate-600 dark:text-slate-400 uppercase text-[10px] border-b border-slate-200 dark:border-white/10">
              <tr>
                <th className="py-3.5 px-4">Account Holder &amp; ID</th>
                <th className="py-3.5 px-3">Account Tier</th>
                <th className="py-3.5 px-3">Active Sections</th>
                <th className="py-3.5 px-3">Ticked Tasks</th>
                <th className="py-3.5 px-3">Last Updated By</th>
                <th className="py-3.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/5">
              {filteredAccounts.map((acc) => {
                const hydrated = hydrateSectionPermissions(acc);
                const stats = countEnabledBoxes(hydrated);
                const isMgmt = acc.role === "management";

                return (
                  <tr
                    key={acc.staffId}
                    onClick={() => openAccountDrawer(acc)}
                    className="hover:bg-orange-500/5 dark:hover:bg-orange-500/10 cursor-pointer transition-colors"
                  >
                    <td className="py-3.5 px-4 font-bold text-slate-900 dark:text-white">
                      <div className="flex items-center space-x-2.5">
                        <span
                          className={`w-8 h-8 rounded-[4px] border flex items-center justify-center font-black text-xs ${
                            isMgmt
                              ? "bg-orange-500/20 border-orange-500/30 text-orange-600 dark:text-orange-400"
                              : "bg-cyan-500/20 border-cyan-500/30 text-cyan-600 dark:text-cyan-400"
                          }`}
                        >
                          {isMgmt ? <UserCog className="w-4 h-4" /> : <Users className="w-4 h-4" />}
                        </span>
                        <div>
                          <div className="text-slate-900 dark:text-white">{acc.staffName}</div>
                          <div className="text-[10px] text-slate-400 font-mono">{acc.staffId}</div>
                        </div>
                      </div>
                    </td>

                    <td className="py-3.5 px-3">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-[4px] text-[10px] font-mono font-bold uppercase ${
                          isMgmt
                            ? "bg-orange-500/15 text-orange-600 dark:text-orange-400 border border-orange-500/30"
                            : "bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 border border-cyan-500/30"
                        }`}
                      >
                        {isMgmt ? "Management" : "Staff"}
                      </span>
                    </td>

                    <td className="py-3.5 px-3 font-mono">
                      <span className="text-slate-900 dark:text-white font-bold">
                        {stats.activeSections}
                      </span>{" "}
                      <span className="text-slate-400">/ {stats.totalSections} Sections</span>
                    </td>

                    <td className="py-3.5 px-3 font-mono">
                      <div className="flex items-center gap-2">
                        <div className="w-20 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-orange-500 to-rose-500"
                            style={{
                              width: `${Math.round(
                                (stats.enabledBoxes / Math.max(1, stats.totalBoxes)) * 100
                              )}%`,
                            }}
                          />
                        </div>
                        <span className="text-slate-700 dark:text-slate-300 text-[11px]">
                          {stats.enabledBoxes}/{stats.totalBoxes}
                        </span>
                      </div>
                    </td>

                    <td className="py-3.5 px-3 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                      {acc.lastUpdatedBy}
                    </td>

                    <td className="py-3.5 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => openAccountDrawer(acc)}
                        className="px-3 py-1.5 rounded-[4px] bg-orange-500/10 hover:bg-orange-500/20 text-orange-600 dark:text-orange-400 border border-orange-500/20 text-[11px] font-semibold transition"
                      >
                        Assign Sections &amp; Tasks &rarr;
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Section-Wise Granular Permissions Modal */}
      {selectedAccount && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
          <div className="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-[6px] bg-white dark:bg-[#0c1222] border border-slate-200 dark:border-white/10 shadow-2xl text-slate-900 dark:text-white overflow-hidden">
            {/* Compact Header */}
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-white/10 px-4 py-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className={`px-2 py-0.5 rounded-[4px] text-[10px] font-mono font-bold uppercase shrink-0 ${
                    selectedAccount.role === "management"
                      ? "bg-orange-500/15 text-orange-600 dark:text-orange-400"
                      : "bg-cyan-500/15 text-cyan-600 dark:text-cyan-400"
                  }`}
                >
                  {selectedAccount.role === "management" ? "Management" : "Staff"}
                </span>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  {selectedAccount.staffName}
                </h3>
                <span className="text-[11px] text-slate-400 font-mono shrink-0">
                  ({selectedAccount.staffId})
                </span>
              </div>

              <button
                onClick={() => setSelectedAccount(null)}
                className="p-1 rounded-[4px] text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Lightweight Controls Bar */}
            <div className="px-4 py-2 bg-slate-50 dark:bg-black/25 border-b border-slate-200 dark:border-white/10 flex items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
                <strong>{countEnabledBoxes(selectedAccount.sectionPermissions).enabledBoxes}</strong> /{" "}
                {countEnabledBoxes(selectedAccount.sectionPermissions).totalBoxes} selected
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => handleSelectAllGlobal(true)}
                  className="px-2 py-1 rounded-[4px] bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-[11px] font-medium transition flex items-center gap-1"
                >
                  <CheckSquare className="w-3 h-3" />
                  All
                </button>
                <button
                  onClick={() => handleSelectAllGlobal(false)}
                  className="px-2 py-1 rounded-[4px] bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-[11px] font-medium transition flex items-center gap-1"
                >
                  <Square className="w-3 h-3" />
                  Clear
                </button>
              </div>
            </div>

            {/* Compact Section List */}
            <div className="p-3.5 overflow-y-auto space-y-2.5 flex-1">
              {EKONNET_SECTIONS.map((section) => {
                const secState = selectedAccount.sectionPermissions?.[section.id] || {};
                const tickedCount = section.boxes.filter((b) => !!secState[b.key]).length;
                const allTicked = tickedCount === section.boxes.length;
                const isExpanded = expandedSections[section.id] ?? true;

                return (
                  <div
                    key={section.id}
                    className="rounded-[4px] border border-slate-200/80 dark:border-white/10 bg-slate-50/50 dark:bg-white/[0.02] overflow-hidden"
                  >
                    {/* Section Header */}
                    <div
                      onClick={() =>
                        setExpandedSections((prev) => ({
                          ...prev,
                          [section.id]: !isExpanded,
                        }))
                      }
                      className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-100/70 dark:bg-white/[0.03] cursor-pointer hover:bg-slate-200/50 dark:hover:bg-white/[0.05] transition"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        <span className="font-semibold text-xs text-slate-900 dark:text-white truncate">
                          {section.name}
                        </span>
                      </div>

                      <div
                        className="flex items-center gap-2 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                          {tickedCount}/{section.boxes.length}
                        </span>
                        <button
                          onClick={() => toggleWholeSection(section.id, !allTicked)}
                          className={`px-2 py-0.5 rounded-[4px] text-[10px] font-semibold transition ${
                            allTicked
                              ? "text-rose-500 hover:bg-rose-500/10"
                              : "text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10"
                          }`}
                        >
                          {allTicked ? "Clear" : "Select All"}
                        </button>
                      </div>
                    </div>

                    {/* Section Boxes Grid */}
                    {isExpanded && (
                      <div className="p-2.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {section.boxes.map((box) => {
                          const checked = !!secState[box.key];
                          return (
                            <label
                              key={box.key}
                              title={box.description}
                              className={`flex items-center gap-2 px-2.5 py-2 rounded-[4px] border cursor-pointer transition ${
                                checked
                                  ? "bg-orange-500/10 border-orange-500/40 text-slate-900 dark:text-white"
                                  : "bg-white dark:bg-slate-900/60 border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-white/20"
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleBox(section.id, box.key)}
                                className="w-3.5 h-3.5 rounded accent-orange-500 cursor-pointer shrink-0"
                              />
                              <span className="text-[11px] font-medium truncate">
                                {box.label}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Compact Footer */}
            <div className="flex justify-end items-center gap-2 px-4 py-2.5 border-t border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-black/25 shrink-0">
              <button
                onClick={() => setSelectedAccount(null)}
                className="px-3 py-1.5 rounded-[4px] bg-slate-200 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300 hover:opacity-90 transition"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveAccount}
                disabled={saving}
                className="px-3.5 py-1.5 rounded-[4px] bg-gradient-to-r from-orange-500 to-rose-500 hover:from-orange-600 hover:to-rose-600 text-xs font-semibold text-white transition flex items-center gap-1.5 disabled:opacity-60"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? "Saving..." : "Save"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Create New Staff / Management Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
          <div className="w-full max-w-md rounded-[4px] bg-white dark:bg-[#0c1222] border border-slate-200 dark:border-white/10 shadow-2xl text-slate-900 dark:text-white overflow-hidden">
            <div className="flex justify-between items-center border-b border-slate-200 dark:border-white/10 px-5 py-4">
              <div className="flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-orange-500" />
                <h3 className="text-sm font-bold">Create Staff / Management Account</h3>
              </div>
              <button
                onClick={() => setShowCreateModal(false)}
                className="p-1 rounded-[4px] text-slate-400 hover:text-slate-900 dark:hover:text-white transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateStaff} className="p-5 space-y-3.5 text-xs">
              {createError && (
                <div className="p-2.5 rounded-[4px] bg-rose-500/10 border border-rose-500/30 text-rose-500 text-[11px]">
                  {createError}
                </div>
              )}

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                  Account Tier
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setNewStaffForm((prev) => ({ ...prev, role: "staff" }))}
                    className={`py-2 px-3 rounded-[4px] border text-xs font-bold transition ${
                      newStaffForm.role === "staff"
                        ? "bg-cyan-500/15 border-cyan-500/40 text-cyan-600 dark:text-cyan-400"
                        : "bg-slate-50 dark:bg-black/30 border-slate-200 dark:border-white/10 text-slate-500"
                    }`}
                  >
                    Tier 3: Staff
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewStaffForm((prev) => ({ ...prev, role: "management" }))}
                    className={`py-2 px-3 rounded-[4px] border text-xs font-bold transition ${
                      newStaffForm.role === "management"
                        ? "bg-orange-500/15 border-orange-500/40 text-orange-600 dark:text-orange-400"
                        : "bg-slate-50 dark:bg-black/30 border-slate-200 dark:border-white/10 text-slate-500"
                    }`}
                  >
                    Tier 2: Management
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  value={newStaffForm.fullName}
                  onChange={(e) => setNewStaffForm((prev) => ({ ...prev, fullName: e.target.value }))}
                  placeholder="e.g. Usman Tariq"
                  className="w-full px-3 py-2 rounded-[4px] bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/10 focus:outline-none focus:border-orange-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                  Admin Login Username
                </label>
                <input
                  type="text"
                  required
                  value={newStaffForm.username}
                  onChange={(e) => setNewStaffForm((prev) => ({ ...prev, username: e.target.value }))}
                  placeholder="e.g. usman.staff"
                  className="w-full px-3 py-2 rounded-[4px] bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/10 focus:outline-none focus:border-orange-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                  Work Email
                </label>
                <input
                  type="email"
                  required
                  value={newStaffForm.email}
                  onChange={(e) => setNewStaffForm((prev) => ({ ...prev, email: e.target.value }))}
                  placeholder="e.g. usman@ekonnet.com"
                  className="w-full px-3 py-2 rounded-[4px] bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/10 focus:outline-none focus:border-orange-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                  Initial Password (min 6 chars)
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newStaffForm.password}
                  onChange={(e) => setNewStaffForm((prev) => ({ ...prev, password: e.target.value }))}
                  placeholder="••••••••"
                  className="w-full px-3 py-2 rounded-[4px] bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/10 focus:outline-none focus:border-orange-500"
                />
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 rounded-[4px] bg-slate-200 dark:bg-slate-800 font-semibold text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 rounded-[4px] bg-gradient-to-r from-orange-500 to-rose-500 text-white font-bold disabled:opacity-60"
                >
                  {creating ? "Creating..." : "Create & Assign Tasks"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
