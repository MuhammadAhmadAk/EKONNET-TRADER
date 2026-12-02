import { NextResponse } from "next/server";
import { getAdminSessionPayload } from "./session";
import { getStaffPermissions } from "./dbService";
import { AuthTokenPayload } from "./jwt";
import { EKONNET_SECTIONS, SectionPermissionsMap } from "./permissionRegistry";
import { StaffPermission, User } from "./types";

type LegacyBooleanKey = keyof Pick<
  StaffPermission,
  | "canViewUsers"
  | "canApproveKYC"
  | "canFreezeAccounts"
  | "canManageTickets"
  | "canAccessLiveChat"
  | "canWriteInternalNotes"
  | "canViewAuditLogs"
  | "canExecuteReimbursements"
>;

// Mapping used only for accounts that pre-date section-wise permissions
// (records written before `sectionPermissions` existed).
const LEGACY_BOX_FALLBACK: Record<string, Record<string, LegacyBooleanKey>> = {
  users_governance: {
    view_profiles: "canViewUsers",
    freeze_accounts: "canFreezeAccounts",
    write_internal_notes: "canWriteInternalNotes",
  },
  kyc_compliance: {
    view_kyc_docs: "canApproveKYC",
    run_vision_scan: "canApproveKYC",
    approve_kyc: "canApproveKYC",
    reject_kyc: "canApproveKYC",
  },
  payments_deposits: {
    view_deposits: "canExecuteReimbursements",
    verify_receipts: "canExecuteReimbursements",
    approve_credit_wallet: "canExecuteReimbursements",
    reject_deposit: "canExecuteReimbursements",
    execute_reimbursements: "canExecuteReimbursements",
  },
  support_desk: {
    access_live_chat: "canAccessLiveChat",
    manage_tickets: "canManageTickets",
    view_staff_ratings: "canManageTickets",
    manage_abuse_scanner: "canManageTickets",
  },
  security_audit: {
    view_audit_logs: "canViewAuditLogs",
    export_compliance_reports: "canViewAuditLogs",
  },
};

export function isKnownBox(sectionId: string, boxKey: string): boolean {
  const section = EKONNET_SECTIONS.find((s) => s.id === sectionId);
  return !!section?.boxes.some((b) => b.key === boxKey);
}

export function staffPermissionAllows(
  perm: StaffPermission | null | undefined,
  sectionId: string,
  boxKey: string
): boolean {
  if (!perm) return false;
  if (!isKnownBox(sectionId, boxKey)) return false;

  const sectionPerms = perm.sectionPermissions;
  const hasSectionMap =
    sectionPerms && typeof sectionPerms === "object" && Object.keys(sectionPerms).length > 0;

  if (hasSectionMap) {
    return sectionPerms![sectionId]?.[boxKey] === true;
  }

  const legacyKey = LEGACY_BOX_FALLBACK[sectionId]?.[boxKey];
  return legacyKey ? perm[legacyKey] === true : false;
}

export type PermissionCheck =
  | { ok: true; session: AuthTokenPayload }
  | { ok: false; response: NextResponse };

/**
 * Server-side authorization gate. master_admin bypasses all box checks;
 * management/staff must hold the exact section checkbox.
 */
export async function requireAdminPermission(
  sectionId: string,
  boxKey: string
): Promise<PermissionCheck> {
  const session = await getAdminSessionPayload();
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Unauthorized: Administrative session required." },
        { status: 401 }
      ),
    };
  }

  if (session.role === "master_admin") {
    return { ok: true, session };
  }

  const permissions = await getStaffPermissions();
  const perm = permissions.find((p) => p.staffId === session.userId);
  if (!staffPermissionAllows(perm, sectionId, boxKey)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: `Forbidden: Your account lacks the "${boxKey}" permission in the ${sectionId} section.`,
        },
        { status: 403 }
      ),
    };
  }

  return { ok: true, session };
}

/**
 * Same as requireAdminPermission but grants access when the account holds at
 * least one of the supplied checkboxes (all within the same section).
 */
export async function requireAnyAdminPermission(
  sectionId: string,
  boxKeys: string[]
): Promise<PermissionCheck> {
  const session = await getAdminSessionPayload();
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Unauthorized: Administrative session required." },
        { status: 401 }
      ),
    };
  }

  if (session.role === "master_admin") {
    return { ok: true, session };
  }

  const permissions = await getStaffPermissions();
  const perm = permissions.find((p) => p.staffId === session.userId);
  const allowed = boxKeys.some((box) => staffPermissionAllows(perm, sectionId, box));
  if (!allowed) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: `Forbidden: Your account lacks ${boxKeys
            .map((b) => `"${b}"`)
            .join(" / ")} in the ${sectionId} section.`,
        },
        { status: 403 }
      ),
    };
  }

  return { ok: true, session };
}

/**
 * Validates a client-supplied sectionPermissions payload. Unknown sections,
 * unknown boxes and non-boolean values are dropped so a staff member cannot
 * inject permissions that do not exist in the registry.
 */
export function sanitizeSectionPermissions(input: unknown): SectionPermissionsMap {
  const result: SectionPermissionsMap = {};
  if (!input || typeof input !== "object") return result;

  const record = input as Record<string, unknown>;
  for (const section of EKONNET_SECTIONS) {
    const incomingSection = record[section.id];
    if (!incomingSection || typeof incomingSection !== "object") continue;

    const incomingBoxes = incomingSection as Record<string, unknown>;
    const sectionMap: Record<string, boolean> = {};
    for (const box of section.boxes) {
      if (typeof incomingBoxes[box.key] === "boolean") {
        sectionMap[box.key] = incomingBoxes[box.key] as boolean;
      }
    }
    if (Object.keys(sectionMap).length > 0) {
      result[section.id] = sectionMap;
    }
  }
  return result;
}

const LEGACY_BOOLEAN_KEYS: LegacyBooleanKey[] = [
  "canViewUsers",
  "canApproveKYC",
  "canFreezeAccounts",
  "canManageTickets",
  "canAccessLiveChat",
  "canWriteInternalNotes",
  "canViewAuditLogs",
  "canExecuteReimbursements",
];

export function sanitizeLegacyBooleans(input: unknown): Partial<StaffPermission> {
  const result: Partial<StaffPermission> = {};
  if (!input || typeof input !== "object") return result;
  const record = input as Record<string, unknown>;
  for (const key of LEGACY_BOOLEAN_KEYS) {
    if (typeof record[key] === "boolean") {
      (result as Record<string, unknown>)[key] = record[key];
    }
  }
  return result;
}

/**
 * Strips secrets from a user record before it leaves the server.
 */
export function sanitizeUserForClient(user: User & Record<string, any>): Omit<User, "password"> {
  const { password, ...rest } = user;
  return rest;
}
