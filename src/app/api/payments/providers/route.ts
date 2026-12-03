import { NextResponse } from "next/server";
import { PAYMENT_PROVIDERS_REGISTRY } from "@/lib/payments/providerRegistry";

export const dynamic = "force-dynamic";

export async function GET() {
  const providers = PAYMENT_PROVIDERS_REGISTRY.map((p) => {
    const configured =
      p.requiredEnvVars.length > 0 &&
      p.requiredEnvVars.every((envName) => Boolean(process.env[envName]));
    return {
      ...p,
      configured,
      liveEnabled: configured && p.integrationStatus !== "NOT_PAYMENT_GATEWAY",
    };
  });

  return NextResponse.json({
    success: true,
    count: providers.length,
    providers,
  });
}
