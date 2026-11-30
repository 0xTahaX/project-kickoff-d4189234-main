import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createAdminRouter } from "./routes.js";
import { errorHandler } from "../http/errors.js";
import type { AdminService } from "./service.js";

const adminUser = {
  id: "11111111-1111-4111-8111-111111111111",
  username: "admin",
  role: "ADMIN" as const,
};
const normalUser = { ...adminUser, username: "normal", role: "USER" as const };

function appFor(role: "ADMIN" | "USER", service: AdminService) {
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.authUser = { ...(role === "ADMIN" ? adminUser : normalUser) } as never;
    request.authSession = { tokenHash: "session-hash" } as never;
    next();
  });
  app.use("/api/admin", createAdminRouter(service));
  app.use(errorHandler);
  return app;
}

function fakeService(): AdminService {
  return {
    stats: vi.fn(async () => ({
      total_users: 4,
      admin_users: 1,
      new_users_7d: 2,
      active_sessions: 3,
    })),
    listUsers: vi.fn(async () => [
      {
        id: adminUser.id,
        username: "admin",
        display_name: "مدیر",
        email: null,
        role: "ADMIN" as const,
        calendar: "jalali",
        created_at: new Date().toISOString(),
        onboarding_step: 0,
      },
    ]),
    setRole: vi.fn(async (_actor, target, role) => ({ id: target, role })),
    listAudit: vi.fn(async () => []),
  };
}

describe("admin API authorization", () => {
  it("rejects a normal user before calling the admin service", async () => {
    const service = fakeService();
    const response = await request(appFor("USER", service)).get("/api/admin/stats");
    expect(response.status).toBe(403);
    expect(response.body.code).toBe("FORBIDDEN");
    expect(service.stats).not.toHaveBeenCalled();
  });

  it("allows an administrator to read non-financial stats and users", async () => {
    const service = fakeService();
    const app = appFor("ADMIN", service);
    const stats = await request(app).get("/api/admin/stats");
    expect(stats.status).toBe(200);
    expect(stats.body.admin_users).toBe(1);
    const users = await request(app).get("/api/admin/users?q=admin");
    expect(users.status).toBe(200);
    expect(users.body.users[0].username).toBe("admin");
    expect(service.listUsers).toHaveBeenCalledWith("admin", 50);
  });

  it("rejects invalid role values and delegates valid changes", async () => {
    const service = fakeService();
    const app = appFor("ADMIN", service);
    const invalid = await request(app)
      .patch("/api/admin/users/22222222-2222-4222-8222-222222222222/role")
      .send({ role: "OWNER" });
    expect(invalid.status).toBe(400);
    const valid = await request(app)
      .patch("/api/admin/users/22222222-2222-4222-8222-222222222222/role")
      .send({ role: "ADMIN" });
    expect(valid.status).toBe(200);
    expect(service.setRole).toHaveBeenCalledWith(
      adminUser.id,
      "22222222-2222-4222-8222-222222222222",
      "ADMIN",
    );
  });
});
