import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { canManageUsers, normalizeRole, ROLE_DEFINITIONS } from "@/lib/permissions";
import { appendAuditLogTx, getBootstrapState, hashPassword } from "@/lib/serverBootstrap";
import { authorizeApiAction, forbiddenError, jsonError } from "@/lib/apiHelpers";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "system", action: "view" });
    if (!auth.ok) return auth.response;
    if (!canManageUsers(auth.actor.user || auth.actor.userRole)) {
      return forbiddenError("⛔ عرض إدارة المستخدمين محصور بمدير النظام");
    }

    const includeArchived = req.nextUrl.searchParams.get("includeArchived") === "true";
    const state = await getBootstrapState();
    const users = includeArchived ? state.users : state.users.filter((u) => !u.archivedAt);
    return NextResponse.json({ users, total: users.length }, { status: 200 });
  } catch (error) {
    console.error("GET /api/users error:", error);
    return jsonError("تعذر تحميل قائمة المستخدمين", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "system",
      action: "create",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    if (!canManageUsers(actor.user || actor.userRole)) {
      return forbiddenError("⛔ إدارة وإضافة حسابات المستخدمين محصورة بمدير النظام العام");
    }

    const name = String(body.name || "").trim();
    const email = String(body.email || "").trim() || `user-${Date.now()}@uas-ye.com`;
    const role = normalizeRole(String(body.role || "FIELD_ACCOUNTANT").trim());
    const department =
      String(body.department || "").trim() || ROLE_DEFINITIONS[role].departmentAr;
    const rawPassword = typeof body.password === "string" ? body.password : "";
    const passwordTrimmed = rawPassword.trim();
    if (passwordTrimmed && passwordTrimmed.length < 8) {
      return jsonError("يجب أن تتكون كلمة المرور من 8 أحرف على الأقل / Password must be at least 8 characters", 400);
    }
    const generatedTempPassword = !passwordTrimmed;
    const password = passwordTrimmed || crypto.randomBytes(12).toString("base64url");
    const assignedProjects = Array.isArray(body.assignedProjects)
      ? JSON.stringify(body.assignedProjects.map(String))
      : JSON.stringify(["p1", "p2", "p3"]);

    if (!name) {
      return jsonError("يرجى إدخال اسم المستخدم", 400);
    }

    const avatarChar = name.charAt(0) || "م";
    const baseUsername =
      String(body.username || "").trim() ||
      email.split("@")[0].replace(/[^a-zA-Z0-9_]/g, "_") ||
      `user_${Date.now()}`;

    await prisma.$transaction(async (tx) => {
      const existingEmail = await tx.user.findUnique({ where: { email } });
      const uniqueEmail = existingEmail ? `${Date.now()}-${email}` : email;

      const existingUser = await tx.user.findUnique({ where: { username: baseUsername } });
      const uniqueUsername = existingUser ? `${baseUsername}_${Date.now().toString().slice(-4)}` : baseUsername;

      const user = await tx.user.create({
        data: {
          username: uniqueUsername,
          name,
          fullName: String(body.fullName || `${name} - ${ROLE_DEFINITIONS[role].labelAr}`),
          email: uniqueEmail,
          passwordHash: hashPassword(password),
          mustChangePassword: generatedTempPassword || body.mustChangePassword === true,
          role,
          department,
          active: true,
          avatarChar,
          assignedProjects,
        },
      });

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: "إضافة مستخدم نظام",
        entityReference: user.id,
        details: `${name} (${role})`,
      });
    });

    const state = await getBootstrapState();
    return NextResponse.json(
      {
        state,
        ...(generatedTempPassword ? { temporaryPassword: password } : {}),
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("POST /api/users error:", error);
    return jsonError("تعذر إضافة المستخدم", 500);
  }
});
