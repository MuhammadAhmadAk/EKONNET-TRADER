"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import Navbar from "@/components/landing/Navbar";
import LiveTicker from "@/components/landing/LiveTicker";
import HeroSection from "@/components/landing/HeroSection";
import LiveMarketOverview from "@/components/landing/LiveMarketOverview";
import AdvancedTradingSection from "@/components/landing/AdvancedTradingSection";
import TradingPillars from "@/components/landing/TradingPillars";
import PaymentRailSection from "@/components/landing/PaymentRailSection";
import PricingPackages from "@/components/landing/PricingPackages";
import BigFeatureAdvertisements from "@/components/landing/BigFeatureAdvertisements";
import SovereignEcosystemShowcase from "@/components/landing/SovereignEcosystemShowcase";
import FloatingEcosystemDock from "@/components/landing/FloatingEcosystemDock";
import InteractiveTradingTerminal from "@/components/landing/InteractiveTradingTerminal";
import TutorialVideoShowcase from "@/components/landing/TutorialVideoShowcase";
import Footer from "@/components/landing/Footer";
import UserLoginModal from "@/components/auth/UserLoginModal";
import UserRegisterModal from "@/components/auth/UserRegisterModal";
import { CheckCircle2 } from "lucide-react";

export default function LandingPage() {
  const router = useRouter();
  const [isLoginOpen, setIsLoginOpen] = useState(false);
  const [isRegisterOpen, setIsRegisterOpen] = useState(false);
  const [activeNotification, setActiveNotification] = useState("");

  // Check URL query parameters or hash to open login/register modals automatically or display KYC approved alert
  React.useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const authAction = params.get("auth");
      const kycStatus = params.get("kyc");
      const hash = window.location.hash;

      if (kycStatus) {
        // A URL parameter is not proof of approval. Direct the user to their
        // authenticated KYC status instead of asserting a verification result.
        setActiveNotification("Returned from identity verification. Sign in to view your current KYC status.");
        setTimeout(() => setActiveNotification(""), 8000);
      }

      if (authAction === "login" || hash === "#login") {
        setIsLoginOpen(true);
      } else if (authAction === "register" || hash === "#register") {
        setIsRegisterOpen(true);
      }
    } catch (e) {}
  }, []);

  const handleRegisterSuccess = (newUser: any) => {
    setActiveNotification(`Welcome to Ekonnet, ${newUser.fullName}! Your User ID is ${newUser.id}.`);
    setTimeout(() => setActiveNotification(""), 5000);
    const params = new URLSearchParams(window.location.search);
    const fromParam = params.get("from");
    if (fromParam && fromParam.startsWith("/") && fromParam !== "/dashboard") {
      router.push(fromParam);
    } else {
      router.push("/dashboard");
    }
  };

  const handleLoginSuccess = (user?: any) => {
    setActiveNotification(`Welcome back${user?.fullName ? ', ' + user.fullName : ''}! Authentication successful.`);
    setTimeout(() => setActiveNotification(""), 4000);
    const params = new URLSearchParams(window.location.search);
    const fromParam = params.get("from");
    
    // Only redirect if an explicit destination was requested (e.g., /trades, /payments)
    // Never bounce to /dashboard and back to / when logging in from the homepage!
    if (fromParam && fromParam.startsWith("/") && fromParam !== "/dashboard") {
      router.push(fromParam);
      return;
    }

    if (fromParam === "/dashboard" && user?.kycStatus !== "approved") {
      router.push("/dashboard");
      return;
    }

    // Otherwise, stay smoothly on the current page with instant navbar profile rendering!
  };

  return (
    <div className="min-h-screen flex flex-col bg-transparent">
      {/* <FloatingEcosystemDock currentPlatformId="ekonnet" /> */}
      
      {/* Toast Notification */}
      {activeNotification && (
        <div className="fixed top-24 right-6 z-50 p-4 rounded-2xl bg-white/95 dark:bg-[#080c16]/95 backdrop-blur-xl border border-emerald-500/40 text-emerald-600 dark:text-emerald-300 text-xs shadow-2xl flex items-center space-x-3">
          <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
          <span>{activeNotification}</span>
        </div>
      )}

      {/* Main High-Tech Navbar */}
      <Navbar 
        onOpenLogin={() => setIsLoginOpen(true)}
        onOpenRegister={() => setIsRegisterOpen(true)}
      />

      {/* Real-time Rolling Ticker (5 Base Pairs) */}
      <LiveTicker />

      {/* Main Landing Sections */}
      <main className="flex-grow">
        
        {/* Browzzit Style Hero Section */}
        <HeroSection 
          onOpenRegister={() => setIsRegisterOpen(true)}
          onOpenLogin={() => setIsLoginOpen(true)}
        />

        {/* Browzzit Style Live Market Prices Overview */}
        <LiveMarketOverview />

        {/* Browzzit Style Advanced Trading Made Easy */}
        <AdvancedTradingSection 
          onOpenRegister={() => setIsRegisterOpen(true)}
          onOpenLogin={() => setIsLoginOpen(true)}
        />
        
        {/* Commented out per request: Multi-Asset Trading Engine */}
        {/* <TradingPillars /> */}
        
        <PaymentRailSection />
        
        {/* Commented out per request: Flexible Account Tiers & Deals Packages */}
        {/* <PricingPackages 
          onSelectPackage={() => setIsRegisterOpen(true)}
        /> */}
        
        {/* Commented out per request: Stop Installing Clunky Softwares. Trade Direct in Your Browser */}
        {/* <BigFeatureAdvertisements 
          onOpenRegister={() => setIsRegisterOpen(true)}
          onOpenLogin={() => setIsLoginOpen(true)}
        /> */}

        {/* Commented out per request: 5-PLATFORM SOVEREIGN ECOSYSTEM MASTER ADVERTISEMENT BILLBOARD */}
        {/* <SovereignEcosystemShowcase 
          onOpenRegister={() => setIsRegisterOpen(true)}
          onOpenLogin={() => setIsLoginOpen(true)}
        /> */}
        
        {/* BITFINEX-STYLE ADVANCED WEB TRADING TERMINAL */}
        <InteractiveTradingTerminal 
          onOpenRegister={() => setIsRegisterOpen(true)} 
        />

        {/* BITFINEX 2-STYLE VIDEO TUTORIAL SHOWCASE & ACADEMY */}
        <TutorialVideoShowcase 
          onOpenRegister={() => setIsRegisterOpen(true)} 
        />
      </main>

      {/* Global Informational & Legal Footer */}
      <Footer />

      {/* User Login & Registration Modals */}
      <UserLoginModal 
        isOpen={isLoginOpen}
        onClose={() => setIsLoginOpen(false)}
        onSuccess={handleLoginSuccess}
        onSwitchToRegister={() => {
          setIsLoginOpen(false);
          setIsRegisterOpen(true);
        }}
      />

      <UserRegisterModal 
        isOpen={isRegisterOpen}
        onClose={() => setIsRegisterOpen(false)}
        onSuccess={handleRegisterSuccess}
        onSwitchToLogin={() => {
          setIsRegisterOpen(false);
          setIsLoginOpen(true);
        }}
      />

    </div>
  );
}
