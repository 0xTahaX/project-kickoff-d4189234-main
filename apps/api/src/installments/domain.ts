// قواعد خالص اقساط: ورودی/خروجی رشتهٔ اعشاری با ۶ رقم اعشار و محاسبات BigInt.
export const INSTALLMENT_SCALE = 1_000_000n;
export const MAX_INSTALLMENTS = 360;

const AMOUNT_PATTERN = /^-?\d{1,14}(?:\.\d{1,6})?$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type InstallmentFrequency = "WEEKLY" | "MONTHLY" | "CUSTOM";
export type ScheduleStatus = "UPCOMING" | "PARTIAL" | "OVERDUE" | "PAID" | "CANCELLED";

export function parseAmountToMicros(value: string): bigint {
  const text = String(value ?? "").trim();
  if (!AMOUNT_PATTERN.test(text)) throw new Error("INVALID_AMOUNT");
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const [wholePart, fractionPart = ""] = unsigned.split(".");
  const whole = wholePart ?? "0";
  const micros = BigInt(whole) * INSTALLMENT_SCALE + BigInt(fractionPart.padEnd(6, "0"));
  return negative ? -micros : micros;
}

export function formatMicros(micros: bigint): string {
  if (typeof micros !== "bigint") throw new Error("INVALID_MICROS");
  const negative = micros < 0n;
  const absolute = negative ? -micros : micros;
  const whole = absolute / INSTALLMENT_SCALE;
  const fraction = String(absolute % INSTALLMENT_SCALE)
    .padStart(6, "0")
    .replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

export function isIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function addDaysIso(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// افزودن ماه با حفظ روز تا حد امکان؛ روزهای 29–31 در ماه کوتاه به آخرین روز همان ماه clamp می‌شوند.
export function addMonthsIso(value: string, months: number, anchorDay?: number): string {
  const parts = value.split("-").map(Number);
  const year = parts[0] ?? 0;
  const month = parts[1] ?? 1;
  const day = parts[2] ?? 1;
  const total = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(total / 12);
  const targetMonth = (total % 12 + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const desiredDay = Math.min(anchorDay ?? day, lastDay);
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth + 1).padStart(2, "0")}-${String(desiredDay).padStart(2, "0")}`;
}

export function todayIsoUtc(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export interface ScheduleDraft {
  sequence: number;
  amount: string;
  dueDate: string;
}

export interface BuildScheduleInput {
  totalAmount: string;
  downPayment: string;
  installmentsCount: number;
  frequency: InstallmentFrequency;
  firstDueDate: string;
  customDueDates?: string[];
}

// جمع مبالغ سررسیدها دقیقاً برابر مبلغ تأمین‌شده است؛ باقی‌ماندهٔ تقسیم به قسط آخر می‌رود.
export function buildInstallmentSchedule(input: BuildScheduleInput): ScheduleDraft[] {
  const total = parseAmountToMicros(input.totalAmount);
  const down = parseAmountToMicros(input.downPayment);
  const count = Number(input.installmentsCount);
  if (total <= 0n) throw new Error("TOTAL_NOT_POSITIVE");
  if (down < 0n) throw new Error("DOWN_PAYMENT_NEGATIVE");
  if (down >= total) throw new Error("DOWN_PAYMENT_NOT_LESS_THAN_TOTAL");
  if (!Number.isInteger(count) || count < 1 || count > MAX_INSTALLMENTS)
    throw new Error("INVALID_INSTALLMENTS_COUNT");
  if (!isIsoDate(input.firstDueDate)) throw new Error("INVALID_FIRST_DUE_DATE");

  let dueDates: string[];
  if (input.frequency === "CUSTOM") {
    const custom = input.customDueDates ?? [];
    if (custom.length !== count || custom.some((date) => !isIsoDate(date)))
      throw new Error("INVALID_CUSTOM_DUE_DATES");
    if (new Set(custom).size !== custom.length) throw new Error("DUPLICATE_CUSTOM_DUE_DATES");
    for (let index = 1; index < custom.length; index += 1) {
      if (custom[index]! <= custom[index - 1]!) throw new Error("CUSTOM_DUE_DATES_NOT_SORTED");
    }
    dueDates = custom;
  } else if (input.frequency === "WEEKLY") {
    dueDates = Array.from({ length: count }, (_, index) =>
      addDaysIso(input.firstDueDate, index * 7),
    );
  } else if (input.frequency === "MONTHLY") {
    const anchorDay = Number(input.firstDueDate.slice(8, 10));
    dueDates = Array.from({ length: count }, (_, index) =>
      index === 0 ? input.firstDueDate : addMonthsIso(input.firstDueDate, index, anchorDay),
    );
  } else {
    throw new Error("INVALID_FREQUENCY");
  }

  const financed = total - down;
  const base = financed / BigInt(count);
  const remainder = financed % BigInt(count);
  const schedules = Array.from({ length: count }, (_, index) => {
    const sequence = index + 1;
    const amount = base + (index === count - 1 ? remainder : 0n);
    return { sequence, amount: formatMicros(amount), dueDate: dueDates[index]! };
  });
  const sum = schedules.reduce((totalAmount, schedule) => totalAmount + parseAmountToMicros(schedule.amount), 0n);
  if (sum !== financed) throw new Error("SCHEDULE_SUM_MISMATCH");
  return schedules;
}

export interface PaidScheduleInput {
  amount: string;
  paidAmount: string;
  dueDate: string;
  today: string;
  planStatus: "ACTIVE" | "CANCELLED" | "ARCHIVED";
  hasPayments?: boolean;
}

export function paidMicrosOf(amounts: readonly string[]): bigint {
  return amounts.reduce((sum, amount) => sum + parseAmountToMicros(amount), 0n);
}

export function scheduleStatus(input: PaidScheduleInput): ScheduleStatus {
  if (input.planStatus === "CANCELLED") return "CANCELLED";
  const scheduled = parseAmountToMicros(input.amount);
  const paid = parseAmountToMicros(input.paidAmount);
  if (paid >= scheduled) return "PAID";
  if (input.dueDate < input.today) return "OVERDUE";
  if (paid > 0n) return "PARTIAL";
  return "UPCOMING";
}

export function planDerivedStatus(input: {
  status: "ACTIVE" | "CANCELLED" | "ARCHIVED";
  downPayment: string;
  downPaymentTransactionId: string | null;
  schedules: ReadonlyArray<{ amount: string; paidAmount: string }>;
}): "ACTIVE" | "CANCELLED" | "ARCHIVED" | "COMPLETED" {
  if (input.status === "CANCELLED") return "CANCELLED";
  if (input.status === "ARCHIVED") return "ARCHIVED";
  const allPaid =
    (parseAmountToMicros(input.downPayment) === 0n || input.downPaymentTransactionId !== null) &&
    input.schedules.length > 0 &&
    input.schedules.every(
      (schedule) => parseAmountToMicros(schedule.paidAmount) >= parseAmountToMicros(schedule.amount),
    );
  return allPaid ? "COMPLETED" : "ACTIVE";
}

export function outstandingOf(amount: string, paidAmount: string): string {
  const remaining = parseAmountToMicros(amount) - parseAmountToMicros(paidAmount);
  return formatMicros(remaining > 0n ? remaining : 0n);
}
