import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { requireUser } from "../auth/middleware.js";
import { ApiError } from "../http/errors.js";
import { validateBody } from "../http/request-validation.js";
import {
  createInstallmentPlanSchema,
  payInstallmentSchema,
  updateInstallmentPlanSchema,
} from "./schemas.js";
import type { PrismaInstallmentService } from "./service.js";
import type {
  CreateInstallmentPlanInput,
  PayInstallmentInput,
  UpdateInstallmentPlanInput,
} from "./types.js";

const idSchema = z.string().uuid();

export function createInstallmentRouter(service: PrismaInstallmentService): Router {
  const router = Router();
  router.use(requireUser);
  router.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-8", legacyHeaders: false }));
  const paymentLimit = rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
  });

  router.get("/", async (request, response) => {
    const includeArchived = request.query.include_archived === "1";
    const [plans, summary] = await Promise.all([
      service.list(request.authUser!.id, includeArchived),
      service.summary(request.authUser!.id),
    ]);
    response.set("Cache-Control", "no-store");
    response.json({ plans, summary });
  });

  router.get("/summary", async (request, response) => {
    response.set("Cache-Control", "no-store");
    response.json(await service.summary(request.authUser!.id));
  });

  router.post(
    "/",
    validateBody(createInstallmentPlanSchema),
    async (request, response) => {
      const body = request.body as CreateInstallmentPlanInput;
      const plan = await service.create(request.authUser!.id, body);
      response.status(201).json({ plan });
    },
  );

  router.get("/:id", async (request, response) => {
    const parsed = idSchema.safeParse(request.params.id);
    if (!parsed.success) throw new ApiError(400, "INVALID_ID", "شناسهٔ طرح معتبر نیست.");
    const plan = await service.get(request.authUser!.id, parsed.data);
    if (!plan) throw new ApiError(404, "NOT_FOUND", "طرح اقساط پیدا نشد.");
    response.set("Cache-Control", "no-store");
    response.json({ plan });
  });

  router.patch(
    "/:id",
    validateBody(updateInstallmentPlanSchema),
    async (request, response) => {
      const parsed = idSchema.safeParse(request.params.id);
      if (!parsed.success) throw new ApiError(400, "INVALID_ID", "شناسهٔ طرح معتبر نیست.");
      const plan = await service.update(
        request.authUser!.id,
        parsed.data,
        request.body as UpdateInstallmentPlanInput,
      );
      response.json({ plan });
    },
  );

  router.post("/:id/cancel", async (request, response) => {
    const parsed = idSchema.safeParse(request.params.id);
    if (!parsed.success) throw new ApiError(400, "INVALID_ID", "شناسهٔ طرح معتبر نیست.");
    response.json({ plan: await service.cancel(request.authUser!.id, parsed.data) });
  });

  router.post("/:id/archive", async (request, response) => {
    const parsed = idSchema.safeParse(request.params.id);
    if (!parsed.success) throw new ApiError(400, "INVALID_ID", "شناسهٔ طرح معتبر نیست.");
    response.json({ plan: await service.archive(request.authUser!.id, parsed.data) });
  });

  router.post(
    "/:id/payments",
    paymentLimit,
    validateBody(payInstallmentSchema),
    async (request, response) => {
      const parsed = idSchema.safeParse(request.params.id);
      if (!parsed.success) throw new ApiError(400, "INVALID_ID", "شناسهٔ طرح معتبر نیست.");
      const result = await service.pay(
        request.authUser!.id,
        parsed.data,
        request.body as PayInstallmentInput,
      );
      response.status(result.idempotent ? 200 : 201).json(result);
    },
  );

  return router;
}
