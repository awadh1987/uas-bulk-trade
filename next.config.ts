import type { NextConfig } from "next";

const isCapacitorExport = process.env.CAPACITOR_EXPORT === "1";

const nextConfig: NextConfig = {
  ...(isCapacitorExport ? { output: "export" } : process.env.UAS_STANDALONE === "1" ? { output: "standalone" } : {}),
  experimental: {
    webpackMemoryOptimizations: true,
  },
  typescript: {
    ignoreBuildErrors: process.env.SKIP_NEXT_TYPECHECK === "1",
  },
  env: {
    NEXT_PUBLIC_APP_DOMAIN: process.env.NEXT_PUBLIC_APP_DOMAIN || process.env.APP_DOMAIN || "",
    NEXT_PUBLIC_APP_URL:
      process.env.NEXT_PUBLIC_APP_URL ||
      (process.env.APP_DOMAIN ? `https://${process.env.APP_DOMAIN}` : ""),
    NEXT_PUBLIC_DEFAULT_PORT:
      process.env.UAS_BUILD_TARGET === "cloud"
        ? process.env.NEXT_PUBLIC_DEFAULT_PORT || process.env.PORT || ""
        : "",
  },
  outputFileTracingExcludes: {
    "*": [
      "./android/**",
      "./ios/**",
      "./release/**",
      "./tests/**",
      "./docs/**",
      "./out/**",
      "./.config/**",
      "./tmp/**",
      "./.venv-adk/**",
      "./.venvs/**",
      "./COMPREHENSIVE-SYSTEM-AUDIT/**",
    ],
  },
  productionBrowserSourceMaps: false,
  images: {
    unoptimized: isCapacitorExport,
  },
  ...(!isCapacitorExport
    ? {
        async headers() {
          const securityHeaders = [
            { key: "X-Content-Type-Options", value: "nosniff" },
            { key: "X-Frame-Options", value: "SAMEORIGIN" },
            { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
            {
              key: "Permissions-Policy",
              value: "camera=(self), microphone=(self), geolocation=(), payment=(), usb=()",
            },
            {
              key: "Content-Security-Policy",
              value:
                "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss:; media-src 'self' blob: data:; frame-ancestors 'self'; base-uri 'self'; object-src 'none';",
            },
          ];
          return [
            {
              source: "/:path*",
              headers: securityHeaders,
            },
            {
              source: "/api/public/tenant/:asset(logo|favicon|asset|og-image)",
              headers: [
                { key: "X-Content-Type-Options", value: "nosniff" },
                { key: "Content-Security-Policy", value: "default-src 'none'; sandbox" },
                { key: "Cross-Origin-Resource-Policy", value: "same-site" },
              ],
            },
            {
              source: "/icons/:path*",
              headers: [
                {
                  key: "Cache-Control",
                  value: "public, max-age=31536000, immutable",
                },
              ],
            },
            {
              source: "/_next/static/:path*",
              headers: [
                {
                  key: "Cache-Control",
                  value: "public, max-age=31536000, immutable",
                },
              ],
            },
            {
              source: "/downloads/uas-trading-ye.apk",
              headers: [
                {
                  key: "Content-Type",
                  value: "application/vnd.android.package-archive",
                },
                {
                  key: "Content-Disposition",
                  value: 'attachment; filename="uas-trading-ye.apk"',
                },
                {
                  key: "Cache-Control",
                  value: "no-cache, no-store, must-revalidate",
                },
              ],
            },
            {
              source: "/downloads/uas-trading-ye-setup.exe",
              headers: [
                {
                  key: "Content-Type",
                  value: "application/vnd.microsoft.portable-executable",
                },
                {
                  key: "Content-Disposition",
                  value: 'attachment; filename="uas-trading-ye-setup.exe"',
                },
                {
                  key: "Cache-Control",
                  value: "no-cache, no-store, must-revalidate",
                },
              ],
            },
            {
              source: "/downloads/:path*.apk",
              headers: [
                {
                  key: "Content-Type",
                  value: "application/vnd.android.package-archive",
                },
                {
                  key: "Content-Disposition",
                  value: 'attachment; filename="UAS-Accounting.apk"',
                },
                {
                  key: "Cache-Control",
                  value: "no-cache, no-store, must-revalidate",
                },
              ],
            },
            {
              source: "/downloads/:path*.exe",
              headers: [
                {
                  key: "Content-Type",
                  value: "application/vnd.microsoft.portable-executable",
                },
                {
                  key: "Content-Disposition",
                  value: 'attachment; filename="UAS-Setup-Win64.exe"',
                },
                {
                  key: "Cache-Control",
                  value: "no-cache, no-store, must-revalidate",
                },
              ],
            },
            {
              source: "/downloads/version.json",
              headers: [
                {
                  key: "Content-Type",
                  value: "application/json",
                },
                {
                  key: "Cache-Control",
                  value: "no-cache, no-store, must-revalidate",
                },
              ],
            },
          ];
        },
      }
    : {}),
};

export default nextConfig;
