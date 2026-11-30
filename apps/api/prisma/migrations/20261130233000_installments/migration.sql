-- Additive installment domain. Existing financial tables are not rewritten.
CREATE TYPE "InstallmentFrequency" AS ENUM ('WEEKLY', 'MONTHLY', 'CUSTOM');
CREATE TYPE "InstallmentPlanStatus" AS ENUM ('ACTIVE', 'CANCELLED', 'ARCHIVED');

CREATE TABLE "installment_plans" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "title" VARCHAR(160) NOT NULL,
  "notes" VARCHAR(2000) NOT NULL DEFAULT '',
  "total_amount" DECIMAL(20,6) NOT NULL,
  "down_payment" DECIMAL(20,6) NOT NULL DEFAULT 0,
  "currency" CHAR(3) NOT NULL,
  "installments_count" INTEGER NOT NULL,
  "frequency" "InstallmentFrequency" NOT NULL,
  "start_date" DATE NOT NULL,
  "first_due_date" DATE NOT NULL,
  "status" "InstallmentPlanStatus" NOT NULL DEFAULT 'ACTIVE',
  "down_payment_transaction_id" UUID,
  "down_payment_paid_at" DATE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "installment_plans_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "installment_plans_total_positive" CHECK ("total_amount" > 0),
  CONSTRAINT "installment_plans_down_payment_nonnegative" CHECK ("down_payment" >= 0),
  CONSTRAINT "installment_plans_down_payment_less_than_total" CHECK ("down_payment" < "total_amount"),
  CONSTRAINT "installment_plans_count_positive" CHECK ("installments_count" > 0)
);

CREATE UNIQUE INDEX "installment_plans_down_payment_transaction_id_key" ON "installment_plans"("down_payment_transaction_id");
CREATE INDEX "installment_plans_user_id_status_created_at_idx" ON "installment_plans"("user_id", "status", "created_at");
CREATE INDEX "installment_plans_user_id_first_due_date_idx" ON "installment_plans"("user_id", "first_due_date");

CREATE TABLE "installment_schedules" (
  "id" UUID NOT NULL,
  "plan_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "sequence" INTEGER NOT NULL,
  "amount" DECIMAL(20,6) NOT NULL,
  "due_date" DATE NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "installment_schedules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "installment_schedules_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "installment_schedules_sequence_positive" CHECK ("sequence" > 0)
);

CREATE UNIQUE INDEX "installment_schedules_plan_id_sequence_key" ON "installment_schedules"("plan_id", "sequence");
CREATE INDEX "installment_schedules_user_id_due_date_idx" ON "installment_schedules"("user_id", "due_date");

CREATE TABLE "installment_payments" (
  "id" UUID NOT NULL,
  "plan_id" UUID NOT NULL,
  "schedule_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "amount" DECIMAL(20,6) NOT NULL,
  "paid_at" DATE NOT NULL,
  "transaction_id" UUID,
  "idempotency_key" VARCHAR(80) NOT NULL,
  "note" VARCHAR(500) NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "installment_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "installment_payments_amount_positive" CHECK ("amount" > 0)
);

CREATE UNIQUE INDEX "installment_payments_transaction_id_key" ON "installment_payments"("transaction_id");
CREATE UNIQUE INDEX "installment_payments_user_id_idempotency_key_key" ON "installment_payments"("user_id", "idempotency_key");
CREATE INDEX "installment_payments_plan_id_created_at_idx" ON "installment_payments"("plan_id", "created_at");
CREATE INDEX "installment_payments_schedule_id_created_at_idx" ON "installment_payments"("schedule_id", "created_at");

ALTER TABLE "installment_plans" ADD CONSTRAINT "installment_plans_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "installment_plans" ADD CONSTRAINT "installment_plans_currency_fkey" FOREIGN KEY ("currency") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "installment_plans" ADD CONSTRAINT "installment_plans_down_payment_transaction_id_fkey" FOREIGN KEY ("down_payment_transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "installment_schedules" ADD CONSTRAINT "installment_schedules_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "installment_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "installment_schedules" ADD CONSTRAINT "installment_schedules_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "installment_payments" ADD CONSTRAINT "installment_payments_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "installment_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "installment_payments" ADD CONSTRAINT "installment_payments_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "installment_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "installment_payments" ADD CONSTRAINT "installment_payments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "installment_payments" ADD CONSTRAINT "installment_payments_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
