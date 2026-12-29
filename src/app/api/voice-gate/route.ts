import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { extractSessionTokenFromRequest } from "@/lib/authSession";
import { jsonError, unauthorizedError } from "@/lib/apiHelpers";
import { requireSuperadminRootAuth } from "@/lib/licensing/superadminLicenseService";

export const dynamic = "force-dynamic";

const GATE_BASE_URL = (process.env.TRADING_YE_GATE_URL || "http://127.0.0.1:8765")
  .trim()
  .replace(/\/+$/, "");

function getGateToken(): string | null {
  const token = (process.env.TRADING_YE_GATE_TOKEN || "").trim();
  return token.length >= 16 ? token : null;
}

function buildHeaders(token: string, sessionToken?: string | null): HeadersInit {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    Authorization: `Bearer ${token}`,
  };
  if (sessionToken) {
    headers["X-UAS-Session-Token"] = sessionToken;
  }
  return headers;
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  const session = extractSessionTokenFromRequest(req);
  if (!session.payload) {
    return unauthorizedError(
      "غير مصرح: يرجى تسجيل الدخول بحساب مالك المنصة / Authentication required"
    );
  }
  const auth = await requireSuperadminRootAuth(req);
  if (!auth.ok) return auth.response;

  const gateToken = getGateToken();
  if (!gateToken) {
    return jsonError("VOICE_GATE_NOT_CONFIGURED", 503);
  }

  const action = (req.nextUrl.searchParams.get("action") || "health").trim().toLowerCase();
  if (action !== "health") {
    return NextResponse.json({ ok: false, error: "unsupported_action" }, { status: 400 });
  }
  try {
    const resp = await fetch(`${GATE_BASE_URL}/health`, {
      method: "GET",
      headers: buildHeaders(gateToken),
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    const text = await resp.text();
    try {
      return NextResponse.json(JSON.parse(text), { status: resp.status });
    } catch {
      return NextResponse.json({ raw: text }, { status: resp.status });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "gate_unreachable";
    return NextResponse.json({ ok: false, status: "unreachable", error: message }, { status: 502 });
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  const session = extractSessionTokenFromRequest(req);
  if (!session.payload || !session.token) {
    return unauthorizedError(
      "غير مصرح: يرجى تسجيل الدخول بحساب مالك المنصة / Authentication required"
    );
  }
  const auth = await requireSuperadminRootAuth(req);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const gateToken = getGateToken();
  if (!gateToken) {
    return jsonError("VOICE_GATE_NOT_CONFIGURED", 503);
  }

  const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";
  const pathMap: Record<string, string> = {
    command: "/command",
    approve: "/approve",
    reject: "/reject",
  };
  const targetPath = pathMap[action];
  if (!targetPath) {
    return NextResponse.json({ ok: false, error: "invalid_action" }, { status: 400 });
  }

  // Explicitly allowlist forwarded fields; never forward caller-supplied audio_path or raw body.
  const forwardedPayload: Record<string, unknown> = { action };
  if (typeof body.command === "string") {
    forwardedPayload.command = body.command;
  }
  if (body.locale === "ar" || body.locale === "en") {
    forwardedPayload.locale = body.locale;
  }
  if (typeof body.speak === "boolean") {
    forwardedPayload.speak = body.speak;
  }

  try {
    const resp = await fetch(`${GATE_BASE_URL}${targetPath}`, {
      method: "POST",
      headers: buildHeaders(gateToken, action === "approve" ? session.token : null),
      body: JSON.stringify(forwardedPayload),
      cache: "no-store",
      signal: AbortSignal.timeout(action === "approve" ? 20_000 : 12_000),
    });
    const text = await resp.text();
    try {
      return NextResponse.json(JSON.parse(text), { status: resp.status });
    } catch {
      return NextResponse.json({ raw: text }, { status: resp.status });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "gate_request_failed";
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
});
