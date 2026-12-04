-- AlterEnum
ALTER TYPE "NotificationStatus" ADD VALUE 'processing';

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "last_staff_reply_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "refresh_tokens" ADD COLUMN     "tenant_id" UUID;

-- AlterTable
ALTER TABLE "tenant_integrations" ADD COLUMN     "wa_template_lang" TEXT NOT NULL DEFAULT 'en',
ADD COLUMN     "wa_templates_enabled" BOOLEAN NOT NULL DEFAULT false;
