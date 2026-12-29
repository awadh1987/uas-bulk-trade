import { NextRequest, NextResponse } from "next/server";
import { recordUserSessionRevocation } from "@/lib/controlPanel/governanceStore";
import { getActiveTenantId } from "@/lib/tenant";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { canManageUsers, normalizeRole } from "@/lib/permissions";
import { appendAuditLogTx, getBootstrapState, hashPassword, parseAssignedProjects } from "@/lib/serverBootstrap";
import { authorizeApiAction, forbiddenError, jsonError } from "@/lib/apiHelpers";
import { archiveOrRestoreUser, safeDeleteOrArchiveUser } from "@/lib/userLifecycle";
import type { UasUser } from "@/types/uas";

export const PATCH = withTenantRoute(async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const decodedId = decodeURIComponent(id).trim();
    const body = (await req.json()) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "system",
      action: "edit",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    if (!canManageUsers(actor.user || actor.userRole)) {
      return forbiddenError("⛔ إدارة صلاحيات وحسابات المستخدمين محصورة بمدير النظام العام");
    }

    const lifecycleAction = String(body.action || "").trim().toLowerCase();
    if (lifecycleAction === "archive" || lifecycleAction === "restore") {
      const outcome = await archiveOrRestoreUser(decodedId, lifecycleAction, actor);
      if (!outcome.ok) {
        return NextResponse.json(
          {
            error: outcome.error || outcome.message,
            message: outcome.message,
            code: outcome.code,
          },
          { status: outcome.status }
        );
      }
      const state = await getBootstrapState();
      return NextResponse.json({
        success: true,
        archived: Boolean(outcome.archived),
        restored: Boolean(outcome.restored),
        seatsReleased: outcome.seatsReleased ?? 0,
        message: outcome.message,
        state,
      });
    }

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.user.findFirst({
        where: {
          OR: [
            { id: decodedId },
            { email: decodedId.toLowerCase() },
            { username: decodedId },
            { username: decodedId.toLowerCase() },
            { name: decodedId },
          ],
        },
      });
      if (!existing) return { notFound: true as const };

      const toggleActive = body.toggleActive === true;
      const nextActive = toggleActive
        ? !(existing.active && existing.isActive)
        : typeof body.isActive === "boolean"
        ? body.isActive
        : typeof body.active === "boolean"
        ? body.active
        : existing.active;

      const nextName = body.name ? String(body.name).trim() : existing.name;
      const nextDisplayName =
        body.displayName !== undefined ? String(body.displayName).trim() : existing.displayName;
      const nextPhone =
        body.phone !== undefined ? String(body.phone).trim() : existing.phone;
      const nextEmail =
        body.email !== undefined ? String(body.email).trim().toLowerCase() : existing.email;
      const nextAvatar = body.avatarChar
        ? String(body.avatarChar).trim().slice(0, 2)
        : existing.avatarChar;
      const nextAvatarColor =
        body.avatarColor !== undefined ? String(body.avatarColor).trim() : existing.avatarColor;
      const nextRole = body.role ? normalizeRole(String(body.role)) : existing.role;
      const nextDepartment = body.department !== undefined
        ? String(body.department).trim()
        : existing.department;
      const nextAssigned = Array.isArray(body.assignedProjects)
        ? JSON.stringify(body.assignedProjects.map(String))
        : existing.assignedProjects;

      const nextUseCustom =
        typeof body.useCustomPermissions === "boolean"
          ? body.useCustomPermissions
          : existing.useCustomPermissions;

      const nextCustomAllowed =
        Array.isArray(body.customAllowedGroups)
          ? JSON.stringify(body.customAllowedGroups)
          : typeof body.customAllowedGroups === "string"
          ? body.customAllowedGroups
          : existing.customAllowedGroups;

      const nextCustomPerms =
        typeof body.customPermissionsJson === "object" && body.customPermissionsJson !== null
          ? JSON.stringify(body.customPermissionsJson)
          : typeof body.customPermissionsJson === "string"
          ? body.customPermissionsJson
          : existing.customPermissionsJson;

      const nextMustChangePass =
        typeof body.mustChangePassword === "boolean"
          ? body.mustChangePassword
          : existing.mustChangePassword;

      const newPassword = body.newPassword ? String(body.newPassword) : "";
      if (newPassword && newPassword.trim().length < 8) {
        throw new Error("PASSWORD_TOO_SHORT: يجب أن تتكون كلمة المرور من 8 أحرف على الأقل / Password must be at least 8 characters");
      }

      const beforeSnapshot = {
        role: existing.role,
        department: existing.department,
        active: existing.active && existing.isActive,
        useCustomPermissions: existing.useCustomPermissions,
        customAllowedGroups: existing.customAllowedGroups,
        customPermissionsJson: existing.customPermissionsJson,
        assignedProjects: existing.assignedProjects,
      };

      const afterSnapshot = {
        role: nextRole,
        department: nextDepartment,
        active: nextActive,
        useCustomPermissions: nextUseCustom,
        customAllowedGroups: nextCustomAllowed,
        customPermissionsJson: nextCustomPerms,
        assignedProjects: nextAssigned,
      };

      const diff: Record<string, { before: unknown; after: unknown }> = {};
      for (const key of Object.keys(afterSnapshot) as Array<keyof typeof afterSnapshot>) {
        if (beforeSnapshot[key] !== afterSnapshot[key]) {
          diff[key] = { before: beforeSnapshot[key], after: afterSnapshot[key] };
        }
      }

      const updated = await tx.user.update({
        where: { id: existing.id },
        data: {
          active: nextActive,
          isActive: nextActive,
          name: nextName,
          displayName: nextDisplayName,
          phone: nextPhone,
          email: nextEmail,
          avatarChar: nextAvatar,
          avatarColor: nextAvatarColor,
          role: nextRole,
          department: nextDepartment,
          assignedProjects: nextAssigned,
          useCustomPermissions: nextUseCustom,
          customAllowedGroups: nextCustomAllowed,
          customPermissionsJson: nextCustomPerms,
          mustChangePassword: nextMustChangePass,
          ...(newPassword ? { passwordHash: hashPassword(newPassword), passwordUpdatedAt: new Date() } : {}),
        },
      });

      const securityStateChanged =
        Boolean(newPassword) ||
        nextRole !== existing.role ||
        nextActive !== (existing.active && existing.isActive) ||
        nextUseCustom !== existing.useCustomPermissions ||
        nextCustomAllowed !== existing.customAllowedGroups ||
        nextCustomPerms !== existing.customPermissionsJson;
      if (securityStateChanged) {
        recordUserSessionRevocation(getActiveTenantId(), existing.id, {
          blockSignIn: !nextActive,
          reason: !nextActive ? "USER_DEACTIVATED" : newPassword ? "PASSWORD_CHANGED" : "ROLE_OR_PERMISSIONS_CHANGED",
          updatedBy: actor.userId || "admin",
        });
      }

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: toggleActive
          ? "تغيير حالة مستخدم"
          : body.useCustomPermissions !== undefined
          ? "تعديل صلاحيات مخصصة لمستخدم"
          : "تحديث حساب مستخدم",
        entityReference: `User:${existing.id}`,
        details: JSON.stringify({
          targetUser: updated.displayName || updated.name,
          diff,
        }),
      });

      let parsedAllowed: string[] = [];
      try {
        if (updated.customAllowedGroups) {
          const p = JSON.parse(updated.customAllowedGroups);
          if (Array.isArray(p)) parsedAllowed = p.map(String);
        }
      } catch {
        parsedAllowed = [];
      }

      let parsedPerms: Record<string, boolean> = {};
      try {
        if (updated.customPermissionsJson) {
          const p = JSON.parse(updated.customPermissionsJson);
          if (p && typeof p === "object") parsedPerms = p;
        }
      } catch {
        parsedPerms = {};
      }

      const mapped: UasUser = {
        id: updated.id,
        username: updated.username,
        name: updated.name,
        fullName: updated.fullName,
        displayName: updated.displayName ?? "",
        phone: updated.phone ?? "",
        email: updated.email,
        role: updated.role,
        department: updated.department,
        active: updated.active && updated.isActive,
        isActive: updated.isActive && updated.active,
        archivedAt: updated.archivedAt ? updated.archivedAt.toISOString() : null,
        avatarChar: updated.avatarChar,
        avatarUrl: updated.avatarUrl ?? "",
        avatarColor: updated.avatarColor ?? "#059669",
        preferredLang: updated.preferredLang ?? "ar",
        preferredCurrency: updated.preferredCurrency ?? "YER",
        preferredTheme: updated.preferredTheme ?? "emerald",
        defaultModule: updated.defaultModule ?? "",
        lastLoginAt: updated.lastLoginAt ? updated.lastLoginAt.toISOString() : null,
        useCustomPermissions: updated.useCustomPermissions,
        customAllowedGroups: parsedAllowed,
        customPermissionsJson: parsedPerms,
        mustChangePassword: updated.mustChangePassword,
        passwordUpdatedAt: updated.passwordUpdatedAt ? updated.passwordUpdatedAt.toISOString() : null,
        assignedProjects: parseAssignedProjects(updated.assignedProjects),
      };

      return {
        notFound: false as const,
        updated: mapped,
        diff,
      };
    });

    if (result.notFound) return jsonError(`المستخدم غير موجود (${decodedId})`, 404);

    const state = await getBootstrapState();
    return NextResponse.json({ user: result.updated, diff: result.diff, state });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("PASSWORD_TOO_SHORT:")) {
      return jsonError(error.message.replace(/^PASSWORD_TOO_SHORT:\s*/, ""), 400);
    }
    console.error("PATCH /api/users/[id] error:", error);
    return jsonError("تعذر تحديث بيانات وصلاحيات المستخدم", 500);
  }
});

export const DELETE = withTenantRoute(async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const decodedId = decodeURIComponent(id).trim();
    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const auth = await authorizeApiAction(body, req, {
      moduleId: "system",
      action: "delete",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;
    if (!canManageUsers(actor.user || actor.userRole)) {
      return forbiddenError("⛔ حذف أو أرشفة حسابات المستخدمين محصور بمدير النظام العام");
    }
    const targetEmail = String(body.targetUserEmail || body.email || "").trim();
    const outcome = await safeDeleteOrArchiveUser(decodedId, actor, { targetEmail });
    if (!outcome.ok) {
      return NextResponse.json(
        {
          error: outcome.error || outcome.message,
          message: outcome.message,
          code: outcome.code,
          guardReason: outcome.guardReason,
          guidance: outcome.guidance,
        },
        { status: outcome.status }
      );
    }

    const state = await getBootstrapState();
    return NextResponse.json({
      success: true,
      deleted: outcome.deleted,
      archived: outcome.archived,
      seatsReleased: outcome.seatsReleased,
      linkedCount: outcome.linkedCount ?? 0,
      guardReason: outcome.guardReason,
      guidance: outcome.guidance,
      message: outcome.message,
      state,
    });
  } catch (error) {
    console.error("DELETE /api/users/[id] error:", error);
    const detail = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      {
        error: `تعذر حذف أو أرشفة المستخدم: ${detail}`,
        message: `تعذر حذف أو أرشفة المستخدم: ${detail}`,
      },
      { status: 500 }
    );
  }
});
