import { NextResponse } from "next/server";
import { FinancialValidationError, FinancialStoreUnavailableError } from "./walletService";
import { FeeConfigurationMissingError } from "./feePolicy";
import { MoneyError } from "./money";
import { ProviderNotConfiguredError, ProviderTimeoutError, ProviderRejectedError } from "./paymentProviders";

export function financeErrorResponse(error: any, label: string) {
  if (error instanceof FinancialValidationError) {
    return NextResponse.json(
      {
        success: false,
        error: error.message,
        code: error.code,
        ...(error.shortfall !== undefined ? { shortfall: error.shortfall } : {}),
        ...(error.liquiditySource !== undefined ? { liquiditySource: error.liquiditySource } : {}),
      },
      { status: error.statusCode }
    );
  }
  if (error instanceof FeeConfigurationMissingError) return NextResponse.json({ success: false, error: error.message, code: error.code }, { status: 503 });
  if (error instanceof FinancialStoreUnavailableError) return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
  if (error instanceof MoneyError) return NextResponse.json({ success: false, error: error.message, code: error.code }, { status: 400 });
  if (error instanceof ProviderNotConfiguredError) return NextResponse.json({ success: false, error: error.message, code: error.code }, { status: 409 });
  if (error instanceof ProviderTimeoutError) return NextResponse.json({ success: false, error: error.message, code: error.code }, { status: 504 });
  if (error instanceof ProviderRejectedError) return NextResponse.json({ success: false, error: error.message, code: error.code }, { status: 422 });
  console.error(`${label} error:`, error);
  return NextResponse.json({ success: false, error: "Financial operation failed" }, { status: 500 });
}
