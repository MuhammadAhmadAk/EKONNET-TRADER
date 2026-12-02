import React, { useState } from "react";
import { SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";

type Tab = "wallet" | "markets" | "qrpay" | "security";

export default function App() {
  const [tab, setTab] = useState<Tab>("wallet");

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.brand}>EKONNET MOBILE</Text>
        <Text style={styles.sub}>Trades • Payments • Sovereign Vault</Text>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {tab === "wallet" && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Multi-Currency Wallet</Text>
            <Text style={styles.balance}>\$12,450.00 USD</Text>
            <Text style={styles.meta}>Synced with ekonnet.com/api/wallet (BTC, ETH, XRP, BCH, USD)</Text>
          </View>
        )}

        {tab === "markets" && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Live Markets (Crypto • Forex • Shares)</Text>
            <Text style={styles.meta}>• BTC/USD — Direct & P2P Settlement</Text>
            <Text style={styles.meta}>• 168+ Forex Pairs (/api/market/forex)</Text>
            <Text style={styles.meta}>• Global Equities (/api/market/stocks)</Text>
          </View>
        )}

        {tab === "qrpay" && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Mobile QR / NFC Tap-to-Pay (Sec 58)</Text>
            <Text style={styles.meta}>
              Scan merchant QR or tap NFC terminal at shops, stations, and gates using your Ekonnet Wallet.
            </Text>
          </View>
        )}

        {tab === "security" && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Biometric & 2FA Protection (Sec 61)</Text>
            <Text style={styles.meta}>
              Face ID, Fingerprint, TOTP 2FA, and OAuth2 SSO ready for Ekonnet accounts.
            </Text>
          </View>
        )}
      </ScrollView>

      <View style={styles.nav}>
        {(["wallet", "markets", "qrpay", "security"] as Tab[]).map((t) => (
          <TouchableOpacity key={t} onPress={() => setTab(t)} style={[styles.navBtn, tab === t && styles.navActive]}>
            <Text style={styles.navText}>{t.toUpperCase()}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#020617" },
  header: { padding: 20, borderBottomWidth: 1, borderBottomColor: "#1e293b" },
  brand: { color: "#f97316", fontSize: 20, fontWeight: "800" },
  sub: { color: "#94a3b8", fontSize: 12, marginTop: 2 },
  content: { padding: 16, gap: 12 },
  card: { backgroundColor: "#0f172a", borderRadius: 16, padding: 18, borderWidth: 1, borderColor: "#1e293b" },
  cardTitle: { color: "#ffffff", fontSize: 16, fontWeight: "700", marginBottom: 8 },
  balance: { color: "#34d399", fontSize: 26, fontWeight: "800", marginBottom: 6 },
  meta: { color: "#cbd5e1", fontSize: 13, lineHeight: 20 },
  nav: { flexDirection: "row", borderTopWidth: 1, borderTopColor: "#1e293b", padding: 8, gap: 6 },
  navBtn: { flex: 1, paddingVertical: 10, borderRadius: 10, alignItems: "center", backgroundColor: "#0f172a" },
  navActive: { backgroundColor: "#f97316" },
  navText: { color: "#ffffff", fontSize: 11, fontWeight: "700" },
});
