import type { Db } from "mongodb";
import { getIamDb } from "../database";
import { getDatabase } from "../mongodb";
import { requireAuthoritativeLedgerDb, collectLegacyCandidates, SUPPORTED_WALLET_CURRENCIES } from "./walletService";
import { fromMinor } from "./money";

export interface LegacyWalletReportRow {
  userId: string;
  hasAuthoritativeWallet: boolean;
  authoritative: Record<string, string> | null;
  legacy: Array<{ source: string; balances: Record<string, string>; differenceVsAuthoritative: Record<string, string> | null }>;
  bootstrapSource: string | null;
  conflictStatus: "NONE" | "LEGACY_SOURCES_DISAGREE" | "AUTHORITATIVE_DIFFERS_FROM_LEGACY" | "QUARANTINED" | "NO_LEGACY_DATA";
  requiredAction: string;
}

const fmt = (m: Record<string, number> | undefined) => {
  const out: Record<string, string> = {};
  for (const c of SUPPORTED_WALLET_CURRENCIES) out[c] = fromMinor(BigInt(Math.round(Number(m?.[c] ?? 0))), c);
  return out;
};

/**
 * READ-ONLY. Never writes, never "fixes" balances, never deletes legacy data.
 * Authoritative-vs-legacy differences after activity are EXPECTED when the legacy projection
 * write failed; ambiguity before/at bootstrap is reported for manual reconciliation.
 */
export async function buildLegacyWalletReport(ledgerDbOverride?: Db): Promise<LegacyWalletReportRow[]> {
  const ledgerDb = await requireAuthoritativeLedgerDb(ledgerDbOverride);
  const ids = new Set<string>();
  const wallets = await ledgerDb.collection<any>("wallets").find({}).toArray();
  wallets.forEach((w) => ids.add(w.userId));
  const [iam, legacy] = await Promise.all([getIamDb(), getDatabase()]);
  for (const db of [iam, legacy]) {
    if (!db) continue;
    (await db.collection<any>("users").find({}, { projection: { id: 1 } }).toArray()).forEach((u) => u.id && ids.add(u.id));
  }
  if (legacy) (await legacy.collection<any>("wallets").find({}, { projection: { userId: 1 } }).toArray()).forEach((w) => w.userId && ids.add(w.userId));

  const rows: LegacyWalletReportRow[] = [];
  for (const userId of Array.from(ids).sort()) {
    const w = wallets.find((x) => x.userId === userId);
    const cands = await collectLegacyCandidates(userId);
    const authMinor: Record<string, number> | null = w ? w.balancesMinor || null : null;
    const legacyRows = cands.map((c) => {
      let diff: Record<string, string> | null = null;
      if (authMinor) {
        diff = {};
        for (const cur of SUPPORTED_WALLET_CURRENCIES) diff[cur] = fromMinor(BigInt(Math.round(Number(authMinor[cur] ?? 0) - Number(c.balancesMinor[cur] ?? 0))), cur);
      }
      return { source: c.source, balances: fmt(c.balancesMinor), differenceVsAuthoritative: diff };
    });
    const disagree = cands.length > 1 && cands.some((c) => SUPPORTED_WALLET_CURRENCIES.some((cur) => (c.balancesMinor[cur] ?? 0) !== (cands[0].balancesMinor[cur] ?? 0)));
    let status: LegacyWalletReportRow["conflictStatus"] = "NONE";
    let action = "None.";
    if (w?.quarantined) {
      status = "QUARANTINED";
      action = "Manual reconciliation required: determine the correct opening balance from bank/ledger evidence, then an authorised operator must initialise the wallet via an approved migration procedure.";
    } else if (disagree) {
      status = "LEGACY_SOURCES_DISAGREE";
      action = "Legacy sources disagree. If the wallet is not yet bootstrapped it will be quarantined; resolve manually before first use.";
    } else if (!cands.length) {
      status = "NO_LEGACY_DATA";
      action = "No legacy balance exists; wallet starts at zero.";
    } else if (authMinor && legacyRows.some((r) => r.differenceVsAuthoritative && Object.values(r.differenceVsAuthoritative).some((v) => Number(v) !== 0))) {
      status = "AUTHORITATIVE_DIFFERS_FROM_LEGACY";
      action = "Expected after activity if a legacy projection write was missed. The authoritative wallet is correct; the legacy projection is stale and must not be used.";
    }
    rows.push({ userId, hasAuthoritativeWallet: !!w, authoritative: authMinor ? fmt(authMinor) : null, legacy: legacyRows, bootstrapSource: w?.bootstrap?.source ?? null, conflictStatus: status, requiredAction: action });
  }
  return rows;
}
