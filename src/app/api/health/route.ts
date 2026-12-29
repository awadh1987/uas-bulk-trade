import { NextResponse } from "next/server";
import { defaultPrisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export async function GET() {
  const startedAt = Date.now();
  try {
    await Promise.race([
      defaultPrisma.$queryRawUnsafe("SELECT 1"),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("HEALTH_DB_TIMEOUT")), 3_000)
      ),
    ]);
    return NextResponse.json(
      {
        ok: true,
        status: "healthy",
        db: "ok",
        uptimeSec: Math.floor(process.uptime()),
        latencyMs: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      }
    );
  } catch {
    return NextResponse.json(
      {
        ok: false,
        status: "degraded",
        db: "error",
        uptimeSec: Math.floor(process.uptime()),
        latencyMs: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      }
    );
  }
}
