-- AlterTable
ALTER TABLE "tenant_integrations" ADD COLUMN     "wa_billing_checked_at" TIMESTAMPTZ(3),
ADD COLUMN     "wa_billing_error" TEXT,
ADD COLUMN     "wa_billing_status" TEXT NOT NULL DEFAULT 'none',
ADD COLUMN     "wa_business_id" TEXT,
ADD COLUMN     "wa_coex_sync" JSONB,
ADD COLUMN     "wa_connected_at" TIMESTAMPTZ(3),
ADD COLUMN     "wa_credit_allocation_id" TEXT,
ADD COLUMN     "wa_funding_id" TEXT,
ADD COLUMN     "wa_onboarding_mode" TEXT,
ADD COLUMN     "wa_pin_enc" TEXT;

-- CreateIndex
CREATE INDEX "tenant_integrations_wa_waba_id_idx" ON "tenant_integrations"("wa_waba_id");
