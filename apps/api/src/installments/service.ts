import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { ApiError } from "../http/errors.js";
import {
  buildInstallmentSchedule,
  formatMicros,
  isIsoDate,
  parseAmountToMicros,
  scheduleStatus,
  todayIsoUtc,
  type ScheduleStatus,
} from "./domain.js";
import type {
  CreateInstallmentPlanInput,
  PayInstallmentInput,
  UpdateInstallmentPlanInput,
} from "./types.js";

const MAX_WAIT_MS = 20_000;

type PlanRow = Prisma.InstallmentPlanGetPayload<{
  include: { schedules: true; payments: true };
}>;

type PaymentRow = Prisma.InstallmentPaymentGetPayload<object>;

interface PaymentDto {
  id: string;
  schedule_id: string;
  amount: string;
  paid_at: string;
  transaction_id: string | null;
  note: string;
  created_at: string;
}

interface ScheduleDto {
  id: string;
  sequence: number;
  amount: string;
  due_date: string;
  paid_amount: string;
  remaining_amount: string;
  status: ScheduleStatus;
  payments: PaymentDto[];
}

export interface InstallmentPlanDto {
  id: string;
  title: string;
  notes: string;
  total_amount: string;
  down_payment: string;
  financed_amount: string;
  currency: string;
  installments_count: number;
  frequency: "WEEKLY" | "MONTHLY" | "CUSTOM";
  start_date: string;
  first_due_date: string;
  end_date: string;
  status: "ACTIVE" | "CANCELLED" | "ARCHIVED";
  derived_status: "ACTIVE" | "COMPLETED" | "CANCELLED" | "ARCHIVED";
  paid_amount: string;
  remaining_amount: string;
  monthly_commitment: string;
  next_due_date: string | null;
  overdue_count: number;
  upcoming_count: number;
  progress: number;
  down_payment_paid: boolean;
  created_at: string;
  updated_at: string;
  schedules?: ScheduleDto[];
}

export interface InstallmentSummaryDto {
  total_outstanding: string;
  total_paid: string;
  monthly_commitment: string;
  upcoming_count: number;
  overdue_count: number;
  active_plans: number;
  next_due_date: string | null;
  currency: string;
}

export class PrismaInstallmentService {
  constructor(private readonly prisma: PrismaClient) {}

  async list(userId: string, includeArchived = false): Promise<InstallmentPlanDto[]> {
    const plans = await this.prisma.installmentPlan.findMany({
      where: { userId, ...(includeArchived ? {} : { status: { not: "ARCHIVED" } }) },
      include: { schedules: true, payments: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return plans.map((plan) => this.toDto(plan));
  }

  async summary(userId: string): Promise<InstallmentSummaryDto> {
    const plans = await this.list(userId, true);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { primaryCurrency: true },
    });
    return this.summaryFrom(plans, user?.primaryCurrency ?? "IRR");
  }

  async get(userId: string, id: string): Promise<InstallmentPlanDto | null> {
    const plan = await this.findPlan(userId, id);
    return plan ? this.toDto(plan, true) : null;
  }

  async create(userId: string, input: CreateInstallmentPlanInput): Promise<InstallmentPlanDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { primaryCurrency: true },
    });
    if (!user) throw new ApiError(401, "UNAUTHORIZED", "ابتدا وارد حساب شوید.");
    const currency = user.primaryCurrency;
    let schedules;
    try {
      schedules = buildInstallmentSchedule({
        totalAmount: input.total_amount,
        downPayment: input.down_payment,
        installmentsCount: input.installments_count,
        frequency: input.frequency,
        firstDueDate: input.first_due_date,
        ...(input.custom_due_dates ? { customDueDates: input.custom_due_dates } : {}),
      });
    } catch (error) {
      throw this.domainError(error);
    }
    const downMicros = parseAmountToMicros(input.down_payment);
    if (downMicros > 0n && !input.down_payment_account_id) {
      throw new ApiError(400, "DOWN_PAYMENT_ACCOUNT_REQUIRED", "حساب پیش‌پرداخت را انتخاب کنید.");
    }
    if (input.down_payment_date && !isIsoDate(input.down_payment_date)) {
      throw new ApiError(400, "INVALID_DATE", "تاریخ پیش‌پرداخت معتبر نیست.");
    }
    const downDate = input.down_payment_date ?? input.start_date;
    if (downDate < input.start_date)
      throw new ApiError(400, "INVALID_DATE", "تاریخ پیش‌پرداخت نمی‌تواند قبل از شروع طرح باشد.");
    const occurredAt = new Date(`${downDate}T00:00:00.000Z`);

    let createdPlanId = "";
    await this.prisma.$transaction(
      async (db) => {
        if (downMicros > 0n && input.down_payment_account_id) {
          const account = await db.account.findFirst({
            where: { id: input.down_payment_account_id, userId },
            select: { currency: true },
          });
          if (!account)
            throw new ApiError(409, "ACCOUNT_NOT_FOUND", "حساب پیش‌پرداخت پیدا نشد.");
          if (account.currency !== currency)
            throw new ApiError(409, "CURRENCY_MISMATCH", "ارز حساب با ارز دفتر یکسان نیست.");
        }
        const created = await db.installmentPlan.create({
          data: {
            userId,
            title: input.title,
            notes: input.notes,
            totalAmount: input.total_amount,
            downPayment: input.down_payment,
            currency,
            installmentsCount: input.installments_count,
            frequency: input.frequency,
            startDate: new Date(`${input.start_date}T00:00:00.000Z`),
            firstDueDate: new Date(`${input.first_due_date}T00:00:00.000Z`),
            status: "ACTIVE",
          },
        });
        createdPlanId = created.id;
        let downPaymentTransactionId: string | null = null;
        if (downMicros > 0n && input.down_payment_account_id) {
          downPaymentTransactionId = randomUUID();
          const installmentCategory = await this.expenseCategory(db, userId);
          await db.transaction.create({
            data: {
              id: downPaymentTransactionId,
              userId,
              accountId: input.down_payment_account_id,
              categoryId: installmentCategory.id,
              kind: "EXPENSE",
              amount: input.down_payment,
              currency,
              occurredAt,
              description: `پیش‌پرداخت اقساط: ${input.title}`.slice(0, 200),
              note: input.notes.slice(0, 1000),
            },
          });
          await db.installmentPlan.update({
            where: { id: created.id },
            data: { downPaymentTransactionId, downPaymentPaidAt: occurredAt },
          });
        }
        await db.installmentSchedule.createMany({
          data: schedules.map((schedule) => ({
            planId: created.id,
            userId,
            sequence: schedule.sequence,
            amount: schedule.amount,
            dueDate: new Date(`${schedule.dueDate}T00:00:00.000Z`),
          })),
        });
      },
      { maxWait: MAX_WAIT_MS, timeout: MAX_WAIT_MS },
    );
    const plan = await this.findPlan(userId, createdPlanId);
    if (!plan) throw new ApiError(500, "INTERNAL", "طرح اقساط ایجاد شد اما قابل خواندن نیست.");
    return this.toDto(plan, true);
  }

  async update(
    userId: string,
    id: string,
    input: UpdateInstallmentPlanInput,
  ): Promise<InstallmentPlanDto> {
    const plan = await this.prisma.installmentPlan.findFirst({ where: { id, userId } });
    if (!plan) throw new ApiError(404, "NOT_FOUND", "طرح اقساط پیدا نشد.");
    const updated = await this.prisma.installmentPlan.update({
      where: { id: plan.id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
      include: { schedules: true, payments: true },
    });
    return this.toDto(updated, true);
  }

  async cancel(userId: string, id: string): Promise<InstallmentPlanDto> {
    const plan = await this.findPlan(userId, id);
    if (!plan) throw new ApiError(404, "NOT_FOUND", "طرح اقساط پیدا نشد.");
    if (plan.status === "ARCHIVED") throw new ApiError(409, "ARCHIVED", "طرح آرشیوشده قابل لغو نیست.");
    if (plan.status === "CANCELLED") return this.toDto(plan, true);
    const updated = await this.prisma.installmentPlan.update({
      where: { id: plan.id },
      data: { status: "CANCELLED" },
      include: { schedules: true, payments: true },
    });
    return this.toDto(updated, true);
  }

  async archive(userId: string, id: string): Promise<InstallmentPlanDto> {
    const plan = await this.findPlan(userId, id);
    if (!plan) throw new ApiError(404, "NOT_FOUND", "طرح اقساط پیدا نشد.");
    const dto = this.toDto(plan, true);
    if (dto.remaining_amount !== "0" || dto.derived_status === "ACTIVE")
      throw new ApiError(409, "PLAN_NOT_SETTLED", "طرح دارای قسط پرداخت‌نشده است و قابل آرشیو نیست.");
    const updated = await this.prisma.installmentPlan.update({
      where: { id: plan.id },
      data: { status: "ARCHIVED" },
      include: { schedules: true, payments: true },
    });
    return this.toDto(updated, true);
  }

  async pay(userId: string, id: string, input: PayInstallmentInput) {
    const existing = await this.prisma.installmentPayment.findFirst({
      where: { userId, idempotencyKey: input.idempotency_key },
    });
    if (existing) {
      if (existing.planId !== id)
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "کلید تکرار برای طرح دیگری استفاده شده است.");
      const plan = await this.findPlan(userId, id);
      return { payment: this.paymentDto(existing), plan: plan ? this.toDto(plan, true) : null, idempotent: true };
    }
    let payment: PaymentRow;
    try {
      payment = await this.prisma.$transaction(
        async (db) => {
          const plan = await db.installmentPlan.findFirst({
            where: { id, userId },
            include: { schedules: true, payments: true },
          });
          if (!plan) throw new ApiError(404, "NOT_FOUND", "طرح اقساط پیدا نشد.");
          if (plan.status !== "ACTIVE")
            throw new ApiError(409, "PLAN_NOT_ACTIVE", "فقط طرح فعال قابل پرداخت است.");
          if (input.paid_at < plan.startDate.toISOString().slice(0, 10))
            throw new ApiError(400, "INVALID_DATE", "تاریخ پرداخت نمی‌تواند قبل از شروع طرح باشد.");
          if (input.paid_at > todayIsoUtc())
            throw new ApiError(400, "INVALID_DATE", "تاریخ پرداخت نمی‌تواند در آینده باشد.");
          await db.$queryRaw`SELECT id FROM installment_schedules WHERE id = ${input.schedule_id} AND user_id = ${userId} FOR UPDATE`;
          const schedule = await db.installmentSchedule.findFirst({
            where: { id: input.schedule_id, planId: plan.id, userId },
          });
          if (!schedule) throw new ApiError(404, "NOT_FOUND", "قسط پیدا نشد.");
          const payments = await db.installmentPayment.findMany({
            where: { scheduleId: schedule.id, userId },
          });
          const paid = payments.reduce((sum, row) => sum + parseAmountToMicros(row.amount.toString()), 0n);
          const scheduled = parseAmountToMicros(schedule.amount.toString());
          const outstanding = scheduled - paid;
          const amount = parseAmountToMicros(input.amount);
          if (outstanding <= 0n)
            throw new ApiError(409, "ALREADY_PAID", "این قسط قبلاً تسویه شده است.");
          if (amount > outstanding)
            throw new ApiError(409, "OVERPAYMENT", "مبلغ پرداخت از ماندهٔ قسط بیشتر است.");
          const account = await db.account.findFirst({
            where: { id: input.account_id, userId },
            select: { currency: true },
          });
          if (!account) throw new ApiError(409, "ACCOUNT_NOT_FOUND", "حساب پرداخت پیدا نشد.");
          if (account.currency !== plan.currency)
            throw new ApiError(409, "CURRENCY_MISMATCH", "ارز حساب با ارز طرح یکسان نیست.");
          const transactionId = randomUUID();
          const installmentCategory = await this.expenseCategory(db, userId);
          await db.transaction.create({
            data: {
              id: transactionId,
              userId,
              accountId: input.account_id,
              categoryId: installmentCategory.id,
              kind: "EXPENSE",
              amount: input.amount,
              currency: plan.currency,
              occurredAt: new Date(`${input.paid_at}T00:00:00.000Z`),
              description: `پرداخت قسط ${schedule.sequence} — ${plan.title}`.slice(0, 200),
              note: input.note.slice(0, 1000),
            },
          });
          return db.installmentPayment.create({
            data: {
              planId: plan.id,
              scheduleId: schedule.id,
              userId,
              amount: input.amount,
              paidAt: new Date(`${input.paid_at}T00:00:00.000Z`),
              transactionId,
              idempotencyKey: input.idempotency_key,
              note: input.note,
            },
          });
        },
        { maxWait: MAX_WAIT_MS, timeout: MAX_WAIT_MS },
      );
    } catch (error) {
      const code = error as { code?: string };
      if (code.code === "P2002") {
        const duplicate = await this.prisma.installmentPayment.findFirst({
          where: { userId, idempotencyKey: input.idempotency_key },
        });
        if (duplicate) {
          const plan = await this.findPlan(userId, id);
          return { payment: this.paymentDto(duplicate), plan: plan ? this.toDto(plan, true) : null, idempotent: true };
        }
      }
      throw error;
    }
    const plan = await this.findPlan(userId, id);
    return { payment: this.paymentDto(payment), plan: plan ? this.toDto(plan, true) : null, idempotent: false };
  }

  private async expenseCategory(db: Prisma.TransactionClient, userId: string) {
    const existing = await db.category.findFirst({
      where: { userId, name: "اقساط", kind: "EXPENSE" },
      select: { id: true },
    });
    if (existing) return existing;
    try {
      return await db.category.create({
        data: { userId, name: "اقساط", kind: "EXPENSE" },
        select: { id: true },
      });
    } catch (error) {
      const code = error as { code?: string };
      if (code.code === "P2002") {
        const raced = await db.category.findFirst({
          where: { userId, name: "اقساط", kind: "EXPENSE" },
          select: { id: true },
        });
        if (raced) return raced;
      }
      throw error;
    }
  }

  private async findPlan(userId: string, id: string): Promise<PlanRow | null> {
    return this.prisma.installmentPlan.findFirst({
      where: { id, userId },
      include: { schedules: true, payments: true },
    });
  }

  private paymentDto(payment: PaymentRow): PaymentDto {
    return {
      id: payment.id,
      schedule_id: payment.scheduleId,
      amount: formatMicros(parseAmountToMicros(payment.amount.toString())),
      paid_at: payment.paidAt.toISOString().slice(0, 10),
      transaction_id: payment.transactionId,
      note: payment.note,
      created_at: payment.createdAt.toISOString(),
    };
  }

  private toDto(plan: PlanRow, includeSchedules = false): InstallmentPlanDto {
    const today = todayIsoUtc();
    const total = parseAmountToMicros(plan.totalAmount.toString());
    const down = parseAmountToMicros(plan.downPayment.toString());
    const downPaid = down === 0n || plan.downPaymentTransactionId !== null;
    const paymentsBySchedule = new Map<string, PaymentRow[]>();
    for (const payment of plan.payments) {
      const list = paymentsBySchedule.get(payment.scheduleId) ?? [];
      list.push(payment);
      paymentsBySchedule.set(payment.scheduleId, list);
    }
    const schedules = plan.schedules
      .slice()
      .sort((left, right) => left.sequence - right.sequence)
      .map((schedule): ScheduleDto => {
        const payments = (paymentsBySchedule.get(schedule.id) ?? []).sort(
          (left, right) => left.createdAt.getTime() - right.createdAt.getTime(),
        );
        const paid = payments.reduce(
          (sum, payment) => sum + parseAmountToMicros(payment.amount.toString()),
          0n,
        );
        const scheduled = parseAmountToMicros(schedule.amount.toString());
        const status = scheduleStatus({
          amount: schedule.amount.toString(),
          paidAmount: formatMicros(paid),
          dueDate: schedule.dueDate.toISOString().slice(0, 10),
          today,
          planStatus: plan.status,
        });
        return {
          id: schedule.id,
          sequence: schedule.sequence,
          amount: formatMicros(scheduled),
          due_date: schedule.dueDate.toISOString().slice(0, 10),
          paid_amount: formatMicros(paid),
          remaining_amount: status === "CANCELLED" ? "0" : formatMicros(scheduled - paid > 0n ? scheduled - paid : 0n),
          status,
          payments: payments.map((payment) => this.paymentDto(payment)),
        };
      });
    const remaining = schedules.reduce(
      (sum, schedule) => sum + parseAmountToMicros(schedule.remaining_amount),
      0n,
    );
    const paidSchedules = schedules.reduce(
      (sum, schedule) => sum + parseAmountToMicros(schedule.paid_amount),
      0n,
    );
    const paid = (downPaid ? down : 0n) + paidSchedules;
    const canceled = plan.status === "CANCELLED";
    const allPaid =
      downPaid &&
      schedules.length > 0 &&
      schedules.every((schedule) => parseAmountToMicros(schedule.paid_amount) >= parseAmountToMicros(schedule.amount));
    const derivedStatus = canceled
      ? "CANCELLED"
      : plan.status === "ARCHIVED"
        ? "ARCHIVED"
        : allPaid
          ? "COMPLETED"
          : "ACTIVE";
    const next = schedules.find((schedule) => parseAmountToMicros(schedule.remaining_amount) > 0n);
    const currentMonth = today.slice(0, 7);
    const monthly = schedules
      .filter(
        (schedule) =>
          schedule.status !== "CANCELLED" &&
          schedule.due_date.slice(0, 7) === currentMonth &&
          parseAmountToMicros(schedule.remaining_amount) > 0n,
      )
      .reduce((sum, schedule) => sum + parseAmountToMicros(schedule.remaining_amount), 0n);
    const overdue = schedules.filter((schedule) => schedule.status === "OVERDUE").length;
    const upcoming = schedules.filter(
      (schedule) => schedule.status === "UPCOMING" || schedule.status === "PARTIAL",
    ).length;
    return {
      id: plan.id,
      title: plan.title,
      notes: plan.notes,
      total_amount: formatMicros(total),
      down_payment: formatMicros(down),
      financed_amount: formatMicros(total - down),
      currency: plan.currency,
      installments_count: plan.installmentsCount,
      frequency: plan.frequency,
      start_date: plan.startDate.toISOString().slice(0, 10),
      first_due_date: plan.firstDueDate.toISOString().slice(0, 10),
      end_date: schedules.at(-1)?.due_date ?? plan.firstDueDate.toISOString().slice(0, 10),
      status: plan.status,
      derived_status: derivedStatus,
      paid_amount: formatMicros(paid),
      remaining_amount: canceled ? "0" : formatMicros(remaining),
      monthly_commitment: formatMicros(monthly),
      next_due_date: next?.due_date ?? null,
      overdue_count: overdue,
      upcoming_count: upcoming,
      progress: total > 0n ? Math.min(100, Number((paid * 10_000n) / total) / 100) : 0,
      down_payment_paid: downPaid,
      created_at: plan.createdAt.toISOString(),
      updated_at: plan.updatedAt.toISOString(),
      ...(includeSchedules ? { schedules } : {}),
    };
  }

  private summaryFrom(plans: InstallmentPlanDto[], currency: string): InstallmentSummaryDto {
    const active = plans.filter((plan) => plan.status === "ACTIVE" && plan.derived_status !== "CANCELLED");
    const totalOutstanding = active.reduce(
      (sum, plan) => sum + parseAmountToMicros(plan.remaining_amount),
      0n,
    );
    const totalPaid = plans.reduce((sum, plan) => sum + parseAmountToMicros(plan.paid_amount), 0n);
    const monthly = active.reduce(
      (sum, plan) => sum + parseAmountToMicros(plan.monthly_commitment),
      0n,
    );
    const upcoming = active.reduce((sum, plan) => sum + plan.upcoming_count, 0);
    const nextDates = active
      .map((plan) => plan.next_due_date)
      .filter((date): date is string => Boolean(date))
      .sort();
    return {
      total_outstanding: formatMicros(totalOutstanding),
      total_paid: formatMicros(totalPaid),
      monthly_commitment: formatMicros(monthly),
      upcoming_count: upcoming,
      overdue_count: active.reduce((sum, plan) => sum + plan.overdue_count, 0),
      active_plans: active.length,
      next_due_date: nextDates[0] ?? null,
      currency,
    };
  }

  private domainError(error: unknown): ApiError {
    const message = error instanceof Error ? error.message : "";
    if (message === "DOWN_PAYMENT_NOT_LESS_THAN_TOTAL")
      return new ApiError(400, "INVALID_DOWN_PAYMENT", "پیش‌پرداخت باید کمتر از مبلغ کل باشد.");
    if (message === "INVALID_INSTALLMENTS_COUNT")
      return new ApiError(400, "INVALID_COUNT", "تعداد اقساط معتبر نیست.");
    if (message === "INVALID_FIRST_DUE_DATE" || message === "INVALID_CUSTOM_DUE_DATES")
      return new ApiError(400, "INVALID_DATE", "تاریخ سررسید معتبر نیست.");
    if (message === "CUSTOM_DUE_DATES_NOT_SORTED" || message === "DUPLICATE_CUSTOM_DUE_DATES")
      return new ApiError(400, "INVALID_SCHEDULE", "تاریخ‌های سفارشی باید یکتا و صعودی باشند.");
    return new ApiError(400, "INVALID_PLAN", "اطلاعات طرح اقساط معتبر نیست.");
  }
}
