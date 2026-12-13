/**
 * Exact money arithmetic for EKONNET.
 *
 * All calculations are performed on integer minor units using BigInt.
 * No floating-point arithmetic is used for fees, notionals, conversions or comparisons.
 * Stored wallet balances are integer minor units (exact in IEEE-754 doubles while < 2^53,
 * which every per-currency maximum below guarantees).
 */

export type CurrencyKind = "fiat" | "crypto";
export type RoundingPolicy = "HALF_UP" | "DOWN" | "UP";

export interface CurrencyConfig {
  code: string;
  kind: CurrencyKind;
  /** Platform precision (decimal places). Crypto is capped at 8 platform-wide (documented). */
  decimals: number;
  /** Minimum single-operation amount in minor units. */
  minMinor: bigint;
  /** Maximum single-operation / balance amount in minor units (< 2^53 for exact storage). */
  maxMinor: bigint;
  operations: readonly string[];
}

const ALL_OPS = [
  "DEPOSIT",
  "WITHDRAWAL",
  "TRANSFER",
  "TRADE",
  "P2P_ESCROW",
  "REFUND",
] as const;

export const CURRENCIES: Record<string, CurrencyConfig> = {
  USD: { code: "USD", kind: "fiat", decimals: 2, minMinor: 1n, maxMinor: 100_000_000_000n, operations: ALL_OPS }, // 1,000,000,000.00
  // Payment-rail-only fiat currencies: can be received/refunded externally but are never held in wallets.
  PKR: { code: "PKR", kind: "fiat", decimals: 2, minMinor: 1n, maxMinor: 9_000_000_000_000_000n - 1n, operations: ["DEPOSIT", "REFUND"] },
  EUR: { code: "EUR", kind: "fiat", decimals: 2, minMinor: 1n, maxMinor: 100_000_000_000n, operations: ["DEPOSIT", "REFUND"] },
  GBP: { code: "GBP", kind: "fiat", decimals: 2, minMinor: 1n, maxMinor: 100_000_000_000n, operations: ["DEPOSIT", "REFUND"] },
  BTC: { code: "BTC", kind: "crypto", decimals: 8, minMinor: 1n, maxMinor: 2_100_000_000_000_000n, operations: ALL_OPS }, // 21,000,000 BTC
  ETH: { code: "ETH", kind: "crypto", decimals: 8, minMinor: 1n, maxMinor: 9_000_000_000_000_000n - 1n, operations: ALL_OPS },
  XRP: { code: "XRP", kind: "crypto", decimals: 8, minMinor: 1n, maxMinor: 9_000_000_000_000_000n - 1n, operations: ALL_OPS },
  BCH: { code: "BCH", kind: "crypto", decimals: 8, minMinor: 1n, maxMinor: 2_100_000_000_000_000n, operations: ALL_OPS },
  USDT: { code: "USDT", kind: "crypto", decimals: 8, minMinor: 1n, maxMinor: 9_000_000_000_000_000n - 1n, operations: ALL_OPS },
};

export const SUPPORTED_CURRENCY_CODES = Object.keys(CURRENCIES) as readonly string[];

export class MoneyError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "MoneyError";
    this.code = code;
  }
}

export function getCurrencyConfig(code: string): CurrencyConfig {
  const cfg = CURRENCIES[String(code || "").toUpperCase()];
  if (!cfg) throw new MoneyError("UNSUPPORTED_CURRENCY", `Unsupported currency "${code}".`);
  return cfg;
}

export function pow10(n: number): bigint {
  return 10n ** BigInt(n);
}

/** Parse a decimal into { int, scale } without using floating point arithmetic. */
export function parseDecimal(input: number | string): { int: bigint; scale: number } {
  let s: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) throw new MoneyError("INVALID_AMOUNT", "Amount must be a finite number.");
    s = numberToPlainString(input);
  } else {
    s = String(input).trim();
  }
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new MoneyError("INVALID_AMOUNT", `Invalid decimal value "${s}".`);
  const [, sign, whole, frac = ""] = m;
  const int = BigInt(whole + frac) * (sign === "-" ? -1n : 1n);
  return { int, scale: frac.length };
}

function numberToPlainString(n: number): string {
  let s = String(n);
  if (!/e/i.test(s)) return s;
  // Expand exponent notation exactly from the shortest round-trip representation.
  const m = /^([+-]?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(s);
  if (!m) throw new MoneyError("INVALID_AMOUNT", `Cannot expand number ${s}.`);
  const [, sign, whole, frac = "", expStr] = m;
  const exp = parseInt(expStr, 10);
  const digits = whole + frac;
  const pointPos = whole.length + exp;
  if (pointPos <= 0) s = `0.${"0".repeat(-pointPos)}${digits}`;
  else if (pointPos >= digits.length) s = digits + "0".repeat(pointPos - digits.length);
  else s = `${digits.slice(0, pointPos)}.${digits.slice(pointPos)}`;
  return sign + s;
}

export function roundDiv(numerator: bigint, denominator: bigint, rounding: RoundingPolicy): bigint {
  if (denominator === 0n) throw new MoneyError("DIVISION_BY_ZERO", "Division by zero.");
  const neg = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  let q = n / d;
  const r = n % d;
  if (r !== 0n) {
    if (rounding === "UP") q += 1n;
    else if (rounding === "HALF_UP" && r * 2n >= d) q += 1n;
  }
  return neg ? -q : q;
}

/**
 * Strict conversion of a user-supplied amount to minor units.
 * Extra precision beyond the currency's decimals is REJECTED, never silently rounded,
 * except IEEE-754 representation noise (< 1e-9 of one minor unit) on JSON numbers.
 */
export function toMinor(amount: number | string, currency: string): bigint {
  const cfg = getCurrencyConfig(currency);
  const { int, scale } = parseDecimal(amount);
  if (scale <= cfg.decimals) return int * pow10(cfg.decimals - scale);
  const extra = scale - cfg.decimals;
  const div = pow10(extra);
  const remainder = int % div;
  if (remainder === 0n) return int / div;
  if (typeof amount === "number") {
    // Accept float noise: remainder within 1e-9 of a whole minor unit.
    const rAbs = remainder < 0n ? -remainder : remainder;
    const tolerance = div / 1_000_000_000n;
    if (rAbs <= tolerance || div - rAbs <= tolerance) return roundDiv(int, div, "HALF_UP");
  }
  throw new MoneyError(
    "INVALID_PRECISION",
    `Amount ${amount} exceeds the ${cfg.decimals}-decimal precision supported for ${cfg.code}.`
  );
}

export function fromMinor(minor: bigint, currency: string): string {
  const cfg = getCurrencyConfig(currency);
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const s = abs.toString().padStart(cfg.decimals + 1, "0");
  const whole = s.slice(0, s.length - cfg.decimals);
  const frac = s.slice(s.length - cfg.decimals);
  return `${neg ? "-" : ""}${whole}${cfg.decimals ? "." + frac : ""}`;
}

/** Exact JS number for storage/JSON. Safe because every currency max < 2^53 minor units. */
export function minorToNumber(minor: bigint): number {
  if (minor > BigInt(Number.MAX_SAFE_INTEGER) || minor < -BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new MoneyError("AMOUNT_OUT_OF_RANGE", "Amount exceeds exact storage range.");
  }
  return Number(minor);
}

export function minorToDisplayNumber(minor: bigint, currency: string): number {
  return Number(fromMinor(minor, currency));
}

export function numberMinorFromStored(value: unknown): bigint {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return 0n;
  return BigInt(Math.round(n));
}

export function assertWithinLimits(minor: bigint, currency: string, operation?: string): void {
  const cfg = getCurrencyConfig(currency);
  if (minor < cfg.minMinor) {
    throw new MoneyError("AMOUNT_BELOW_MINIMUM", `Amount is below the ${cfg.code} minimum (${fromMinor(cfg.minMinor, cfg.code)}).`);
  }
  if (minor > cfg.maxMinor) {
    throw new MoneyError("AMOUNT_ABOVE_MAXIMUM", `Amount exceeds the ${cfg.code} maximum (${fromMinor(cfg.maxMinor, cfg.code)}).`);
  }
  if (operation && !cfg.operations.includes(operation)) {
    throw new MoneyError("OPERATION_NOT_SUPPORTED", `${cfg.code} does not support ${operation}.`);
  }
}

/** Validated positive strict amount -> minor units. */
export function parsePositiveAmountMinor(amount: unknown, currency: string, operation?: string): bigint {
  if (amount === null || amount === undefined || amount === "" || typeof amount === "boolean" || typeof amount === "object") {
    throw new MoneyError("INVALID_AMOUNT", "Amount must be a valid positive number greater than zero.");
  }
  const minor = toMinor(amount as number | string, currency);
  if (minor <= 0n) throw new MoneyError("INVALID_AMOUNT", "Amount must be a valid positive number greater than zero.");
  assertWithinLimits(minor, currency, operation);
  return minor;
}

/** fee = amount * rateMicros / 1_000_000 (rateMicros is parts-per-million: 1500 = 0.15%). */
export function applyRateMicros(amountMinor: bigint, rateMicros: bigint | number, rounding: RoundingPolicy): bigint {
  return roundDiv(amountMinor * BigInt(rateMicros), 1_000_000n, rounding);
}

/** Decimal rate descriptor, e.g. "0.0035714286" -> { num, den }. */
export function parseRate(rate: number | string): { num: bigint; den: bigint; text: string } {
  const { int, scale } = parseDecimal(rate);
  if (int <= 0n) throw new MoneyError("INVALID_RATE", "Exchange rate must be positive.");
  return { num: int, den: pow10(scale), text: String(rate) };
}

/**
 * notional = quantity(base) * price(quote per 1 base), result in quote minor units.
 * quantityMinor is in base minor units; price is an exact decimal (string preferred).
 */
export function notionalMinor(
  quantityMinor: bigint,
  baseCurrency: string,
  price: number | string,
  quoteCurrency: string,
  rounding: RoundingPolicy
): bigint {
  const base = getCurrencyConfig(baseCurrency);
  const quote = getCurrencyConfig(quoteCurrency);
  const p = parseRate(price);
  // quantityReal = qty / 10^bd ; priceReal = num/den ; resultMinor = quantityReal * priceReal * 10^qd
  const numerator = quantityMinor * p.num * pow10(quote.decimals);
  const denominator = pow10(base.decimals) * p.den;
  return roundDiv(numerator, denominator, rounding);
}

export interface ConversionRecord {
  sourceCurrency: string;
  destinationCurrency: string;
  rate: string;
  sourceMinor: number;
  convertedMinor: number;
  rounding: RoundingPolicy;
  quoteReference: string;
  quotedAt: string;
  source: string;
}

/** Converts sourceMinor (src currency) to destination currency using an explicit quoted rate (dst per 1 src). */
export function convertMinor(
  sourceMinor: bigint,
  sourceCurrency: string,
  destinationCurrency: string,
  rate: number | string,
  rounding: RoundingPolicy = "DOWN"
): bigint {
  const src = getCurrencyConfig(sourceCurrency);
  const dst = getCurrencyConfig(destinationCurrency);
  const r = parseRate(rate);
  const numerator = sourceMinor * r.num * pow10(dst.decimals);
  const denominator = pow10(src.decimals) * r.den;
  return roundDiv(numerator, denominator, rounding);
}
