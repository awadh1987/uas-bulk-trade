import type { CapacitorConfig } from "@capacitor/cli";

const flavor = (process.env.UAS_FLAVOR || "tradingye").trim().toLowerCase();
const isQatFlavor = flavor === "qat";

const defaultPortalUrl = isQatFlavor ? "https://qat.world" : "https://trading-ye.online";
const serverUrl = process.env.CAPACITOR_SERVER_URL?.trim() || defaultPortalUrl;

const config: CapacitorConfig = {
  appId: isQatFlavor ? "com.uas.accounting" : "com.uas.accounting.tradingye",
  appName: isQatFlavor ? "UAS Accounting" : "UAS Trading-YE",
  webDir: "out",
  backgroundColor: isQatFlavor ? "#f8fafc" : "#064e3b",
  server: {
    url: serverUrl,
    errorPath: "offline.html",
    androidScheme: "http",
    iosScheme: "capacitor",
    cleartext: true,
    allowNavigation: isQatFlavor
      ? ["*", "192.168.*.*", "10.*.*.*", "172.*.*.*", "localhost", "qat.world", "*.qat.world"]
      : [
          "*",
          "192.168.*.*",
          "10.*.*.*",
          "172.*.*.*",
          "localhost",
          "trading-ye.online",
          "*.trading-ye.online",
        ],
  },
  android: {
    allowMixedContent: true,
    buildOptions: {
      releaseType: "APK",
    },
  },
  ios: {
    contentInset: "automatic",
  },
};

export default config;
