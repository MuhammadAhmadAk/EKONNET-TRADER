import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/about", "/tutorials", "/support", "/report-abuse", "/security", "/explorer", "/trades/"],
        disallow: ["/admin", "/admin/", "/portal-mgmt-auth", "/dashboard", "/api/"],
      },
    ],
    sitemap: "https://ekonnet.com/sitemap.xml",
  };
}
