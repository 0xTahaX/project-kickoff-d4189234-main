import type { PrismaClient } from "../generated/prisma/client.js";

const ADMIN_TRANSACTION_MAX_WAIT_MS = 20_000;

export type AdminRole = "USER" | "ADMIN";

export interface AdminUserSummary {
  id: string;
  username: string;
  display_name: string | null;
  email: string | null;
  role: AdminRole;
  calendar: string;
  created_at: string;
  onboarding_step: number;
}

export interface AdminStats {
  total_users: number;
  admin_users: number;
  new_users_7d: number;
  active_sessions: number;
}

export interface AdminAuditEntry {
  id: string;
  actor_username: string;
  target_username: string | null;
  action: string;
  outcome: string;
  created_at: string;
}

export interface AdminService {
  stats(): Promise<AdminStats>;
  listUsers(query: string, limit: number): Promise<AdminUserSummary[]>;
  setRole(
    actorId: string,
    targetUserId: string,
    role: AdminRole,
  ): Promise<{ id: string; role: AdminRole }>;
  listAudit(limit: number): Promise<AdminAuditEntry[]>;
}

// این سرویس فقط اطلاعات مدیریتی لازم را برمی‌گرداند؛ تراکنش، حساب و رمز هرگز در DTO نیست.
export class PrismaAdminService implements AdminService {
  constructor(private readonly prisma: PrismaClient) {}

  async stats(): Promise<AdminStats> {
    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 86_400_000);
    const [total, admins, recent, sessions] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.count({ where: { role: "ADMIN" } }),
      this.prisma.user.count({ where: { createdAt: { gte: sevenDaysAgo } } }),
      this.prisma.session.count({ where: { expiresAt: { gt: now } } }),
    ]);
    return {
      total_users: total,
      admin_users: admins,
      new_users_7d: recent,
      active_sessions: sessions,
    };
  }

  async listUsers(query: string, limit: number): Promise<AdminUserSummary[]> {
    const search = query.trim();
    const users = await this.prisma.user.findMany({
      where: search
        ? {
            OR: [
              { username: { contains: search, mode: "insensitive" } },
              { displayName: { contains: search, mode: "insensitive" } },
              { email: { contains: search, mode: "insensitive" } },
            ],
          }
        : {},
      orderBy: { createdAt: "desc" },
      take: Math.min(Math.max(limit, 1), 100),
      select: {
        id: true,
        username: true,
        displayName: true,
        email: true,
        role: true,
        calendar: true,
        createdAt: true,
        onboardingStep: true,
      },
    });
    return users.map((user) => ({
      id: user.id,
      username: user.username,
      display_name: user.displayName,
      email: user.email,
      role: user.role,
      calendar: user.calendar,
      created_at: user.createdAt.toISOString(),
      onboarding_step: user.onboardingStep,
    }));
  }

  async setRole(
    actorId: string,
    targetUserId: string,
    role: AdminRole,
  ): Promise<{ id: string; role: AdminRole }> {
    if (actorId === targetUserId) {
      throw new Error("SELF_ROLE_CHANGE");
    }
    return this.prisma.$transaction(
      async (tx) => {
        const target = await tx.user.findUnique({
          where: { id: targetUserId },
          select: { id: true, role: true, username: true },
        });
        if (!target) throw new Error("USER_NOT_FOUND");
        if (target.role === "ADMIN" && role === "USER") {
          const adminCount = await tx.user.count({ where: { role: "ADMIN" } });
          if (adminCount <= 1) throw new Error("LAST_ADMIN");
        }
        const updated = await tx.user.update({
          where: { id: targetUserId },
          data: { role },
          select: { id: true, role: true },
        });
        await tx.adminAuditLog.create({
          data: {
            actorId,
            targetUserId,
            action: "user.role_changed",
            outcome: "success",
            metadata: { from: target.role, to: role, username: target.username },
          },
        });
        return { id: updated.id, role: updated.role };
      },
      { maxWait: ADMIN_TRANSACTION_MAX_WAIT_MS, timeout: ADMIN_TRANSACTION_MAX_WAIT_MS },
    );
  }

  async listAudit(limit: number): Promise<AdminAuditEntry[]> {
    const records = await this.prisma.adminAuditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: Math.min(Math.max(limit, 1), 100),
      include: {
        actor: { select: { username: true } },
        target: { select: { username: true } },
      },
    });
    return records.map((record) => ({
      id: record.id,
      actor_username: record.actor.username,
      target_username: record.target?.username ?? null,
      action: record.action,
      outcome: record.outcome,
      created_at: record.createdAt.toISOString(),
    }));
  }
}
