import type { NextConfig } from "next";

const isCapacitorExport = process.env.CAPACITOR_EXPORT === "1";

const nextConfig: NextConfig = {
  ...(isCapacitorExport ? { output: "export" } : { output: "standalone" }),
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
    ],
  },
  productionBrowserSourceMaps: false,
  images: {
    unoptimized: true,
  },
  ...(!isCapacitorExport
    ? {
        async headers() {
          return [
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
