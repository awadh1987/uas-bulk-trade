import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execSync } from "node:child_process";
import type { RuntimeMode } from "./licensing/licenseSchema";

export interface RuntimeConfig {
  mode: RuntimeMode;
  port: number;
  host: string;
  cloudUrl: string;
  customDomain?: string;
  dataPath?: string;
}

const LEGACY_CLOUD_URL = "https://qat.world";

export function resolveDefaultRuntimePort(): number {
  const raw = String(process.env.PORT || process.env.NEXT_PUBLIC_DEFAULT_PORT || "").trim();
  const parsed = Number.parseInt(raw, 10);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
    return parsed;
  }
  return 3000;
}

export function resolveDefaultCloudServerUrl(): string {
  const rawAppUrl = String(process.env.NEXT_PUBLIC_APP_URL || "").trim().replace(/\/+$/, "");
  if (rawAppUrl && /^https?:\/\//i.test(rawAppUrl)) {
    try {
      const host = new URL(rawAppUrl).hostname.toLowerCase();
      if (host && host !== "localhost" && host !== "127.0.0.1" && host !== "::1") {
        return rawAppUrl;
      }
    } catch {
      // Ignore malformed NEXT_PUBLIC_APP_URL
    }
  }

  const rawDomain = String(process.env.APP_DOMAIN || process.env.NEXT_PUBLIC_APP_DOMAIN || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//i, "")
    .split("/")[0]
    ?.split(":")[0]
    ?.replace(/^www\./, "");
  if (rawDomain && rawDomain !== "localhost" && rawDomain !== "127.0.0.1" && rawDomain !== "::1") {
    return `https://${rawDomain}`;
  }

  return LEGACY_CLOUD_URL;
}

function getDefaultConfig(): RuntimeConfig {
  return {
    mode: "local",
    port: resolveDefaultRuntimePort(),
    host: "127.0.0.1",
    cloudUrl: resolveDefaultCloudServerUrl(),
    customDomain: "",
    dataPath: process.platform === "win32" ? "C:\\UAS-Data" : path.resolve(process.cwd(), "data"),
  };
}

export function getRuntimeConfigFilePaths(): string[] {
  const paths: string[] = [];
  if (process.platform === "win32") {
    paths.push("C:\\UAS-Data\\uas.runtime.json");
    paths.push("C:\\UAS\\uas.runtime.json");
  }
  paths.push(path.resolve(process.cwd(), "uas.runtime.json"));
  return paths;
}

export function getRuntimeConfig(): RuntimeConfig {
  const defaultConfig = getDefaultConfig();
  const candidates = getRuntimeConfigFilePaths();
  for (const p of candidates) {
    try {
      if (fs.existsSync(/*turbopackIgnore: true*/ p)) {
        const raw = fs.readFileSync(/*turbopackIgnore: true*/ p, "utf8");
        const parsed = JSON.parse(raw);
        const parsedCloudUrl =
          typeof parsed.cloudUrl === "string" ? parsed.cloudUrl.trim().replace(/\/+$/, "") : "";
        const resolvedCloudUrl =
          !parsedCloudUrl ||
          (parsedCloudUrl.toLowerCase() === LEGACY_CLOUD_URL &&
            defaultConfig.cloudUrl.toLowerCase() !== LEGACY_CLOUD_URL)
            ? defaultConfig.cloudUrl
            : parsedCloudUrl;
        return {
          ...defaultConfig,
          ...parsed,
          port:
            typeof parsed.port === "number" && Number.isInteger(parsed.port) && parsed.port > 0
              ? parsed.port
              : defaultConfig.port,
          cloudUrl: resolvedCloudUrl,
          mode: ["local", "lan", "cloud"].includes(parsed.mode) ? parsed.mode : "local",
        };
      }
    } catch {
      // Continue
    }
  }
  return { ...defaultConfig };
}

export function saveRuntimeConfig(patch: Partial<RuntimeConfig>): RuntimeConfig {
  const current = getRuntimeConfig();
  const updated: RuntimeConfig = {
    ...current,
    ...patch,
  };

  // Adjust host binding based on mode
  if (updated.mode === "lan") {
    updated.host = "0.0.0.0";
  } else if (updated.mode === "local") {
    updated.host = "127.0.0.1";
  }

  let targetPath = path.resolve(process.cwd(), "uas.runtime.json");
  if (process.platform === "win32" && fs.existsSync("C:\\UAS-Data")) {
    targetPath = "C:\\UAS-Data\\uas.runtime.json";
  } else if (process.platform === "win32" && fs.existsSync("C:\\UAS")) {
    targetPath = "C:\\UAS\\uas.runtime.json";
  }

  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  fs.writeFileSync(targetPath, JSON.stringify(updated, null, 2), "utf8");

  // If switched to LAN mode on Windows, ensure firewall rule exists
  if (updated.mode === "lan" && process.platform === "win32") {
    ensureWindowsFirewallRule(updated.port);
  }

  return updated;
}

export function getServerLanIps(): string[] {
  const interfaces = os.networkInterfaces();
  const ips: string[] = [];

  for (const name of Object.keys(interfaces)) {
    const list = interfaces[name];
    if (!list) continue;
    for (const net of list) {
      if (net.family === "IPv4" && !net.internal) {
        ips.push(net.address);
      }
    }
  }

  // Sort preferred LAN IP ranges (192.168.x.x, 10.x.x.x, 172.16-31.x.x)
  ips.sort((a, b) => {
    const aIs192 = a.startsWith("192.168.") ? 1 : 0;
    const bIs192 = b.startsWith("192.168.") ? 1 : 0;
    return bIs192 - aIs192;
  });

  return ips.length > 0 ? ips : ["127.0.0.1"];
}

export function getLanServerUrl(port: number = resolveDefaultRuntimePort()): string {
  const ips = getServerLanIps();
  const primaryIp = ips[0] || "127.0.0.1";
  return `http://${primaryIp}:${port}`;
}

export function ensureWindowsFirewallRule(port: number = resolveDefaultRuntimePort()): { success: boolean; message: string } {
  if (process.platform !== "win32") {
    return { success: true, message: "Firewall rule not needed on non-Windows OS" };
  }

  try {
    const checkScript = `powershell -NoProfile -NonInteractive -Command "if (!(Get-NetFirewallRule -DisplayName 'UAS Accounting LAN' -ErrorAction SilentlyContinue)) { New-NetFirewallRule -DisplayName 'UAS Accounting LAN' -Direction Inbound -LocalPort ${port} -Protocol TCP -Action Allow -Profile Any | Out-Null; Write-Output 'CREATED' } else { Write-Output 'EXISTS' }"`;
    const res = execSync(checkScript, { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    return { success: true, message: res === "CREATED" ? "Firewall rule created" : "Firewall rule already active" };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "";
    return { success: false, message: message || "Failed to configure Windows Firewall (administrator privilege may be required)" };
  }
}

export async function verifyCloudHealth(url: string): Promise<{ healthy: boolean; status?: number; error?: string }> {
  try {
    const cleanUrl = url.trim().replace(/\/+$/, "");
    const res = await fetch(`${cleanUrl}/api/public/verify`, {
      method: "GET",
      headers: { "User-Agent": "UAS-Runtime-Orchestrator/1.0" },
      signal: AbortSignal.timeout(5000),
    });
    return { healthy: res.ok, status: res.status };
  } catch (e: unknown) {
    const error = e instanceof Error ? e.message : "";
    return { healthy: false, error: error || "Connection timeout or unreachable host" };
  }
}
