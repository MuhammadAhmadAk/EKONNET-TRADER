import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = "https://ekonnet.com";
  const now = new Date();
  const publicRoutes = [
    "",
    "/about",
    "/tutorials",
    "/support",
    "/report-abuse",
    "/security",
    "/explorer",
    "/payments",
    "/trades",
    "/trades/crypto/direct",
    "/trades/crypto/p2p",
    "/trades/crypto/third-party",
    "/trades/forex",
    "/trades/shares",
  ];

  return publicRoutes.map((route) => ({
    url: `${base}${route}`,
    lastModified: now,
    changeFrequency: route === "" ? "daily" : "weekly",
    priority: route === "" ? 1.0 : 0.8,
  }));
}
