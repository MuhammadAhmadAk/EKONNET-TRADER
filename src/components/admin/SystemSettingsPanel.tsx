"use client";

import React from "react";
import { Lock, ShieldAlert } from "lucide-react";

interface SystemSettingsPanelProps {
  emergencyLockActive: boolean;
  onEmergencyFreezeToggle: () => void;
  onShowToast: (msg: string) => void;
}

export default function SystemSettingsPanel({
  emergencyLockActive,
  onEmergencyFreezeToggle,
  onShowToast,
}: SystemSettingsPanelProps) {
  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      <div>
        <h2 className="text-base font-bold text-slate-900 dark:text-white">
          Platform Settings &amp; Emergency Lockdown Controls
        </h2>
        <p className="text-xs text-slate-400">
          EMERGENCY killswitches, 2FA hardware policies, and Plesk server failovers.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <ShieldAlert className="w-4 h-4 text-rose-400" />
            <span>Emergency Master Killswitch</span>
          </div>
          <p className="text-xs text-slate-400">
            Immediately suspends all outbound funds withdrawal requests, P2P releases, and external CEX order routing.
          </p>
          <button
            onClick={onEmergencyFreezeToggle}
            className={`w-full py-2.5 rounded-[4px] font-bold text-xs transition ${
              emergencyLockActive
                ? "bg-rose-600 hover:bg-rose-500 text-white"
                : "bg-rose-600/20 text-rose-400 border border-rose-500/30 hover:bg-rose-600/30"
            }`}
          >
            {emergencyLockActive ? "LIFT EMERGENCY FREEZE" : "ENGAGE EMERGENCY FREEZE NOW"}
          </button>
        </div>

        <div className="p-4 rounded-[4px] bg-white dark:bg-[#0c1222]/90 border border-slate-200/80 dark:border-white/10 shadow-sm backdrop-blur-xl space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Lock className="w-4 h-4 text-orange-600 dark:text-orange-400" />
            <span>Security &amp; 2FA Enforcement</span>
          </div>
          <p className="text-xs text-slate-400">
            Enforces 30-minute lockout after 3 failed login attempts and mandates TOTP hardware authenticator for all staff.
          </p>
          <button
            onClick={() => onShowToast("Strict 2FA enforcement confirmed active across all staff.")}
            className="w-full py-2.5 rounded-[4px] bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-900 dark:text-white font-semibold text-xs border border-slate-700 transition"
          >
            Enforce Staff 2FA Policy
          </button>
        </div>
      </div>
    </div>
  );
}
