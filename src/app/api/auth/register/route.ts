import { NextResponse } from "next/server";
import { generateEkonnetId, calculateAge } from "@/lib/utils";
import { createUser, getUserById, createAuditLog } from "@/lib/dbService";
import { User } from "@/lib/types";
import { signAuthToken, AUTH_COOKIE_NAME, AUTH_COOKIE_OPTIONS } from "@/lib/jwt";
import { hashPassword } from "@/lib/password";
import { getClientMeta } from "@/lib/requestMeta";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { 
      username, 
      password,
      fullName, 
      dob, 
      emails, 
      phones, 
      country = "United States", 
      city = "New York", 
      agreedTerms,
      packageTier = "Free" 
    } = body;

    const limited = await enforceRequestRateLimit(request, {
      scope: "auth.register",
      limit: 10,
      windowMs: 60 * 60 * 1000,
      account: typeof username === "string" ? username : Array.isArray(emails) ? emails[0] : null,
      accountLimit: 5,
      accountWindowMs: 60 * 60 * 1000,
    });
    if (limited.response) return limited.response;

    if (!username || !fullName || !dob || !emails?.length) {
      return NextResponse.json({ error: "Missing required registration fields (username, full name, DOB, and primary email)." }, { status: 400 });
    }

    if (!password || String(password).length < 6) {
      return NextResponse.json({ error: "Password is required and must be at least 6 characters long." }, { status: 400 });
    }

    // Check if username already exists
    const existing = await getUserById(username);
    if (existing) {
      return NextResponse.json({ error: "Username is already registered. Please choose another username." }, { status: 409 });
    }

    // Strict 18+ validation (Section 30)
    const age = calculateAge(dob);
    if (age < 18) {
      return NextResponse.json(
        { error: "Regulatory Notice: Under Section 30 compliance, registration is strictly prohibited for persons under 18 years of age." },
        { status: 403 }
      );
    }

    // Mandatory terms agreement (Section 31)
    if (!agreedTerms) {
      return NextResponse.json(
        { error: "Please accept the Terms of Service, Risk Disclosure, and Privacy Policy to proceed." },
        { status: 400 }
      );
    }

    const autoId = generateEkonnetId("EKON");

    // Standardize 3 personal emails and 2 phone numbers
    const cleanEmails = Array.isArray(emails) ? emails.filter(Boolean) : [emails];
    const cleanPhones = Array.isArray(phones) ? phones.filter(Boolean) : phones ? [phones] : [];

    // Production Salted Bcrypt Password Hashing
    const hashedPassword = await hashPassword(String(password));

    const newUser: User = {
      id: autoId,
      username: username.toLowerCase().trim(),
      password: hashedPassword,
      fullName,
      role: "user",
      emails: cleanEmails,
      phones: cleanPhones,
      dateOfBirth: dob,
      age,
      country,
      city,
      kycStatus: "pending",
      packageTier: packageTier as User["packageTier"],
      isLocked: false,
      failedLoginAttempts: 0,
      twoFactorEnabled: false,
      twoFactorType: "totp",
      createdAt: new Date().toISOString(),
      // Money is never minted at registration. A demo balance is only possible in non-production
      // when explicitly enabled, and it is journaled as an opening balance by the wallet service.
      walletBalances:
        process.env.ALLOW_DEMO_ONBOARDING_BALANCE === "true" && process.env.NODE_ENV !== "production"
          ? { USD: 1000.0, BTC: 0.05, XRP: 500, ETH: 0.5, BCH: 2.0 }
          : { USD: 0, BTC: 0, XRP: 0, ETH: 0, BCH: 0 }
    };

    await createUser(newUser);

    // Audit registration
    const regMeta = getClientMeta(request);
    await createAuditLog({
      userId: newUser.id,
      userName: newUser.username,
      role: "user",
      actionType: "LOGIN",
      description: `New user account created with 18+ age verification (${age} yrs) [JWT Issued]`,
      ipAddress: regMeta.ip,
      location: `${city}, ${country} · ${regMeta.country}`,
      status: "SUCCESS"
    });

    // Issue Production JWT Token
    const token = await signAuthToken({
      userId: newUser.id,
      username: newUser.username,
      role: "user",
      fullName: newUser.fullName,
      email: cleanEmails[0] || "",
      kycStatus: newUser.kycStatus,
      packageTier: newUser.packageTier
    });

    const sanitizedUser = { ...newUser };
    delete sanitizedUser.password;

    const response = NextResponse.json({
      success: true,
      message: "Account created successfully. Unique Ekonnet ID assigned.",
      user: sanitizedUser
    }, { status: 201 });

    // Set cryptographically signed JWT in httpOnly Secure Cookie
    response.cookies.set({
      ...AUTH_COOKIE_OPTIONS,
      value: token
    });

    return response;

  } catch (error: any) {
    console.error("REGISTER ERROR:", error);
    return NextResponse.json({ error: error?.message || "Registration processing failed." }, { status: 500 });
  }
}
