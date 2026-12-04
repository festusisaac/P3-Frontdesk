-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "internal_notes" TEXT,
ADD COLUMN     "suspended_at" TIMESTAMPTZ(3),
ADD COLUMN     "suspended_reason" TEXT;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "disabled_at" TIMESTAMPTZ(3),
ADD COLUMN     "last_login_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "plans" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "price_kobo" INTEGER NOT NULL DEFAULT 0,
    "wa_message_cap" INTEGER,
    "ai_reply_cap" INTEGER,
    "staff_seat_cap" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "plans_code_key" ON "plans"("code");

-- Default plans (§16 open question 6: flat monthly plans with message caps).
-- Prices and caps are starting values for P3 Hub to adjust in the platform admin.
INSERT INTO "plans" ("id", "code", "name", "description", "price_kobo", "wa_message_cap", "ai_reply_cap", "staff_seat_cap", "updated_at") VALUES
  (gen_random_uuid(), 'pilot',   'Pilot',   'Free pilot for early businesses',        0,       1000, 500,  3,    CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'starter', 'Starter', 'Small businesses, one front desk',       1500000, 1500, 1000, 3,    CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'growth',  'Growth',  'Busy businesses with a team',            3500000, 5000, 3000, 10,   CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'pro',     'Pro',     'Hotels and multi-staff clinics',         7500000, NULL, NULL, NULL, CURRENT_TIMESTAMP);

-- Any plan code already on a tenant keeps working
INSERT INTO "plans" ("id", "code", "name", "updated_at")
SELECT gen_random_uuid(), t."plan", initcap(t."plan"), CURRENT_TIMESTAMP
FROM (SELECT DISTINCT "plan" FROM "tenants") t
ON CONFLICT ("code") DO NOTHING;

-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_plan_fkey" FOREIGN KEY ("plan") REFERENCES "plans"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
