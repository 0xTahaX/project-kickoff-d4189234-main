import { Router, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { requireUser } from "../auth/middleware.js";
import { ApiError } from "../http/errors.js";
import { validateBody } from "../http/request-validation.js";
import type { AdminService } from "./service.js";

const roleSchema = z.object({ role: z.enum(["USER", "ADMIN"]) }).strict();

// کنترل نقش فقط از دیتابیس/نشست انجام می‌شود؛ هدر یا بدنهٔ کلاینت هرگز مبنای دسترسی نیست.
export const requireAdmin: RequestHandler = (request, _response, next) => {
  if (!request.authUser || request.authUser.role !== "ADMIN") {
    next(new ApiError(403, "FORBIDDEN", "دسترسی مدیریتی لازم است."));
    return;
  }
  next();
};

export function createAdminRouter(service: AdminService): Router {
  const router = Router();
  router.use(rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false }));
  router.use(requireUser, requireAdmin);

  router.get("/stats", async (_request, response) => {
    response.set("Cache-Control", "no-store");
    response.json(await service.stats());
  });

  router.get("/users", async (request, response) => {
    const query = typeof request.query.q === "string" ? request.query.q : "";
    const limit = Number.parseInt(String(request.query.limit ?? "50"), 10) || 50;
    response.set("Cache-Control", "no-store");
    response.json({ users: await service.listUsers(query, limit) });
  });

  router.patch("/users/:id/role", validateBody(roleSchema), async (request, response) => {
    const body = request.body as z.infer<typeof roleSchema>;
    try {
      const result = await service.setRole(request.authUser!.id, String(request.params.id), body.role);
      response.json(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message === "USER_NOT_FOUND") throw new ApiError(404, "NOT_FOUND", "کاربر پیدا نشد.");
      if (message === "SELF_ROLE_CHANGE")
        throw new ApiError(400, "SELF_ROLE_CHANGE", "نقش حساب خودتان را از این مسیر تغییر ندهید.");
      if (message === "LAST_ADMIN")
        throw new ApiError(409, "LAST_ADMIN", "آخرین مدیر سامانه را نمی‌توان غیرفعال کرد.");
      throw error;
    }
  });

  router.get("/audit", async (request, response) => {
    const limit = Number.parseInt(String(request.query.limit ?? "50"), 10) || 50;
    response.set("Cache-Control", "no-store");
    response.json({ entries: await service.listAudit(limit) });
  });

  return router;
}
