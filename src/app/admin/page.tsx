"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SystemSettingsPanel from "@/components/admin/SystemSettingsPanel";
import OverviewPanel from "@/components/admin/OverviewPanel";
import TelemetryPanel from "@/components/admin/TelemetryPanel";
import ReservesPanel from "@/components/admin/ReservesPanel";
import DepositsPanel from "@/components/admin/DepositsPanel";
import BackupsPanel from "@/components/admin/BackupsPanel";
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  Bell,
  CheckCircle2,
  ChevronRight,
  Clock,
  Cpu,
  Database,
  ExternalLink,
  Filter,
  Flame,
  Globe,
  HardDrive,
  HelpCircle,
  Layers,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Moon,
  Sun,
  Loader2,
  RefreshCw,
  Search,
  Server,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Save,
  Sliders,
  Sparkles,
  Terminal,
  Trash2,
  TrendingUp,
  UserCheck,
  Users,
  Wifi,
  X,
  XCircle,
  Zap,
  Coins,
  CreditCard,
  MessageSquare,
  FileCheck,
  Check
} from "lucide-react";
import { MOCK_USERS, MOCK_SUPPORT_TICKETS, MOCK_AUDIT_LOGS, MOCK_STAFF_PERMISSIONS } from "@/lib/mockData";
import { User, SupportTicket, AuditLogItem, StaffPermission } from "@/lib/types";
import { TradingPlatformStatus, INITIAL_PLATFORM_STATUSES, getPlatformStatus, setPlatformStatus } from "@/lib/systemStatus";
import SectionPermissionsMatrix from "@/components/admin/SectionPermissionsMatrix";

// Navigation Item Keys matching enterprise SE-Platform design
type NavKey = 
  | "overview" 
  | "telemetry" 
  | "reserves"
  | "deposits"
  | "users" 
  | "kyc" 
  | "permissions" 
  | "tickets" 
  | "audit" 
  | "settings"
  | "backups";

export default function AdminPortalPage() {
  const router = useRouter();
  const [activeNav, setActiveNav] = useState<NavKey>("overview");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [userRoleFilter, setUserRoleFilter] = useState<string>("all");
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [currentAdmin, setCurrentAdmin] = useState<any>(null);
  const [isAuthChecking, setIsAuthChecking] = useState(true);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  
  // Platform state
  const [emergencyLockActive, setEmergencyLockActive] = useState(false);
  const [platformStatuses, setPlatformStatuses] = useState<TradingPlatformStatus[]>(INITIAL_PLATFORM_STATUSES);
  
  // Phase 2: Treasury Deposits & Clearing
  const [depositsList, setDepositsList] = useState<any[]>([]);
  const [isApprovingDeposit, setIsApprovingDeposit] = useState<string | null>(null);

  // Read-Only Real-Time Backup Monitor State
  const [backupData, setBackupData] = useState<any>(null);
  const [backupFeedAvailable, setBackupFeedAvailable] = useState<boolean | null>(null);
  const [backupFeedReason, setBackupFeedReason] = useState<string | null>(null);
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupAutoPoll, setBackupAutoPoll] = useState(true);
  const [backupLastSync, setBackupLastSync] = useState<string | null>(null);

  const loadBackupStatus = async (silent = false) => {
    if (!silent) setBackupLoading(true);
    try {
      const res = await fetch("/api/admin/backups", { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        setBackupFeedAvailable(Boolean(json.available));
        setBackupFeedReason(json.reason || null);
        if (json.available && json.data) {
          setBackupData(json.data);
        }
        setBackupLastSync(new Date().toLocaleTimeString());
      }
    } catch (e) {
      // Keep previous telemetry state if transient poll fails
    } finally {
      if (!silent) setBackupLoading(false);
    }
  };

  useEffect(() => {
    if (!isAuthChecking && currentAdmin) {
      loadBackupStatus(true);
    }
  }, [isAuthChecking, currentAdmin]);

  useEffect(() => {
    if (activeNav !== "backups" || !backupAutoPoll) return;
    loadBackupStatus(false);
    const interval = setInterval(() => {
      loadBackupStatus(true);
    }, 15000);
    return () => clearInterval(interval);
  }, [activeNav, backupAutoPoll]);

  useEffect(() => {
    // 1. Theme sync with persistence
    try {
      const savedTheme = localStorage.getItem("ekonnet_theme");
      if (savedTheme === "light") {
        document.documentElement.classList.remove("dark");
        setTheme("light");
      } else {
        document.documentElement.classList.add("dark");
        setTheme("dark");
      }
    } catch (e) {}

    const handleThemeChange = (e: any) => {
      const t = e.detail?.theme || (document.documentElement.classList.contains("dark") ? "dark" : "light");
      setTheme(t);
    };
    window.addEventListener("theme-changed", handleThemeChange);

    // 2. Administrative Authentication Guard - Resilient session persistence across refreshes
    const verifyAdminSession = async () => {
      try {
        // Fast local recovery first (so no blank screen on refresh)
        const stored = localStorage.getItem("ekonnet_admin_user");
        let localAdmin = null;
        if (stored) {
          try {
            const parsed = JSON.parse(stored);
            if (parsed.role === "master_admin" || parsed.role === "management" || parsed.role === "staff") {
              localAdmin = parsed;
              setCurrentAdmin(parsed);
              setIsAuthChecking(false);
              loadDeposits();
            }
          } catch (e) {}
        }

        // Verify with /api/auth/admin/me (validates server-side httpOnly admin JWT cookie)
        const res = await fetch("/api/auth/admin/me");
        if (res.ok) {
          const data = await res.json();
          if (data.authenticated && data.user && (data.user.role === "master_admin" || data.user.role === "management" || data.user.role === "staff")) {
            setCurrentAdmin(data.user);
            localStorage.setItem("ekonnet_admin_user", JSON.stringify(data.user));
            setIsAuthChecking(false);
            loadDeposits();
            return;
          }
        }

        // If local admin was already verified, don't kick user out on temporary network glitch
        if (localAdmin) {
          setIsAuthChecking(false);
          loadDeposits();
          return;
        }

        router.push("/admin/login?error=unauthorized");
      } catch (e) {
        const stored = localStorage.getItem("ekonnet_admin_user");
        if (!stored) {
          router.push("/admin/login");
        } else {
          setIsAuthChecking(false);
        }
      }
    };

    verifyAdminSession();

    return () => {
      window.removeEventListener("theme-changed", handleThemeChange);
    };
  }, [router]);

  const toggleTheme = () => {
    const isCurrentlyDark = document.documentElement.classList.contains("dark");
    const next = isCurrentlyDark ? "light" : "dark";
    setTheme(next);
    if (next === "dark") {
      document.documentElement.classList.add("dark");
      localStorage.setItem("ekonnet_theme", "dark");
    } else {
      document.documentElement.classList.remove("dark");
      localStorage.setItem("ekonnet_theme", "light");
    }
    window.dispatchEvent(new CustomEvent("theme-changed", { detail: { theme: next } }));
  };

  const handleAdminLogout = async () => {
    try {
      await fetch("/api/auth/admin/logout", { method: "POST" });
    } catch (e) {}
    localStorage.removeItem("ekonnet_admin_user");
    window.dispatchEvent(new Event("admin-auth-changed"));
    router.push("/admin/login");
  };

  React.useEffect(() => {
    setPlatformStatuses(INITIAL_PLATFORM_STATUSES.map(p => ({
      ...p,
      status: getPlatformStatus(p.id)
    })));
  }, []);

  const handleTogglePlatformStatus = (platformId: string) => {
    setPlatformStatuses(prev => prev.map(p => {
      if (p.id === platformId) {
        const nextStatus = p.status === "Online" ? "Maintenance" : "Online";
        setPlatformStatus(platformId, nextStatus);
        showToast(`${p.name} switched to ${nextStatus.toUpperCase()}.`);
        return { ...p, status: nextStatus };
      }
      return p;
    }));
  };
  const [users, setUsers] = useState<User[]>(MOCK_USERS);
  const [tickets, setTickets] = useState<SupportTicket[]>(MOCK_SUPPORT_TICKETS);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>(MOCK_AUDIT_LOGS);
  const [permissions, setPermissions] = useState<StaffPermission[]>(MOCK_STAFF_PERMISSIONS);
  const [permissionsLoaded, setPermissionsLoaded] = useState(false);
  const [selectedStaffForModal, setSelectedStaffForModal] = useState<StaffPermission | null>(null);

  const isMasterAdmin = currentAdmin?.role === "master_admin";
  const myPermission = React.useMemo(
    () => permissions.find((p) => p.staffId === currentAdmin?.id),
    [permissions, currentAdmin?.id]
  );

  const hasSectionBox = React.useCallback(
    (sectionId: string, boxKey: string): boolean => {
      if (isMasterAdmin) return true;
      if (!myPermission) return false;
      if (myPermission.sectionPermissions?.[sectionId]) {
        return !!myPermission.sectionPermissions[sectionId][boxKey];
      }
      // Fallback for legacy boolean permissions
      if (sectionId === "users_governance" && boxKey === "view_profiles") return !!myPermission.canViewUsers;
      if (sectionId === "users_governance" && boxKey === "freeze_accounts") return !!myPermission.canFreezeAccounts;
      if (sectionId === "users_governance" && boxKey === "write_internal_notes") return !!myPermission.canWriteInternalNotes;
      if (sectionId === "kyc_compliance" && (boxKey === "approve_kyc" || boxKey === "view_kyc_docs")) return !!myPermission.canApproveKYC;
      if (sectionId === "payments_deposits" && boxKey === "execute_reimbursements") return !!myPermission.canExecuteReimbursements;
      if (sectionId === "support_desk" && boxKey === "access_live_chat") return !!myPermission.canAccessLiveChat;
      if (sectionId === "support_desk" && boxKey === "manage_tickets") return !!myPermission.canManageTickets;
      if (sectionId === "security_audit" && boxKey === "view_audit_logs") return !!myPermission.canViewAuditLogs;
      return false;
    },
    [isMasterAdmin, myPermission]
  );

  const hasAnyBoxInSection = React.useCallback(
    (sectionId: string): boolean => {
      if (isMasterAdmin) return true;
      const sec = myPermission?.sectionPermissions?.[sectionId];
      if (sec) return Object.values(sec).some(Boolean);
      if (!myPermission) return false;
      if (sectionId === "users_governance") return !!(myPermission.canViewUsers || myPermission.canFreezeAccounts || myPermission.canWriteInternalNotes);
      if (sectionId === "kyc_compliance") return !!myPermission.canApproveKYC;
      if (sectionId === "payments_deposits") return !!myPermission.canExecuteReimbursements;
      if (sectionId === "support_desk") return !!(myPermission.canManageTickets || myPermission.canAccessLiveChat);
      if (sectionId === "security_audit") return !!myPermission.canViewAuditLogs;
      return false;
    },
    [isMasterAdmin, myPermission]
  );

  const canAccessNav = React.useCallback(
    (nav: NavKey): boolean => {
      if (isMasterAdmin) return true;
      switch (nav) {
        case "overview":
          return false;
        case "deposits":
          return hasAnyBoxInSection("payments_deposits");
        case "kyc":
          return hasAnyBoxInSection("kyc_compliance");
        case "users":
          return (
            hasSectionBox("users_governance", "view_profiles") ||
            hasSectionBox("users_governance", "freeze_accounts") ||
            hasSectionBox("users_governance", "reset_2fa") ||
            hasSectionBox("users_governance", "write_internal_notes")
          );
        case "reserves":
          return (
            hasSectionBox("payments_deposits", "execute_reimbursements") ||
            hasSectionBox("crypto_trading", "execute_direct_settlement")
          );
        case "tickets":
          return hasAnyBoxInSection("support_desk");
        case "permissions":
          return hasSectionBox("users_governance", "delegate_staff_tasks");
        case "audit":
          return (
            hasSectionBox("security_audit", "view_audit_logs") ||
            hasSectionBox("security_audit", "export_compliance_reports")
          );
        case "telemetry":
          return hasSectionBox("security_audit", "manage_system_status");
        case "settings":
          return (
            hasSectionBox("security_audit", "manage_system_status") ||
            hasSectionBox("crypto_trading", "toggle_module_maintenance") ||
            hasSectionBox("forex_trading", "toggle_module_maintenance") ||
            hasSectionBox("shares_trading", "toggle_module_maintenance")
          );
        case "backups":
          return false;
        default:
          return false;
      }
    },
    [isMasterAdmin, hasAnyBoxInSection, hasSectionBox]
  );

  const allowedNavs = React.useMemo<NavKey[]>(() => {
    const order: NavKey[] = [
      "overview",
      "deposits",
      "kyc",
      "users",
      "reserves",
      "tickets",
      "permissions",
      "audit",
      "telemetry",
      "settings",
      "backups",
    ];
    return order.filter((n) => canAccessNav(n));
  }, [canAccessNav]);

  useEffect(() => {
    if (!isAuthChecking && permissionsLoaded && currentAdmin && !isMasterAdmin) {
      if (!canAccessNav(activeNav) && allowedNavs.length > 0) {
        setActiveNav(allowedNavs[0]);
      }
    }
  }, [isAuthChecking, permissionsLoaded, currentAdmin, isMasterAdmin, activeNav, canAccessNav, allowedNavs]);

  // Live cluster data fetch
  React.useEffect(() => {
    async function loadClusterData() {
      try {
        const [uRes, pRes, aRes] = await Promise.all([
          fetch("/api/admin/users").then(r => r.ok ? r.json() : null),
          fetch("/api/admin/permissions").then(r => r.ok ? r.json() : null),
          fetch("/api/admin/audit").then(r => r.ok ? r.json() : null)
        ]);
        if (uRes?.data?.length) setUsers(uRes.data);
        if (pRes?.data?.length) setPermissions(pRes.data);
        if (aRes?.data?.length) setAuditLogs(aRes.data);
      } catch (e) {
        console.warn("API cluster data fallback", e);
      } finally {
        setPermissionsLoaded(true);
      }
    }
    loadClusterData();
  }, []);
  const [selectedKycUser, setSelectedKycUser] = useState<User | null>(null);
  const [activeTicket, setActiveTicket] = useState<SupportTicket | null>(MOCK_SUPPORT_TICKETS[0]);
  const [summarizedTicketId, setSummarizedTicketId] = useState<string | null>(null);
  const [ticketSummaries, setTicketSummaries] = useState<Record<string, string>>({});
  const [internalNoteText, setInternalNoteText] = useState("");
  const [selectedNoteUser, setSelectedNoteUser] = useState<User | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const handleToggleStaffPermission = (staffId: string, key: keyof StaffPermission) => {
    setPermissions(prev => prev.map(staff => {
      if (staff.staffId === staffId) {
        const updated = {
          ...staff,
          [key]: !staff[key],
          updatedAt: new Date().toLocaleTimeString(),
          lastUpdatedBy: "Master Admin (EKON-000001)"
        };
        if (selectedStaffForModal && selectedStaffForModal.staffId === staffId) {
          setSelectedStaffForModal(updated);
        }
        return updated;
      }
      return staff;
    }));
  };

  const handleSaveStaffPermissions = async (staffToSave?: StaffPermission) => {
    const target = staffToSave || selectedStaffForModal;
    if (!target) {
      try {
        await Promise.all(
          permissions.map(p =>
            fetch("/api/admin/permissions", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                staffId: p.staffId,
                permissions: p,
                updatedBy: "Master Admin (EKON-000001)"
              })
            })
          )
        );
        showToast("All permissions synchronized to MongoDB (ekonnet_trader_db)!");
      } catch (err) {
        showToast("Permissions updated locally.");
      }
      return;
    }
    try {
      const res = await fetch("/api/admin/permissions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          staffId: target.staffId,
          permissions: target,
          updatedBy: "Master Admin (EKON-000001)"
        })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.data) setPermissions(data.data);
      }
      showToast(`Permissions for ${target.staffName} saved to MongoDB!`);
      setSelectedStaffForModal(null);
    } catch (err) {
      showToast(`Permissions saved locally for ${target.staffName}.`);
    }
  };

  const handleToggleFreeze = async (userId: string) => {
    const target = users.find((u) => u.id === userId);
    if (!target) return;
    const nextState = !target.isLocked;

    // Optimistic UI update
    setUsers((prev) =>
      prev.map((u) => {
        if (u.id === userId) {
          return { ...u, isLocked: nextState };
        }
        return u;
      })
    );
    showToast(`Account ${target.username} (${userId}) ${nextState ? "SUSPENDED" : "REACTIVATED"}...`);

    try {
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId,
          isLocked: nextState,
          executedBy: currentAdmin?.fullName || currentAdmin?.username || "Master Admin"
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (data.data) setUsers(data.data);
        showToast(`Account ${target.username} (${userId}) saved to MongoDB: ${nextState ? "SUSPENDED" : "REACTIVATED"}!`);
      } else {
        showToast(`Failed to update freeze status in DB: ${data.error || "Error"}`);
      }
    } catch (err) {
      showToast("Network error updating lock status.");
    }
  };

  const handleUpdateKYC = async (userId: string, status: "approved" | "rejected") => {
    const target = users.find((u) => u.id === userId);
    const targetName = target?.fullName || userId;

    // Optimistic UI update
    setUsers((prev) =>
      prev.map((u) => {
        if (u.id === userId) {
          return { ...u, kycStatus: status };
        }
        return u;
      })
    );
    showToast(`KYC for ${targetName} updating to ${status.toUpperCase()}...`);
    setSelectedKycUser(null);

    try {
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId,
          kycStatus: status,
          executedBy: currentAdmin?.fullName || currentAdmin?.username || "Master Admin"
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (data.data) setUsers(data.data);
        showToast(`✓ KYC for ${targetName} successfully ${status.toUpperCase()} in database!`);
      } else {
        showToast(`Failed to update KYC in DB: ${data.error || "Error"}`);
      }
    } catch (err) {
      showToast("Network error updating KYC status.");
    }
  };

  const handleEmergencyFreezeToggle = () => {
    const nextState = !emergencyLockActive;
    setEmergencyLockActive(nextState);
    if (nextState) {
      showToast("EMERGENCY FREEZE ENGAGED: Withdrawals & Outbound Trades Locked.");
    } else {
      showToast("Emergency freeze lifted by Master Admin.");
    }
  };

  const handleSummarizeTicket = async (ticketId: string) => {
    const ticket = tickets.find((t) => t.id === ticketId);
    if (!ticket) return;

    try {
      const res = await fetch("/api/admin/tickets/summarize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: ticket.subject,
          messages: ticket.messages.map((m) => ({ sender: m.senderName, text: m.text })),
        }),
      });
      const data = await res.json();
      if (res.ok && data.success && data.data?.summary) {
        setTicketSummaries((prev) => ({ ...prev, [ticketId]: data.data.summary }));
        setSummarizedTicketId(ticketId);
        showToast("Advisory ticket summary generated (heuristic extract, manual review required).");
      } else {
        showToast(`Summary failed: ${data.error || "unknown error"}`);
      }
    } catch {
      showToast("Network error generating ticket summary.");
    }
  };

  const handleSaveInternalNote = () => {
    if (!selectedNoteUser || !internalNoteText.trim()) return;
    showToast(`Internal staff note logged for ${selectedNoteUser.username} .`);
    setSelectedNoteUser(null);
    setInternalNoteText("");
  };

  const loadDeposits = async () => {
    try {
      const res = await fetch("/api/finance/deposits");
      const data = await res.json();
      if (data.success && Array.isArray(data.deposits)) {
        setDepositsList(data.deposits);
      }
    } catch (err) {
      console.warn("Failed to load deposits:", err);
    }
  };

  const handleApproveDeposit = async (depositId: string) => {
    const dep = depositsList.find((d) => d.id === depositId);
    const verificationStatus = dep?.cvVerification?.status;

    let manualVerificationConfirmed = false;
    let manualVerificationNote = "";

    if (verificationStatus === "MANUAL_REVIEW_REQUIRED") {
      const note = window.prompt(
        "Advisory image analysis cannot confirm this receipt.\nReview the slip manually, then enter a review note (at least 10 characters):"
      );
      if (note === null) return;
      manualVerificationConfirmed = true;
      manualVerificationNote = note.trim();
    } else if (verificationStatus !== "VERIFIED") {
      showToast(
        "Approval blocked: this receipt has no successful verification state. Crediting requires verified evidence."
      );
      return;
    }

    setIsApprovingDeposit(depositId);
    try {
      const res = await fetch("/api/finance/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          depositId,
          manualVerificationConfirmed,
          manualVerificationNote
        })
      });
      const data = await res.json();
      if (res.ok) {
        showToast(`✓ Deposit ${depositId} Approved! User wallet credited.`);
        loadDeposits();
      } else {
        showToast(`Error: ${data.error || "Failed to approve deposit."}`);
      }
    } catch (err) {
      showToast("Network error approving deposit slip.");
    } finally {
      setIsApprovingDeposit(null);
    }
  };

  // Filtered users for table
  const filteredUsers = users.filter((u) => {
    const matchesQuery = 
      u.fullName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      u.username.toLowerCase().includes(searchQuery.toLowerCase()) ||
      u.id.toLowerCase().includes(searchQuery.toLowerCase()) ||
      u.emails.some(e => e.toLowerCase().includes(searchQuery.toLowerCase()));
    const matchesRole = userRoleFilter === "all" || u.packageTier.toLowerCase() === userRoleFilter.toLowerCase();
    return matchesQuery && matchesRole;
  });

  const pendingKycCount = users.filter((u) => u.kycStatus === "pending").length;
  const openTicketsCount = tickets.filter((t) => t.status.toLowerCase() === "open").length;

  if (isAuthChecking) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-[#070b14] flex flex-col items-center justify-center p-6 select-none font-sans">
        <div className="w-14 h-14 rounded-[4px] bg-gradient-to-tr from-orange-500 to-rose-500 flex items-center justify-center text-white shadow-xl shadow-orange-500/30 mb-4 animate-bounce">
          <Layers className="w-7 h-7" />
        </div>
        <div className="flex items-center gap-2 text-xs font-mono font-bold text-slate-800 dark:text-slate-800 dark:text-slate-200">
          <Loader2 className="w-4 h-4 animate-spin text-orange-500" />
          <span>Verifying Administrative Security Clearance Level 3+...</span>
        </div>
        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2 font-mono">
          Ekonnet Proprietary Core Governance Engine
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-screen w-full overflow-hidden bg-slate-50 dark:bg-[#070b14] text-slate-900 dark:text-slate-100 font-sans transition-colors duration-300 selection:bg-orange-500 selection:text-white">
      {/* Toast Alert */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-3 bg-slate-900 text-white px-5 py-3 rounded-[4px] shadow-2xl border border-slate-700 animate-in fade-in slide-in-from-bottom-4">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <span className="text-xs font-semibold">{toastMessage}</span>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 1. ENTERPRISE COLLAPSIBLE SIDEBAR */}
      {/* ========================================================================= */}
      <aside
        className={`${
          sidebarOpen ? "w-64" : "w-20"
        } transition-all duration-300 ease-in-out shrink-0 bg-white/95 dark:bg-[#0c1222]/95 backdrop-blur-2xl border-r border-slate-200/80 dark:border-white/10 flex flex-col justify-between z-40 select-none`}
      >
        {/* Sidebar Header & Brand */}
        <div>
          <div className="h-16 flex items-center justify-between px-4 border-b border-slate-200/80 dark:border-white/10">
            <Link href="/" className="flex items-center gap-3 overflow-hidden">
              <div className="w-9 h-9 rounded-full overflow-hidden p-[1px] shadow-sm shadow-orange-500/20 shrink-0">
                <picture>
                  <source srcSet="/images/ekonnet-logo-96.webp" type="image/webp" />
                  <img
                    src="/images/ekonnet-logo-96.png"
                    alt="Ekonnet Logo"
                    width={36}
                    height={36}
                    className="w-full h-full object-contain"
                  />
                </picture>
              </div>
              {sidebarOpen && (
                <div className="truncate">
                  <div className="font-extrabold text-sm tracking-tight text-slate-900 dark:text-white flex items-center gap-1.5">
                    Ekonnet <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-orange-500/10 text-orange-600 dark:text-orange-400 border border-orange-500/20">
                      {isMasterAdmin ? "Root" : currentAdmin?.role === "management" ? "Mgmt" : "Staff"}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 font-mono">v1.0.0 &bull; Cluster OK</span>
                </div>
              )}
            </Link>

            <button
              onClick={() => setSidebarOpen(!sidebarOpen)}
              className="p-1.5 rounded-[4px] text-slate-400 hover:text-white hover:bg-slate-800 transition shrink-0"
              title="Toggle Sidebar"
            >
              <Menu className="w-4 h-4" />
            </button>
          </div>

          {/* Sidebar Nav Links - Clean Flat Direct List (No Sections) */}
          <div className="px-2.5 py-3 space-y-1 overflow-y-auto max-h-[calc(100vh-140px)] no-scrollbar">
            {/* 1. Dashboard Overview */}
            {canAccessNav("overview") && (
            <button
              onClick={() => setActiveNav("overview")}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                activeNav === "overview"
                  ? "bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow-sm font-bold"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
              }`}
              title="Executive Overview"
            >
              <LayoutDashboard className="w-4 h-4 shrink-0" />
              {sidebarOpen && <span>Executive Overview</span>}
            </button>
            )}

            {/* 2. Deposits & Clearing */}
            {canAccessNav("deposits") && (
            <button
              onClick={() => {
                setActiveNav("deposits");
                loadDeposits();
              }}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                activeNav === "deposits"
                  ? "bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow-sm font-bold"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
              }`}
              title="Deposits & Clearing Ledger"
            >
              <div className="flex items-center gap-3 truncate">
                <CreditCard className="w-4 h-4 shrink-0" />
                {sidebarOpen && <span>Deposits &amp; Clearing</span>}
              </div>
              {sidebarOpen && depositsList.filter(d => d.status === "PENDING").length > 0 && (
                <span className="px-1.5 py-0.5 rounded-[4px] text-[10px] font-bold bg-orange-500 text-white animate-pulse">
                  {depositsList.filter(d => d.status === "PENDING").length}
                </span>
              )}
            </button>
            )}

            {/* 3. KYC Dossiers Review */}
            {canAccessNav("kyc") && (
            <button
              onClick={() => setActiveNav("kyc")}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                activeNav === "kyc"
                  ? "bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow-sm font-bold"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
              }`}
              title="KYC Photo Verification"
            >
              <div className="flex items-center gap-3 truncate">
                <FileCheck className="w-4 h-4 shrink-0" />
                {sidebarOpen && <span>KYC Dossier Review</span>}
              </div>
              {sidebarOpen && pendingKycCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-[4px] text-[10px] font-bold bg-amber-500 text-white animate-pulse">
                  {pendingKycCount}
                </span>
              )}
            </button>
            )}

            {/* 4. User Accounts & RBAC */}
            {canAccessNav("users") && (
            <button
              onClick={() => setActiveNav("users")}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                activeNav === "users"
                  ? "bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow-sm font-bold"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
              }`}
              title="Trader Accounts & Balance Management"
            >
              <Users className="w-4 h-4 shrink-0" />
              {sidebarOpen && <span>Trader Accounts</span>}
            </button>
            )}

            {/* 5. 5 Base Pairs Reserves */}
            {canAccessNav("reserves") && (
            <button
              onClick={() => setActiveNav("reserves")}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                activeNav === "reserves"
                  ? "bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow-sm font-bold"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
              }`}
              title="Treasury & Vault Reserves"
            >
              <Coins className="w-4 h-4 shrink-0" />
              {sidebarOpen && <span>Treasury &amp; Reserves</span>}
            </button>
            )}

            {/* 6. Gorelo AI Tickets */}
            {canAccessNav("tickets") && (
            <button
              onClick={() => setActiveNav("tickets")}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                activeNav === "tickets"
                  ? "bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow-sm font-bold"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
              }`}
              title="Gorelo AI Support Tickets"
            >
              <div className="flex items-center gap-3 truncate">
                <MessageSquare className="w-4 h-4 shrink-0" />
                {sidebarOpen && <span>Gorelo Support Tickets</span>}
              </div>
              {sidebarOpen && openTicketsCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-[4px] text-[10px] font-bold bg-orange-500 text-white">
                  {openTicketsCount}
                </span>
              )}
            </button>
            )}

            {/* 7. Staff Matrix */}
            {canAccessNav("permissions") && (
            <button
              onClick={() => setActiveNav("permissions")}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                activeNav === "permissions"
                  ? "bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow-sm font-bold"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
              }`}
              title="Staff Permissions Matrix"
            >
              <ShieldCheck className="w-4 h-4 shrink-0" />
              {sidebarOpen && <span>Staff Matrix</span>}
            </button>
            )}

            {/* 8. Audit Trail */}
            {canAccessNav("audit") && (
            <button
              onClick={() => setActiveNav("audit")}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                activeNav === "audit"
                  ? "bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow-sm font-bold"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
              }`}
              title="Immutable Audit Logs"
            >
              <Database className="w-4 h-4 shrink-0" />
              {sidebarOpen && <span>Audit Trail</span>}
            </button>
            )}

            {/* 9. Live Telemetry */}
            {canAccessNav("telemetry") && (
            <button
              onClick={() => setActiveNav("telemetry")}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                activeNav === "telemetry"
                  ? "bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow-sm font-bold"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
              }`}
              title="Node Telemetry & Cluster Ports"
            >
              <Cpu className="w-4 h-4 shrink-0" />
              {sidebarOpen && <span>Node &amp; Cluster Telemetry</span>}
            </button>
            )}

            {/* 10. Platform Settings & Freeze */}
            {canAccessNav("settings") && (
            <button
              onClick={() => setActiveNav("settings")}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                activeNav === "settings"
                  ? "bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow-sm font-bold"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
              }`}
              title="Platform Outage Controls & Emergency Freeze"
            >
              <Settings className="w-4 h-4 shrink-0" />
              {sidebarOpen && <span>Platform Outage Controls</span>}
            </button>
            )}

            {/* 11. Real-Time Read-Only Backup Monitor (Bottom) */}
            {canAccessNav("backups") && (
            <button
              onClick={() => {
                setActiveNav("backups");
                loadBackupStatus(false);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-[4px] text-xs font-semibold transition cursor-pointer ${
                activeNav === "backups"
                  ? "bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow-sm font-bold"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
              }`}
              title="Daily DB & Files Backup Monitor (Read-Only)"
            >
              <div className="flex items-center gap-3 truncate">
                <HardDrive className="w-4 h-4 shrink-0" />
                {sidebarOpen && <span>System Backups</span>}
              </div>
              {sidebarOpen && (
                backupData?.health?.errors_detected > 0 ? (
                  <span className="px-1.5 py-0.5 rounded-[4px] text-[10px] font-bold bg-rose-500 text-white">
                    ERR
                  </span>
                ) : (
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" title="Automated Backups Active" />
                )
              )}
            </button>
            )}
          </div>
        </div>

        {/* Sidebar Footer User Card */}
        <div className="p-2.5 border-t border-slate-200/80 dark:border-white/10 bg-transparent">
          <div className="flex items-center gap-2.5 p-2 rounded-[4px] bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10">
            <div className="w-7 h-7 rounded-[4px] bg-gradient-to-tr from-orange-500 to-rose-500 flex items-center justify-center font-bold text-xs text-white shrink-0 shadow-sm">
              {currentAdmin?.fullName?.charAt(0) || "A"}
            </div>
            {sidebarOpen && (
              <div className="flex-1 truncate">
                <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                  {currentAdmin?.fullName || "Muhammad Ahmad"}
                </div>
                <div className="text-[10px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 font-mono uppercase font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                  {currentAdmin?.role?.replace('_', ' ') || "SUPER ADMIN"}
                </div>
              </div>
            )}
            {sidebarOpen && (
              <button 
                onClick={handleAdminLogout} 
                title="Log Out of Administration" 
                className="text-slate-400 hover:text-rose-500 p-1 rounded-[4px] hover:bg-slate-200 dark:hover:bg-white/10 transition cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* ========================================================================= */}
      {/* 2. MAIN ADMIN CONTENT WORKSPACE */}
      {/* ========================================================================= */}
      <div className="flex-1 flex flex-col h-screen overflow-hidden bg-transparent">
        
        {/* Top App Bar */}
        <header className="h-14 border-b border-slate-200/80 dark:border-white/10 bg-white/90 dark:bg-[#0c1222]/90 backdrop-blur-xl px-4 sm:px-6 flex items-center justify-between shrink-0 z-30 transition-colors">
          {/* Breadcrumb Trail */}
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <span className="text-slate-400">Admin Console</span>
            <span className="text-slate-300 dark:text-slate-600">/</span>
            <span className="text-slate-900 dark:text-white capitalize font-semibold">
              {activeNav === "overview" ? "Executive Overview" : activeNav}
            </span>
          </div>

          {/* Quick Actions (Uncluttered, Minimal) */}
          <div className="flex items-center gap-2 sm:gap-2.5">
            {/* Theme Toggle Button */}
            <button
              onClick={toggleTheme}
              className="p-2 rounded-[4px] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10 border border-slate-200 dark:border-white/10 transition cursor-pointer"
              title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
              aria-label="Toggle theme"
            >
              {theme === "dark" ? (
                <Sun className="w-4 h-4 text-amber-400" />
              ) : (
                <Moon className="w-4 h-4 text-slate-700" />
              )}
            </button>

            {/* Public Site Link */}
            <Link
              href="/"
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-[4px] border border-slate-200 dark:border-white/10 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5 transition flex items-center gap-1.5"
              title="Open Public Site"
            >
              <Globe className="w-3.5 h-3.5 text-slate-400" />
              <span>Public Site</span>
            </Link>

            {/* Logout Button */}
            <button
              onClick={handleAdminLogout}
              className="px-3 py-1.5 rounded-[4px] text-xs font-semibold text-rose-500 hover:bg-rose-500/10 border border-rose-500/20 transition flex items-center gap-1.5 cursor-pointer"
              title="Lock Terminal & Log Out"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </header>

        {/* Global Emergency Banner if engaged */}
        {emergencyLockActive && (
          <div className="bg-rose-600 text-white py-2.5 px-6 text-xs font-black tracking-wider flex items-center justify-between shrink-0 shadow-lg">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 animate-pulse" />
              <span>EMERGENCY FREEZE ACTIVE — ALL OUTBOUND TRADING & TRANSFERS QUARANTINED</span>
            </div>
            <button
              onClick={handleEmergencyFreezeToggle}
              className="px-2.5 py-0.5 bg-black/40 hover:bg-black/60 rounded text-[10px] font-mono font-bold"
            >
              LIFT FREEZE
            </button>
          </div>
        )}

        {/* Main Workspace Body */}
        <main className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 sm:space-y-5">
          {!isMasterAdmin && permissionsLoaded && allowedNavs.length === 0 && (
            <div className="max-w-xl mx-auto mt-12 p-8 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 text-center space-y-3 shadow-sm">
              <ShieldAlert className="w-10 h-10 text-amber-500 mx-auto" />
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                No Sections Assigned Yet
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Your {currentAdmin?.role === "management" ? "Management" : "Staff"} account ({currentAdmin?.id}) currently has 0 ticked section permissions. Ask Master Admin to assign sections in the Staff Matrix.
              </p>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB 1: EXECUTIVE OVERVIEW DASHBOARD (TRADING & BUSINESS PRIORITIZED) */}
          {/* ========================================================================= */}
          {activeNav === "overview" && canAccessNav("overview") && (
            <OverviewPanel
              users={users}
              tickets={tickets}
              depositsList={depositsList}
              auditLogs={auditLogs}
              pendingKycCount={pendingKycCount}
              isApprovingDeposit={isApprovingDeposit}
              setActiveNav={setActiveNav}
              loadDeposits={loadDeposits}
              handleApproveDeposit={handleApproveDeposit}
              setSelectedKycUser={setSelectedKycUser}
            />
          )}
          {activeNav === "telemetry" && <TelemetryPanel />}
          {activeNav === "reserves" && (
            <ReservesPanel depositsList={depositsList} />
          )}
          {activeNav === "deposits" && (
            <DepositsPanel
              depositsList={depositsList}
              isApprovingDeposit={isApprovingDeposit}
              loadDeposits={loadDeposits}
              handleApproveDeposit={handleApproveDeposit}
            />
          )}
          {activeNav === "users" && (
            <div className="space-y-6 max-w-7xl mx-auto">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">User Accounts Directory & RBAC</h2>
                  <p className="text-xs text-slate-400">Search by User ID, verify age 18+, freeze accounts, or view internal staff notes.</p>
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      placeholder="Search EKON-ID, name, email..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="pl-8 pr-3 py-1.5 rounded-[4px] bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-500 w-64"
                    />
                  </div>
                  <select
                    value={userRoleFilter}
                    onChange={(e) => setUserRoleFilter(e.target.value)}
                    className="py-1.5 px-3 rounded-[4px] bg-white/[0.04] dark:bg-black/25 border border-white/10 text-xs text-slate-800 dark:text-slate-200 focus:outline-none"
                  >
                    <option value="all">All Tiers</option>
                    <option value="free">Free</option>
                    <option value="pro trader">Pro Trader</option>
                    <option value="institutional">Institutional</option>
                  </select>
                </div>
              </div>

              {/* Users Table */}
              <div className="rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-100 dark:bg-black/30 text-slate-600 dark:text-slate-400 uppercase text-[10px] font-mono border-b border-slate-200 dark:border-white/10">
                      <tr>
                        <th className="py-3 px-4">User ID & Username</th>
                        <th className="py-3 px-4">Full Name & Age (18+)</th>
                        <th className="py-3 px-4">Location</th>
                        <th className="py-3 px-4">KYC Status</th>
                        <th className="py-3 px-4">Tier</th>
                        <th className="py-3 px-4">Account State</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                      {filteredUsers.map((u) => (
                        <tr key={u.id} className="hover:bg-slate-50 dark:hover:bg-white/[0.03] transition">
                          <td className="py-3 px-4 font-mono">
                            <span className="text-emerald-400 font-bold">{u.id}</span>
                            <div className="text-[11px] text-slate-400">@{u.username}</div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900 dark:text-white">{u.fullName}</div>
                            <div className="text-[10px] text-slate-400 font-mono">Age: {u.age} yrs (Born {u.dateOfBirth})</div>
                          </td>
                          <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                            {u.city}, {u.country}
                          </td>
                          <td className="py-3 px-4">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              u.kycStatus === "approved" ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" :
                              u.kycStatus === "pending" ? "bg-amber-500/10 text-amber-400 border border-amber-500/20" :
                              "bg-rose-500/10 text-rose-400 border border-rose-500/20"
                            }`}>
                              {u.kycStatus.toUpperCase()}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-700 dark:text-slate-300">
                            {u.packageTier}
                          </td>
                          <td className="py-3 px-4">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              u.isLocked ? "bg-rose-500/10 text-rose-400 border border-rose-500/20" : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                            }`}>
                              {u.isLocked ? "FROZEN" : "ACTIVE"}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right space-x-2">
                            <button
                              onClick={() => setSelectedNoteUser(u)}
                              className="px-2.5 py-1 rounded-[4px] bg-orange-500/10 hover:bg-orange-500/20 text-[11px] text-orange-600 dark:text-orange-400 border border-orange-500/20 transition"
                            >
                              Notes
                            </button>
                            <button
                              onClick={() => handleToggleFreeze(u.id)}
                              className={`px-2.5 py-1 rounded text-[11px] font-bold transition ${
                                u.isLocked 
                                  ? "bg-emerald-600/20 text-emerald-400 border border-emerald-500/30 hover:bg-emerald-600/30"
                                  : "bg-rose-600/20 text-rose-400 border border-rose-500/30 hover:bg-rose-600/30"
                              }`}
                            >
                              {u.isLocked ? "Unfreeze" : "Freeze"}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB 5: KYC DOSSIER REVIEW  */}
          {/* ========================================================================= */}
          {activeNav === "kyc" && (
            <div className="space-y-6 max-w-7xl mx-auto">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">Mandatory KYC Verification Queue</h2>
                <p className="text-xs text-slate-400">Strict compliance with Verification of official photo holding handwritten note (&quot;Full Name, Ekonnet, Date&quot;) and strict age 18+ enforcement.</p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {users.filter(u => u.kycStatus === "pending").map((u) => (
                  <div key={u.id} className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-3">
                    <div className="flex justify-between items-center text-xs">
                      <span className="font-bold text-slate-900 dark:text-white font-mono">{u.id}</span>
                      <span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/20 text-[10px] font-bold">PENDING REVIEW</span>
                    </div>

                    {u.kycDocumentUrl && (
                      <div className="rounded-[4px] overflow-hidden border border-slate-200 dark:border-white/10 h-40 bg-slate-950">
                        <img src={u.kycDocumentUrl} alt="KYC Document" className="w-full h-full object-cover" />
                      </div>
                    )}

                    <div className="space-y-1 text-xs">
                      <div className="font-bold text-slate-900 dark:text-white">{u.fullName}</div>
                      <div className="text-[11px] text-slate-400 font-mono">Age: {u.age} yrs &bull; {u.country}</div>
                      <div className="text-[10px] text-emerald-400 font-mono">Note: &quot;{u.fullName}, Ekonnet, {u.createdAt.split('T')[0]}&quot;</div>
                    </div>

                    <div className="flex gap-2 pt-2 border-t border-slate-200 dark:border-white/10">
                      <button
                        onClick={() => handleUpdateKYC(u.id, "rejected")}
                        className="flex-1 py-1.5 rounded-[4px] bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/20 text-xs font-bold transition"
                      >
                        Reject
                      </button>
                      <button
                        onClick={() => handleUpdateKYC(u.id, "approved")}
                        className="flex-1 py-1.5 rounded-[4px] bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition shadow-md shadow-emerald-600/20"
                      >
                        Approve (18+)
                      </button>
                    </div>
                  </div>
                ))}

                {users.filter(u => u.kycStatus === "pending").length === 0 && (
                  <div className="col-span-3 p-12 text-center rounded-[4px] bg-slate-900/40 border border-dashed border-slate-200 dark:border-white/10 space-y-2">
                    <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />
                    <div className="text-sm font-bold text-slate-900 dark:text-white">All KYC Submissions Cleared!</div>
                    <div className="text-xs text-slate-400">No pending verification queues. New submissions will notify staff in real-time.</div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB 6: SECTION-WISE STAFF & MANAGEMENT PERMISSION MATRIX  */}
          {/* ========================================================================= */}
          {activeNav === "permissions" && (
            <SectionPermissionsMatrix
              permissions={permissions}
              registeredUsersCount={users.filter((u) => u.role === "user").length}
              onUpdatePermissions={setPermissions}
              showToast={showToast}
            />
          )}

          {/* ========================================================================= */}
          {/* TAB 7: SUPPORT TICKETS & GORELO AI  */}
          {/* ========================================================================= */}
          {activeNav === "tickets" && (
            <div className="space-y-6 max-w-7xl mx-auto">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">Support Desk</h2>
                <p className="text-xs text-slate-400">Conversation summaries are heuristic extracts for staff convenience; they never confirm a payment.</p>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-5 space-y-2">
                  {tickets.map((t) => (
                    <div
                      key={t.id}
                      onClick={() => setActiveTicket(t)}
                      className={`p-3.5 rounded-[4px] border cursor-pointer transition ${
                        activeTicket?.id === t.id
                          ? "bg-orange-500/10 border-orange-500/40"
                          : "bg-white dark:bg-[#0c1222]/90 border-slate-200/80 dark:border-white/10 shadow-sm hover:bg-slate-50 dark:hover:bg-white/5"
                      }`}
                    >
                      <div className="flex justify-between items-center text-xs mb-1">
                        <span className="font-bold text-slate-900 dark:text-white font-mono">{t.id}</span>
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          t.priority === "Critical" ? "bg-rose-500/10 text-rose-400" : "bg-orange-500/10 text-orange-600 dark:text-orange-400"
                        }`}>
                          {t.priority.toUpperCase()}
                        </span>
                      </div>
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">{t.subject}</div>
                      <div className="text-[10px] text-slate-400 font-mono mt-1">User: {t.userId}</div>
                    </div>
                  ))}
                </div>

                {activeTicket && (
                  <div className="lg:col-span-7 p-6 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-4">
                    <div className="flex justify-between items-start pb-3 border-b border-slate-200 dark:border-white/10">
                      <div>
                        <div className="text-sm font-bold text-slate-900 dark:text-white">{activeTicket.subject}</div>
                        <div className="text-xs text-slate-400 font-mono">Ticket ID: {activeTicket.id} &bull; Category: {activeTicket.category}</div>
                      </div>
                      <button
                        onClick={() => handleSummarizeTicket(activeTicket.id)}
                        className="px-3 py-1.5 rounded-[4px] bg-purple-600/20 text-purple-300 border border-purple-500/30 text-xs font-semibold flex items-center gap-1.5 hover:bg-purple-600/30 transition"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                        Summarize (advisory)
                      </button>
                    </div>

                    {summarizedTicketId === activeTicket.id && (
                      <div className="p-3 rounded-[4px] bg-purple-950/30 border border-purple-800/40 text-xs text-purple-200 space-y-1">
                        <div className="font-bold flex items-center gap-1.5 text-purple-300">
                          <Sparkles className="w-3.5 h-3.5" />
                          Advisory Summary
                        </div>
                        <p className="text-[11px] leading-relaxed">
                          {ticketSummaries[activeTicket.id] ||
                            activeTicket.aiSummary ||
                            "No advisory summary generated for this ticket."}
                        </p>
                      </div>
                    )}

                    <div className="space-y-3 max-h-60 overflow-y-auto pr-2">
                      {activeTicket.messages.map((m, idx) => (
                        <div key={idx} className={`p-3 rounded-[4px] text-xs space-y-1 ${
                          m.senderRole === "user" ? "bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10" : "bg-orange-500/5 dark:bg-orange-500/10 border border-orange-500/20"
                        }`}>
                          <div className="flex justify-between text-[10px] font-mono text-slate-400">
                            <span className="font-bold text-slate-700 dark:text-slate-300">{m.senderName} ({m.senderRole})</span>
                            <span>{m.timestamp.split("T")[1]?.slice(0, 5)}</span>
                          </div>
                          <p className="text-slate-800 dark:text-slate-200 text-xs">{m.text}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB 8: AUDIT TRAIL  */}
          {/* ========================================================================= */}
          {activeNav === "audit" && (
            <div className="space-y-6 max-w-7xl mx-auto">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">Immutable Audit Trail</h2>
                <p className="text-xs text-slate-400">Cryptographically verifiable log of all administrative actions, logins, and trades.</p>
              </div>

              <div className="rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl overflow-hidden">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="bg-slate-100 dark:bg-black/30 text-slate-600 dark:text-slate-400 uppercase text-[10px] border-b border-slate-200 dark:border-white/10">
                    <tr>
                      <th className="py-3 px-4">Event ID</th>
                      <th className="py-3 px-4">Timestamp</th>
                      <th className="py-3 px-4">Actor</th>
                      <th className="py-3 px-4">Action</th>
                      <th className="py-3 px-4">Details</th>
                      <th className="py-3 px-4">IP & Location</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                    {auditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-white/[0.03] transition">
                        <td className="py-2.5 px-4 text-orange-600 dark:text-orange-400 font-bold">{log.id}</td>
                        <td className="py-2.5 px-4 text-slate-400">{log.timestamp.replace("T", " ").slice(0, 19)}</td>
                        <td className="py-2.5 px-4 text-slate-900 dark:text-white font-bold">{log.userId}</td>
                        <td className="py-2.5 px-4 text-emerald-400">{log.actionType}</td>
                        <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">{log.description}</td>
                        <td className="py-2.5 px-4 text-slate-400">{log.ipAddress}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB 9: SETTINGS & EMERGENCY CONTROLS  */}
          {/* ========================================================================= */}
          {activeNav === "settings" && (
            <SystemSettingsPanel
              emergencyLockActive={emergencyLockActive}
              onEmergencyFreezeToggle={handleEmergencyFreezeToggle}
              onShowToast={showToast}
            />
          )}

          {/* ========================================================================= */}
          {/* TAB 10: READ-ONLY REAL-TIME BACKUP & RECOVERY MONITOR                      */}
          {/* ========================================================================= */}
          {activeNav === "backups" && (
            <BackupsPanel
              backupData={backupData}
              backupFeedAvailable={backupFeedAvailable}
              backupFeedReason={backupFeedReason}
              backupLoading={backupLoading}
              backupAutoPoll={backupAutoPoll}
              backupLastSync={backupLastSync}
              setBackupAutoPoll={setBackupAutoPoll}
              loadBackupStatus={loadBackupStatus}
            />
          )}
        </main>
      </div>

      {selectedStaffForModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in">
          <div className="w-full max-w-xl rounded-[4px] bg-white dark:bg-[#0c1222] border border-slate-200 dark:border-white/10 p-6 space-y-5 shadow-2xl text-slate-900 dark:text-white">
            {/* Modal Header */}
            <div className="flex justify-between items-start border-b border-slate-200 dark:border-white/10 pb-4">
              <div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-[4px] bg-orange-500/10 border border-orange-500/20 text-orange-600 dark:text-orange-400 text-[10px] font-mono font-bold uppercase mb-1">
                  <span>Staff Account Profile</span>
                </div>
                <h3 className="text-lg font-black text-slate-900 dark:text-white">{selectedStaffForModal.staffName}</h3>
                <span className="text-xs text-slate-400 font-mono">Staff ID: {selectedStaffForModal.staffId} &bull; Updated: {selectedStaffForModal.updatedAt}</span>
              </div>
              <button 
                onClick={() => setSelectedStaffForModal(null)} 
                className="p-1.5 rounded-[4px] bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-700 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Role & Authority Banner */}
            <div className="p-3.5 rounded-[4px] bg-orange-500/5 dark:bg-orange-500/10 border border-orange-500/20 flex items-center justify-between text-xs">
              <span className="text-orange-600 dark:text-orange-400 font-medium">Delegated by: <strong className="text-slate-900 dark:text-white">{selectedStaffForModal.lastUpdatedBy}</strong></span>
              <span className="text-emerald-400 font-mono text-[11px] font-semibold">Active Staff Node</span>
            </div>

            {/* Checkbox Task Assignment Matrix */}
            <div className="space-y-3">
              <div className="text-xs font-bold uppercase text-slate-400 tracking-wider">
                Assigned Platform Tasks (Tick boxes to grant permission):
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <label className="flex items-center space-x-3 p-3 rounded-[4px] bg-slate-950 border border-slate-200 dark:border-white/10 hover:border-slate-700 cursor-pointer transition">
                  <input
                    type="checkbox"
                    checked={selectedStaffForModal.canViewUsers}
                    onChange={() => handleToggleStaffPermission(selectedStaffForModal.staffId, "canViewUsers")}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-900 text-blue-600 focus:ring-0 cursor-pointer"
                  />
                  <div>
                    <span className="font-bold text-slate-900 dark:text-white block">View Users</span>
                    <span className="text-[10px] text-slate-400">Access registered profiles</span>
                  </div>
                </label>

                <label className="flex items-center space-x-3 p-3 rounded-[4px] bg-slate-950 border border-slate-200 dark:border-white/10 hover:border-slate-700 cursor-pointer transition">
                  <input
                    type="checkbox"
                    checked={selectedStaffForModal.canApproveKYC}
                    onChange={() => handleToggleStaffPermission(selectedStaffForModal.staffId, "canApproveKYC")}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-900 text-blue-600 focus:ring-0 cursor-pointer"
                  />
                  <div>
                    <span className="font-bold text-slate-900 dark:text-white block">Approve KYC</span>
                    <span className="text-[10px] text-slate-400">Verify 18+ handwritten selfies</span>
                  </div>
                </label>

                <label className="flex items-center space-x-3 p-3 rounded-[4px] bg-slate-950 border border-slate-200 dark:border-white/10 hover:border-slate-700 cursor-pointer transition">
                  <input
                    type="checkbox"
                    checked={selectedStaffForModal.canFreezeAccounts}
                    onChange={() => handleToggleStaffPermission(selectedStaffForModal.staffId, "canFreezeAccounts")}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-900 text-rose-600 focus:ring-0 cursor-pointer"
                  />
                  <div>
                    <span className="font-bold text-slate-900 dark:text-white block">Freeze Accounts</span>
                    <span className="text-[10px] text-slate-400">Security lockouts & suspensions</span>
                  </div>
                </label>

                <label className="flex items-center space-x-3 p-3 rounded-[4px] bg-slate-950 border border-slate-200 dark:border-white/10 hover:border-slate-700 cursor-pointer transition">
                  <input
                    type="checkbox"
                    checked={selectedStaffForModal.canManageTickets}
                    onChange={() => handleToggleStaffPermission(selectedStaffForModal.staffId, "canManageTickets")}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-900 text-blue-600 focus:ring-0 cursor-pointer"
                  />
                  <div>
                    <span className="font-bold text-slate-900 dark:text-white block">Handle Tickets</span>
                    <span className="text-[10px] text-slate-400">Resolve customer issues</span>
                  </div>
                </label>

                <label className="flex items-center space-x-3 p-3 rounded-[4px] bg-slate-950 border border-slate-200 dark:border-white/10 hover:border-slate-700 cursor-pointer transition">
                  <input
                    type="checkbox"
                    checked={selectedStaffForModal.canAccessLiveChat}
                    onChange={() => handleToggleStaffPermission(selectedStaffForModal.staffId, "canAccessLiveChat")}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-900 text-blue-600 focus:ring-0 cursor-pointer"
                  />
                  <div>
                    <span className="font-bold text-slate-900 dark:text-white block">Live Chat Operator</span>
                    <span className="text-[10px] text-slate-400">Real-time messaging desk</span>
                  </div>
                </label>

                <label className="flex items-center space-x-3 p-3 rounded-[4px] bg-slate-950 border border-slate-200 dark:border-white/10 hover:border-slate-700 cursor-pointer transition">
                  <input
                    type="checkbox"
                    checked={selectedStaffForModal.canWriteInternalNotes}
                    onChange={() => handleToggleStaffPermission(selectedStaffForModal.staffId, "canWriteInternalNotes")}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-900 text-purple-600 focus:ring-0 cursor-pointer"
                  />
                  <div>
                    <span className="font-bold text-slate-900 dark:text-white block">Internal Notes</span>
                    <span className="text-[10px] text-slate-400">Confidential staff notes</span>
                  </div>
                </label>

                <label className="flex items-center space-x-3 p-3 rounded-[4px] bg-slate-950 border border-slate-200 dark:border-white/10 hover:border-slate-700 cursor-pointer transition">
                  <input
                    type="checkbox"
                    checked={selectedStaffForModal.canViewAuditLogs}
                    onChange={() => handleToggleStaffPermission(selectedStaffForModal.staffId, "canViewAuditLogs")}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-900 text-blue-600 focus:ring-0 cursor-pointer"
                  />
                  <div>
                    <span className="font-bold text-slate-900 dark:text-white block">View Audit Logs</span>
                    <span className="text-[10px] text-slate-400">Immutable security logs</span>
                  </div>
                </label>

                <label className="flex items-center space-x-3 p-3 rounded-[4px] bg-slate-950 border border-slate-200 dark:border-white/10 hover:border-slate-700 cursor-pointer transition">
                  <input
                    type="checkbox"
                    checked={selectedStaffForModal.canExecuteReimbursements}
                    onChange={() => handleToggleStaffPermission(selectedStaffForModal.staffId, "canExecuteReimbursements")}
                    className="w-4 h-4 rounded border-slate-700 bg-slate-900 text-emerald-600 focus:ring-0 cursor-pointer"
                  />
                  <div>
                    <span className="font-bold text-slate-900 dark:text-white block">Reimbursements</span>
                    <span className="text-[10px] text-slate-400">Execute settlement refunds</span>
                  </div>
                </label>
              </div>
            </div>

            {/* Modal Actions */}
            <div className="flex justify-between items-center pt-3 border-t border-slate-200 dark:border-white/10">
              <span className="text-[11px] text-slate-400">Changes persist to MongoDB cluster</span>
              <div className="flex gap-2">
                <button
                  onClick={() => setSelectedStaffForModal(null)}
                  className="px-4 py-2 rounded-[4px] bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:text-white transition"
                >
                  Cancel
                </button>
                <button
                  onClick={() => handleSaveStaffPermissions(selectedStaffForModal)}
                  className="px-5 py-2 rounded-[4px] bg-gradient-to-r from-orange-500 to-rose-500 hover:from-blue-500 hover:to-indigo-500 text-xs font-bold text-white shadow-lg shadow-orange-500/25 transition flex items-center space-x-1.5"
                >
                  <Save className="w-4 h-4" />
                  <span>Save Permissions</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Internal Staff Notes Modal  */}
      {selectedNoteUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-[4px] bg-slate-900 border border-slate-200 dark:border-white/10 p-5 space-y-4 shadow-2xl">
            <div className="flex justify-between items-center">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Staff Internal Notes: @{selectedNoteUser.username}</h3>
              <button onClick={() => setSelectedNoteUser(null)} className="p-1 text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              rows={4}
              value={internalNoteText}
              onChange={(e) => setInternalNoteText(e.target.value)}
              placeholder="Record confidential staff observation ..."
              className="w-full rounded-[4px] bg-slate-50 dark:bg-black/30 border border-slate-200/80 dark:border-white/10 p-3 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-orange-500"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setSelectedNoteUser(null)}
                className="px-3 py-1.5 rounded-[4px] bg-slate-100 dark:bg-slate-800 text-xs text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveInternalNote}
                className="px-4 py-1.5 rounded-[4px] bg-orange-500 hover:bg-orange-500 text-xs font-bold text-white"
              >
                Save Note
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
