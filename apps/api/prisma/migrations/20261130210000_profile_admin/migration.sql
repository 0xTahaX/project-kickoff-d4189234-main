-- Additive profile/admin metadata. No existing column or financial row is removed or rewritten.
CREATE TYPE "UserRole" AS ENUM ('USER', 'ADMIN');

ALTER TABLE "users"
  ADD COLUMN "display_name" VARCHAR(80),
  ADD COLUMN "phone" VARCHAR(32),
  ADD COLUMN "country" CHAR(2),
  ADD COLUMN "city" VARCHAR(80),
  ADD COLUMN "date_of_birth" DATE,
  ADD COLUMN "marital_status" VARCHAR(20),
  ADD COLUMN "is_parent" BOOLEAN,
  ADD COLUMN "children_count" SMALLINT,
  ADD COLUMN "calendar" VARCHAR(10) NOT NULL DEFAULT 'jalali',
  ADD COLUMN "time_zone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Tehran',
  ADD COLUMN "theme" VARCHAR(10) NOT NULL DEFAULT 'light',
  ADD COLUMN "role" "UserRole" NOT NULL DEFAULT 'USER',
  ADD COLUMN "onboarding_step" SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN "onboarding_completed_at" TIMESTAMPTZ(6);

CREATE INDEX "users_phone_idx" ON "users"("phone");

CREATE TABLE "admin_audit_logs" (
  "id" UUID NOT NULL,
  "actor_id" UUID NOT NULL,
  "target_user_id" UUID,
  "action" VARCHAR(60) NOT NULL,
  "outcome" VARCHAR(20) NOT NULL DEFAULT 'success',
  "metadata" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "admin_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "admin_audit_logs_actor_id_created_at_idx" ON "admin_audit_logs"("actor_id", "created_at");
CREATE INDEX "admin_audit_logs_target_user_id_created_at_idx" ON "admin_audit_logs"("target_user_id", "created_at");

ALTER TABLE "admin_audit_logs"
  ADD CONSTRAINT "admin_audit_logs_actor_id_fkey"
  FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "admin_audit_logs"
  ADD CONSTRAINT "admin_audit_logs_target_user_id_fkey"
  FOREIGN KEY ("target_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
