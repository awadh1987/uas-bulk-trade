import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const GATE_BASE_URL = (process.env.TRADING_YE_GATE_URL || "http://127.0.0.1:8765")
  .trim()
  .replace(/\/+$/, "");

function buildHeaders(): HeadersInit {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
  };
  const token = (process.env.TRADING_YE_GATE_TOKEN || "").trim();
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

export async function GET(req: NextRequest) {
  const action = (req.nextUrl.searchParams.get("action") || "health").trim().toLowerCase();
  if (action !== "health") {
    return NextResponse.json({ ok: false, error: "unsupported_action" }, { status: 400 });
  }
  try {
    const resp = await fetch(`${GATE_BASE_URL}/health`, {
      method: "GET",
      cache: "no-store",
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
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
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

  try {
    const resp = await fetch(`${GATE_BASE_URL}${targetPath}`, {
      method: "POST",
      headers: buildHeaders(),
      body: JSON.stringify(body),
      cache: "no-store",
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
}
