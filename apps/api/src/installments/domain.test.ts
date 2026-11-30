import { describe, expect, it } from "vitest";
import {
  addMonthsIso,
  buildInstallmentSchedule,
  formatMicros,
  parseAmountToMicros,
  planDerivedStatus,
  scheduleStatus,
} from "./domain.js";

describe("installment decimal precision", () => {
  it("round-trips six-decimal strings without Number arithmetic", () => {
    expect(formatMicros(parseAmountToMicros("123456789.123456"))).toBe("123456789.123456");
    expect(formatMicros(parseAmountToMicros("1000"))).toBe("1000");
    expect(formatMicros(parseAmountToMicros("0.000001"))).toBe("0.000001");
  });

  it("rejects malformed and over-precision amounts", () => {
    expect(() => parseAmountToMicros("1.1234567")).toThrow("INVALID_AMOUNT");
    expect(() => parseAmountToMicros("")).toThrow("INVALID_AMOUNT");
    expect(() => parseAmountToMicros("1e6")).toThrow("INVALID_AMOUNT");
  });
});

describe("installment schedule generation", () => {
  it("generates monthly dates, preserves the day and clamps short months", () => {
    const schedule = buildInstallmentSchedule({
      totalAmount: "1000",
      downPayment: "100",
      installmentsCount: 3,
      frequency: "MONTHLY",
      firstDueDate: "2024-01-31",
    });
    expect(schedule.map((item) => item.dueDate)).toEqual([
      "2024-01-31",
      "2024-02-29",
      "2024-03-31",
    ]);
    expect(schedule.map((item) => item.amount)).toEqual(["300", "300", "300"]);
  });

  it("handles non-leap years and year boundaries", () => {
    expect(addMonthsIso("2023-01-31", 1)).toBe("2023-02-28");
    expect(addMonthsIso("2024-12-31", 1)).toBe("2025-01-31");
  });

  it("generates weekly due dates", () => {
    const schedule = buildInstallmentSchedule({
      totalAmount: "300",
      downPayment: "0",
      installmentsCount: 3,
      frequency: "WEEKLY",
      firstDueDate: "2026-12-01",
    });
    expect(schedule.map((item) => item.dueDate)).toEqual([
      "2026-12-01",
      "2026-12-08",
      "2026-12-15",
    ]);
  });

  it("keeps the sum exact and puts the remainder on the last installment", () => {
    const schedule = buildInstallmentSchedule({
      totalAmount: "1000",
      downPayment: "0",
      installmentsCount: 3,
      frequency: "MONTHLY",
      firstDueDate: "2026-01-01",
    });
    expect(schedule.map((item) => item.amount)).toEqual([
      "333.333333",
      "333.333333",
      "333.333334",
    ]);
    expect(schedule.reduce((sum, item) => sum + parseAmountToMicros(item.amount), 0n)).toBe(
      1_000_000_000n,
    );
  });

  it("supports deterministic custom dates", () => {
    const schedule = buildInstallmentSchedule({
      totalAmount: "100",
      downPayment: "0",
      installmentsCount: 2,
      frequency: "CUSTOM",
      firstDueDate: "2026-01-15",
      customDueDates: ["2026-01-15", "2026-03-01"],
    });
    expect(schedule.map((item) => item.dueDate)).toEqual(["2026-01-15", "2026-03-01"]);
  });

  it("rejects invalid schedules without creating financial data", () => {
    expect(() =>
      buildInstallmentSchedule({
        totalAmount: "100",
        downPayment: "100",
        installmentsCount: 1,
        frequency: "MONTHLY",
        firstDueDate: "2026-01-01",
      }),
    ).toThrow("DOWN_PAYMENT_NOT_LESS_THAN_TOTAL");
    expect(() =>
      buildInstallmentSchedule({
        totalAmount: "100",
        downPayment: "0",
        installmentsCount: 0,
        frequency: "MONTHLY",
        firstDueDate: "2026-01-01",
      }),
    ).toThrow("INVALID_INSTALLMENTS_COUNT");
    expect(() =>
      buildInstallmentSchedule({
        totalAmount: "100",
        downPayment: "0",
        installmentsCount: 2,
        frequency: "CUSTOM",
        firstDueDate: "2026-01-01",
        customDueDates: ["2026-02-01"],
      }),
    ).toThrow("INVALID_CUSTOM_DUE_DATES");
    expect(() =>
      buildInstallmentSchedule({
        totalAmount: "100",
        downPayment: "0",
        installmentsCount: 2,
        frequency: "CUSTOM",
        firstDueDate: "2026-01-01",
        customDueDates: ["2026-03-01", "2026-02-01"],
      }),
    ).toThrow("CUSTOM_DUE_DATES_NOT_SORTED");
  });
});

describe("installment status and completion", () => {
  const base = {
    amount: "100",
    paidAmount: "0",
    dueDate: "2026-12-10",
    today: "2026-12-01",
    planStatus: "ACTIVE" as const,
  };

  it("derives upcoming, partial, paid and overdue from dates and payments", () => {
    expect(scheduleStatus(base)).toBe("UPCOMING");
    expect(scheduleStatus({ ...base, paidAmount: "40" })).toBe("PARTIAL");
    expect(scheduleStatus({ ...base, paidAmount: "100" })).toBe("PAID");
    expect(scheduleStatus({ ...base, dueDate: "2026-11-30" })).toBe("OVERDUE");
    expect(scheduleStatus({ ...base, planStatus: "CANCELLED" })).toBe("CANCELLED");
  });

  it("does not mark a plan complete before every schedule and down payment are settled", () => {
    expect(
      planDerivedStatus({
        status: "ACTIVE",
        downPayment: "0",
        downPaymentTransactionId: null,
        schedules: [{ amount: "100", paidAmount: "100" }],
      }),
    ).toBe("COMPLETED");
    expect(
      planDerivedStatus({
        status: "ACTIVE",
        downPayment: "50",
        downPaymentTransactionId: null,
        schedules: [{ amount: "100", paidAmount: "100" }],
      }),
    ).toBe("ACTIVE");
    expect(
      planDerivedStatus({
        status: "ACTIVE",
        downPayment: "50",
        downPaymentTransactionId: "transaction-id",
        schedules: [
          { amount: "50", paidAmount: "50" },
          { amount: "50", paidAmount: "20" },
        ],
      }),
    ).toBe("ACTIVE");
  });
});
