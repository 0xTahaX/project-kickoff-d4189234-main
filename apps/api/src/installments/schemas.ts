import { z } from "zod";
import { isIsoDate, MAX_INSTALLMENTS, parseAmountToMicros } from "./domain.js";

const amount = z
  .string()
  .trim()
  .regex(/^\d{1,14}(?:\.\d{1,6})?$/, "مبلغ باید عددی با حداکثر ۶ رقم اعشار باشد.")
  .refine((value) => { try { return parseAmountToMicros(value) > 0n; } catch { return false; } }, "مبلغ باید بزرگ‌تر از صفر باشد.");

const downPayment = z
  .string()
  .trim()
  .regex(/^\d{1,14}(?:\.\d{1,6})?$/, "پیش‌پرداخت باید عددی با حداکثر ۶ رقم اعشار باشد.")
  .refine((value) => { try { return parseAmountToMicros(value) >= 0n; } catch { return false; } }, "پیش‌پرداخت نمی‌تواند منفی باشد.");

const isoDate = z
  .string()
  .trim()
  .refine(isIsoDate, "تاریخ باید به شکل YYYY-MM-DD و معتبر باشد.");

const uuid = z.string().uuid("شناسهٔ معتبر لازم است.");

export const createInstallmentPlanSchema = z
  .object({
    title: z.string().trim().min(1, "عنوان خرید را وارد کنید.").max(160),
    notes: z.string().trim().max(2000).optional().default(""),
    total_amount: amount,
    down_payment: downPayment.optional().default("0"),
    installments_count: z.number().int().min(1).max(MAX_INSTALLMENTS),
    frequency: z.enum(["WEEKLY", "MONTHLY", "CUSTOM"]),
    start_date: isoDate,
    first_due_date: isoDate,
    custom_due_dates: z.array(isoDate).max(MAX_INSTALLMENTS).optional(),
    down_payment_account_id: uuid.optional(),
    down_payment_date: isoDate.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    let total: bigint;
    let down: bigint;
    try {
      total = parseAmountToMicros(value.total_amount);
      down = parseAmountToMicros(value.down_payment);
    } catch {
      return;
    }
    if (down >= total)
      context.addIssue({
        code: "custom",
        path: ["down_payment"],
        message: "پیش‌پرداخت باید کمتر از مبلغ کل باشد.",
      });
    if (value.first_due_date < value.start_date)
      context.addIssue({
        code: "custom",
        path: ["first_due_date"],
        message: "اولین سررسید نمی‌تواند قبل از تاریخ شروع باشد.",
      });
    if (down > 0n && !value.down_payment_account_id)
      context.addIssue({
        code: "custom",
        path: ["down_payment_account_id"],
        message: "برای ثبت پیش‌پرداخت، حساب پرداخت را انتخاب کنید.",
      });
    if (value.down_payment_date && value.down_payment_date < value.start_date)
      context.addIssue({
        code: "custom",
        path: ["down_payment_date"],
        message: "تاریخ پیش‌پرداخت نمی‌تواند قبل از شروع طرح باشد.",
      });
    if (value.frequency === "CUSTOM") {
      const dates = value.custom_due_dates ?? [];
      if (dates.length && dates[0]! !== value.first_due_date)
        context.addIssue({
          code: "custom",
          path: ["custom_due_dates"],
          message: "اولین تاریخ سفارشی باید برابر اولین سررسید باشد.",
        });
      if (dates.length && dates[0]! < value.start_date)
        context.addIssue({
          code: "custom",
          path: ["custom_due_dates"],
          message: "تاریخ‌های سررسید نمی‌توانند قبل از شروع طرح باشند.",
        });
      if (dates.length !== value.installments_count)
        context.addIssue({
          code: "custom",
          path: ["custom_due_dates"],
          message: "برای حالت سفارشی، به تعداد اقساط تاریخ سررسید وارد کنید.",
        });
    }
  });

export const updateInstallmentPlanSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "حداقل یک فیلد برای ویرایش لازم است.");

export const payInstallmentSchema = z
  .object({
    schedule_id: uuid,
    amount: amount,
    account_id: uuid,
    paid_at: isoDate,
    idempotency_key: z.string().trim().min(8).max(80),
    note: z.string().trim().max(500).optional().default(""),
  })
  .strict();
