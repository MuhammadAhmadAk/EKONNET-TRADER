import { verifyTotp, hashRecoveryCode } from "./totp";

export type AdminSecondFactorOutcome =
  | "NOT_ENABLED"
  | "VERIFIED_TOTP"
  | "VERIFIED_RECOVERY"
  | "MISSING"
  | "INVALID"
  | "STORE_UNAVAILABLE";

export interface AdminSecondFactorResult {
  ok: boolean;
  outcome: AdminSecondFactorOutcome;
}

interface AdminUserDoc {
  id?: string;
  twoFactorEnabled?: boolean;
  twoFactorSecret?: string;
  twoFactorRecoveryHashes?: string[];
}

interface CollectionLike {
  findOne(filter: Record<string, unknown>): Promise<AdminUserDoc | null>;
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ): Promise<AdminUserDoc | null>;
}

interface DbLike {
  collection(name: string): CollectionLike;
}

export const PRIVILEGED_ADMIN_ROLES = ["master_admin", "management", "staff"] as const;

export function isPrivilegedAdminRole(role: string): boolean {
  return (PRIVILEGED_ADMIN_ROLES as readonly string[]).includes(role);
}

export function adminRequiresTwoFactorEnrollment(role: string, twoFactorEnabled: boolean): boolean {
  return isPrivilegedAdminRole(role) && twoFactorEnabled !== true;
}

async function loadDatabase(): Promise<DbLike | null> {
  const { getDatabase } = await import("./mongodb");
  return (await getDatabase()) as unknown as DbLike | null;
}

export async function verifyAdminSecondFactor(params: {
  userId: string;
  code: unknown;
  db?: DbLike | null;
  userDoc?: AdminUserDoc | null;
}): Promise<AdminSecondFactorResult> {
  const db = params.db === undefined ? await loadDatabase() : params.db;
  if (!db) return { ok: false, outcome: "STORE_UNAVAILABLE" };

  const doc =
    params.userDoc === undefined
      ? await db.collection("users").findOne({ id: params.userId })
      : params.userDoc;
  if (!doc) return { ok: false, outcome: "STORE_UNAVAILABLE" };

  if (!doc.twoFactorEnabled) return { ok: true, outcome: "NOT_ENABLED" };

  const code = String(params.code ?? "").trim();
  if (!code) return { ok: false, outcome: "MISSING" };

  if (doc.twoFactorSecret && verifyTotp(doc.twoFactorSecret, code)) {
    return { ok: true, outcome: "VERIFIED_TOTP" };
  }

  const codeHash = hashRecoveryCode(code);
  const consumed = await db.collection("users").findOneAndUpdate(
    { id: params.userId, twoFactorRecoveryHashes: codeHash },
    { $pull: { twoFactorRecoveryHashes: codeHash } }
  );

  return consumed ? { ok: true, outcome: "VERIFIED_RECOVERY" } : { ok: false, outcome: "INVALID" };
}
