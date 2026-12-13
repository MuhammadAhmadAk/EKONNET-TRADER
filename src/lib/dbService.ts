import { getDatabase } from "./mongodb";
import type { User, StaffPermission, SupportTicket, InternalStaffNote, AuditLogItem } from "./types";
import { MOCK_USERS, MOCK_STAFF_PERMISSIONS, MOCK_SUPPORT_TICKETS, MOCK_AUDIT_LOGS } from "./mockData";
import {
  ensureAuthoritativeWallet,
  getAuthoritativeWallet,
  getAuthoritativeBalancesForUsers,
  debitWalletIdempotent,
  creditWalletIdempotent,
  resolveLockedFundsIdempotent,
  recordLedgerEntry,
  roundFinancialAmount,
  normalizeCurrency,
  validatePositiveAmount,
  maybeTriggerFailureHook,
  FinancialValidationError,
} from "./finance/walletService";

// In-memory fallback caches
let memoryUsers: User[] = [...MOCK_USERS];
let memoryPermissions: StaffPermission[] = [...MOCK_STAFF_PERMISSIONS];
let memoryTickets: SupportTicket[] = [...MOCK_SUPPORT_TICKETS];
let memoryNotes: InternalStaffNote[] = [
  {
    id: "NOTE-1",
    targetUserId: "EKON-739102",
    staffId: "STAFF-101",
    staffName: "Sarah Jenkins",
    noteText: "Examined passport and handwritten note. Note text matches date format. Pending secondary signature check.",
    actionTaken: "KYC Review Ongoing",
    createdAt: "2026-10-27 11:50 AM",
  }
];
let memoryAuditLogs: AuditLogItem[] = [...MOCK_AUDIT_LOGS];

export interface SettlementOffer {
  id: string;
  offerType: "BUY" | "SELL";
  creatorId: string;
  creatorName: string;
  cryptoSymbol: "BTC" | "ETH" | "XRP" | "BCH";
  fiatCurrency: "USD";
  amount: number;
  pricePerUnit: number;
  totalFiat: number;
  paymentRail: "Direct Wire" | "Wise" | "Revolut" | "SEPA" | "Local Bank";
  status: "OPEN" | "LOCKED" | "PAYMENT_SENT" | "COMPLETED" | "CANCELLED" | "DISPUTED";
  buyerId?: string;
  buyerName?: string;
  createdAt: string;
  lockedAt?: string;
  releasedAt?: string;
}

let memoryOffers: SettlementOffer[] = [
  {
    id: "SETTLE-84910",
    offerType: "SELL",
    creatorId: "EKON-819204",
    creatorName: "Alexander Vance",
    cryptoSymbol: "BTC",
    fiatCurrency: "USD",
    amount: 0.25,
    pricePerUnit: 67200,
    totalFiat: 16800,
    paymentRail: "Direct Wire",
    status: "OPEN",
    createdAt: "2026-11-06T10:00:00Z"
  },
  {
    id: "SETTLE-84911",
    offerType: "BUY",
    creatorId: "EKON-912847",
    creatorName: "Tariq Al-Mansoor",
    cryptoSymbol: "ETH",
    fiatCurrency: "USD",
    amount: 5.0,
    pricePerUnit: 3500,
    totalFiat: 17500,
    paymentRail: "Wise",
    status: "OPEN",
    createdAt: "2026-11-06T11:15:00Z"
  }
];

// --- USERS ---

export class AuthStoreUnavailableError extends Error {
  code = "AUTH_STORE_UNAVAILABLE";
  constructor() {
    super("Authentication store is unavailable.");
    this.name = "AuthStoreUnavailableError";
  }
}

function mapUserDoc(u: any): User {
  return {
    id: u.id,
    username: u.username,
    password: u.password,
    fullName: u.fullName,
    role: u.role,
    emails: u.emails || [u.email],
    phones: u.phones || [u.phone],
    dateOfBirth: u.dateOfBirth || "1990-01-01",
    age: u.age || 30,
    country: u.country || "Global",
    city: u.city || "Hub",
    kycStatus: u.kycStatus || "pending",
    kycDocumentUrl: u.kycDocumentUrl,
    kycNoteVerified: u.kycNoteVerified,
    packageTier: u.packageTier || "Free",
    isLocked: !!u.isLocked,
    lockoutUntil: u.lockoutUntil,
    failedLoginAttempts: u.failedLoginAttempts || 0,
    twoFactorEnabled: !!u.twoFactorEnabled,
    twoFactorType: u.twoFactorType || "totp",
    createdAt: u.createdAt || new Date().toISOString(),
    walletBalances: u.walletBalances || { USD: 0, BTC: 0, XRP: 0, ETH: 0, BCH: 0 }
  };
}

export async function getUsers(): Promise<User[]> {
  try {
    const db = await getDatabase();
    if (db) {
      const dbUsers = await db.collection("users").find({}).toArray();
      if (dbUsers.length > 0) {
        const mapped = dbUsers.map(mapUserDoc);
        try {
          const authBalances = await getAuthoritativeBalancesForUsers(mapped);
          return mapped.map((u) => ({
            ...u,
            walletBalances: (authBalances.get(u.id) as any) || u.walletBalances,
          }));
        } catch {
          return mapped;
        }
      }
    }
  } catch (err) {
    console.warn("DB fallback: users", err);
  }
  return memoryUsers;
}

interface AuthLookupCollection {
  findOne(filter: Record<string, unknown>): Promise<any>;
}

interface AuthLookupDb {
  collection(name: string): AuthLookupCollection;
}

/**
 * Authentication lookups must never use the in-memory demo users. When the
 * database is unavailable the login path fails closed with a 503 instead of
 * authenticating a seeded or stale in-process account.
 */
export async function getUserForAuthentication(
  identifier: string,
  dbOverride?: AuthLookupDb | null
): Promise<User | null> {
  if (!identifier) return null;

  let db: AuthLookupDb | null;
  if (dbOverride !== undefined) {
    db = dbOverride;
  } else {
    try {
      db = (await getDatabase()) as unknown as AuthLookupDb | null;
    } catch {
      throw new AuthStoreUnavailableError();
    }
  }
  if (!db) throw new AuthStoreUnavailableError();

  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^${escaped}$`, "i");

  try {
    const doc = await db.collection("users").findOne({
      $or: [{ id: pattern }, { username: pattern }, { emails: pattern }],
    });
    return doc ? mapUserDoc(doc) : null;
  } catch {
    throw new AuthStoreUnavailableError();
  }
}

export async function getUserById(identifier: string): Promise<User | null> {
  const users = await getUsers();
  const lower = identifier.toLowerCase();
  const found =
    users.find(
      (u) =>
        u.id.toLowerCase() === lower ||
        u.username.toLowerCase() === lower ||
        u.emails.some((e) => e.toLowerCase() === lower)
    ) || null;
  if (!found) return null;

  try {
    const authWallet = await getAuthoritativeWallet(found.id, {
      username: found.username,
      legacySeedBalances: found.walletBalances,
    });
    return {
      ...found,
      walletBalances: authWallet.balances as any,
    };
  } catch {
    return found;
  }
}

export async function updateUser(userId: string, updates: Partial<User>): Promise<boolean> {
  try {
    const db = await getDatabase();
    if (db) {
      await db.collection("users").updateOne({ id: userId }, { $set: updates });
    }
  } catch (err) {
    console.warn("DB fallback updateUser", err);
  }
  // Update memory
  memoryUsers = memoryUsers.map(u => u.id === userId ? { ...u, ...updates } : u);
  return true;
}

export async function createUser(user: User): Promise<User> {
  const db = await getDatabase();
  if (!db) {
    throw new AuthStoreUnavailableError();
  }
  await db.collection("users").insertOne(user);
  await db.collection("wallets").insertOne({
    userId: user.id,
    username: user.username,
    balances: user.walletBalances,
    createdAt: new Date().toISOString(),
  });
  await ensureAuthoritativeWallet(user.id, {
    username: user.username,
    initialBalances: user.walletBalances,
  });
  memoryUsers.unshift(user);
  return user;
}

// --- STAFF PERMISSIONS ---
export async function getStaffPermissions(): Promise<StaffPermission[]> {
  try {
    const db = await getDatabase();
    if (db) {
      const perms = await db.collection("staff_permissions").find({}).toArray();
      if (perms.length > 0) {
        return perms.map(p => ({
          staffId: p.staffId,
          staffName: p.staffName,
          role: p.role || "staff",
          canViewUsers: !!p.canViewUsers,
          canApproveKYC: !!p.canApproveKYC,
          canFreezeAccounts: !!p.canFreezeAccounts,
          canManageTickets: !!p.canManageTickets,
          canAccessLiveChat: !!p.canAccessLiveChat,
          canWriteInternalNotes: !!p.canWriteInternalNotes,
          canViewAuditLogs: !!p.canViewAuditLogs,
          canExecuteReimbursements: !!p.canExecuteReimbursements,
          sectionPermissions: p.sectionPermissions || undefined,
          lastUpdatedBy: p.lastUpdatedBy || "Master Admin",
          updatedAt: p.updatedAt || new Date().toISOString()
        }));
      }
    }
  } catch (err) {
    console.warn("DB fallback: staff_permissions", err);
  }
  return memoryPermissions;
}

export async function updateStaffPermission(staffId: string, perms: Partial<StaffPermission>, updatedBy: string): Promise<boolean> {
  const { ...cleanPerms } = perms;
  const payload = {
    ...cleanPerms,
    staffId,
    updatedAt: new Date().toISOString(),
    lastUpdatedBy: updatedBy
  };
  try {
    const db = await getDatabase();
    if (db) {
      await db.collection("staff_permissions").updateOne(
        { staffId },
        { $set: payload },
        { upsert: true }
      );
    }
  } catch (err) {
    console.warn("DB fallback updateStaffPermission", err);
  }
  const exists = memoryPermissions.some(p => p.staffId === staffId);
  if (exists) {
    memoryPermissions = memoryPermissions.map(p => p.staffId === staffId ? { ...p, ...payload } : p);
  } else {
    memoryPermissions = [...memoryPermissions, payload as StaffPermission];
  }
  return true;
}

// --- INTERNAL STAFF NOTES ---
export async function getInternalNotes(targetUserId?: string): Promise<InternalStaffNote[]> {
  try {
    const db = await getDatabase();
    if (db) {
      const query = targetUserId ? { targetUserId } : {};
      const notes = await db.collection("internal_notes").find(query).sort({ createdAt: -1 }).toArray();
      if (notes.length > 0) {
        return notes.map(n => ({
          id: n.id || n._id.toString(),
          targetUserId: n.targetUserId,
          staffId: n.staffId,
          staffName: n.staffName,
          noteText: n.noteText,
          actionTaken: n.actionTaken || "Internal Observation",
          createdAt: n.createdAt
        }));
      }
    }
  } catch (err) {
    console.warn("DB fallback getInternalNotes", err);
  }
  return targetUserId ? memoryNotes.filter(n => n.targetUserId === targetUserId) : memoryNotes;
}

export async function addInternalNote(note: Omit<InternalStaffNote, "id" | "createdAt">): Promise<InternalStaffNote> {
  const newNote: InternalStaffNote = {
    id: `NOTE-${Date.now()}`,
    ...note,
    createdAt: new Date().toLocaleString()
  };
  try {
    const db = await getDatabase();
    if (db) {
      await db.collection("internal_notes").insertOne(newNote);
    }
  } catch (err) {
    console.warn("DB fallback addInternalNote", err);
  }
  memoryNotes.unshift(newNote);
  return newNote;
}

// --- AUDIT LOGS ---
export async function getAuditLogs(): Promise<AuditLogItem[]> {
  try {
    const db = await getDatabase();
    if (db) {
      const logs = await db.collection("audit_logs").find({}).sort({ timestamp: -1 }).limit(100).toArray();
      if (logs.length > 0) {
        return logs.map(l => ({
          id: l.id || l._id.toString(),
          userId: l.userId || l.actorId || "EKON-000001",
          userName: l.userName || l.actorName || "Master Admin",
          role: l.role || l.actorRole || "master_admin",
          actionType: (l.actionType || "LOGIN") as any,
          description: l.description || l.details || l.detailsJson || "System event",
          ipAddress: l.ipAddress || "82.165.10.77",
          location: l.location || "Sovereign Node",
          status: l.status === "FAILURE" ? "FAILED" : (l.status || "SUCCESS"),
          timestamp: l.timestamp || new Date().toISOString()
        }));
      }
    }
  } catch (err) {
    console.warn("DB fallback getAuditLogs", err);
  }
  return memoryAuditLogs;
}

export async function createAuditLog(log: Omit<AuditLogItem, "id" | "timestamp">): Promise<AuditLogItem> {
  const newLog: AuditLogItem = {
    id: `LOG-${Date.now()}`,
    timestamp: new Date().toISOString(),
    ...log
  };
  try {
    const db = await getDatabase();
    if (db) {
      await db.collection("audit_logs").insertOne(newLog);
    }
  } catch (err) {
    console.warn("DB fallback createAuditLog", err);
  }
  memoryAuditLogs.unshift(newLog);
  return newLog;
}

// --- SUPPORT TICKETS ---
export async function getSupportTickets(): Promise<SupportTicket[]> {
  try {
    const db = await getDatabase();
    if (db) {
      const tickets = await db.collection("support_tickets").find({}).sort({ updatedAt: -1 }).toArray();
      if (tickets.length > 0) {
        return tickets.map(t => ({
          id: t.id || t._id.toString(),
          ticketNumber: t.ticketNumber,
          userId: t.userId,
          userName: t.userName,
          assignedStaffId: t.assignedStaffId,
          assignedStaffName: t.assignedStaffName,
          subject: t.subject,
          category: t.category,
          status: t.status,
          priority: t.priority,
          aiSummary: t.aiSummary,
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
          messages: t.messages || []
        }));
      }
    }
  } catch (err) {
    console.warn("DB fallback getSupportTickets", err);
  }
  return memoryTickets;
}

export async function addTicketMessage(ticketId: string, message: {
  senderId: string;
  senderName: string;
  senderRole: User["role"];
  text: string;
}): Promise<boolean> {
  const msgObj = {
    ...message,
    timestamp: new Date().toISOString()
  };
  try {
    const db = await getDatabase();
    if (db) {
      await db.collection("support_tickets").updateOne(
        { id: ticketId },
        { 
          $push: { messages: msgObj as any },
          $set: { updatedAt: new Date().toISOString() }
        }
      );
    }
  } catch (err) {
    console.warn("DB fallback addTicketMessage", err);
  }
  memoryTickets = memoryTickets.map(t => {
    if (t.id === ticketId) {
      return {
        ...t,
        updatedAt: new Date().toISOString(),
        messages: [...t.messages, msgObj]
      };
    }
    return t;
  });
  return true;
}

// --- DIRECT MILESTONE SETTLEMENT (P2P) ---
export async function getSettlementOffers(): Promise<SettlementOffer[]> {
  try {
    const db = await getDatabase();
    if (db) {
      const offers = await db.collection("settlement_offers").find({}).sort({ createdAt: -1 }).toArray();
      if (offers.length > 0) {
        return offers.map(o => ({
          id: o.id || o._id.toString(),
          offerType: o.offerType,
          creatorId: o.creatorId,
          creatorName: o.creatorName,
          cryptoSymbol: o.cryptoSymbol,
          fiatCurrency: o.fiatCurrency,
          amount: o.amount,
          pricePerUnit: o.pricePerUnit,
          totalFiat: o.totalFiat,
          paymentRail: o.paymentRail,
          status: o.status,
          buyerId: o.buyerId,
          buyerName: o.buyerName,
          createdAt: o.createdAt,
          lockedAt: o.lockedAt,
          releasedAt: o.releasedAt
        }));
      }
    }
  } catch (err) {
    console.warn("DB fallback getSettlementOffers", err);
  }
  return memoryOffers;
}

