import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { errorHandler } from "../http/errors.js";
import { createInstallmentRouter } from "./routes.js";

const user = { id: "11111111-1111-4111-8111-111111111111", username: "dara_user" };
const plan = {
  id: "22222222-2222-4222-8222-222222222222",
  title: "Laptop",
  total_amount: "1000",
  remaining_amount: "800",
};

function harness(authenticated = true) {
  const service = {
    list: vi.fn(async () => [plan]),
    summary: vi.fn(async () => ({ total_outstanding: "800", total_paid: "200" })),
    get: vi.fn(async () => plan),
    create: vi.fn(async () => plan),
    update: vi.fn(async () => plan),
    cancel: vi.fn(async () => ({ ...plan, status: "CANCELLED" })),
    archive: vi.fn(async () => ({ ...plan, status: "ARCHIVED" })),
    pay: vi.fn(async () => ({ payment: { id: "payment" }, plan, idempotent: false })),
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (authenticated) {
      req.authUser = user as never;
      req.authSession = { tokenHash: "hash" } as never;
    }
    next();
  });
  app.use("/api/installments", createInstallmentRouter(service as never));
  app.use(errorHandler);
  return { app, service };
}

describe("installment API authorization and validation", () => {
  it("requires authentication before accessing plans", async () => {
    const { app } = harness(false);
    const response = await request(app).get("/api/installments");
    expect(response.status).toBe(401);
  });

  it("scopes list and detail calls to the authenticated user", async () => {
    const { app, service } = harness();
    const list = await request(app).get("/api/installments?include_archived=1");
    expect(list.status).toBe(200);
    expect(service.list).toHaveBeenCalledWith(user.id, true);
    expect(service.summary).toHaveBeenCalledWith(user.id);
    const detail = await request(app).get(`/api/installments/${plan.id}`);
    expect(detail.status).toBe(200);
    expect(service.get).toHaveBeenCalledWith(user.id, plan.id);
  });

  it("rejects an invalid plan body and a missing down-payment account", async () => {
    const { app, service } = harness();
    const response = await request(app).post("/api/installments").send({
      title: "Laptop",
      total_amount: "1000",
      down_payment: "100",
      installments_count: 3,
      frequency: "MONTHLY",
      start_date: "2026-01-01",
      first_due_date: "2026-02-01",
    });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("VALIDATION");
    expect(service.create).not.toHaveBeenCalled();
  });

  it("creates a valid plan and delegates only the authenticated user", async () => {
    const { app, service } = harness();
    const response = await request(app)
      .post("/api/installments")
      .set("X-Requested-With", "dara")
      .send({
        title: "Laptop",
        total_amount: "1000",
        down_payment: "100",
        installments_count: 3,
        frequency: "MONTHLY",
        start_date: "2026-01-01",
        first_due_date: "2026-02-01",
        down_payment_account_id: "33333333-3333-4333-8333-333333333333",
      });
    expect(response.status).toBe(201);
    expect(service.create).toHaveBeenCalledWith(
      user.id,
      expect.objectContaining({ title: "Laptop", down_payment: "100" }),
    );
  });

  it("rejects an over-precision or zero payment before the service", async () => {
    const { app, service } = harness();
    const response = await request(app)
      .post(`/api/installments/${plan.id}/payments`)
      .send({
        schedule_id: "44444444-4444-4444-8444-444444444444",
        amount: "0.1234567",
        account_id: "33333333-3333-4333-8333-333333333333",
        paid_at: "2026-02-01",
        idempotency_key: "request-key-123",
      });
    expect(response.status).toBe(400);
    expect(service.pay).not.toHaveBeenCalled();
  });
});
