-- CreateTable
CREATE TABLE "wa_templates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'UTILITY',
    "status" TEXT NOT NULL DEFAULT 'NOT_SUBMITTED',
    "meta_template_id" TEXT,
    "body" TEXT NOT NULL,
    "rejected_reason" TEXT,
    "submitted_at" TIMESTAMPTZ(3),
    "last_synced_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "wa_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "wa_templates_meta_template_id_idx" ON "wa_templates"("meta_template_id");

-- CreateIndex
CREATE UNIQUE INDEX "wa_templates_tenant_id_name_language_key" ON "wa_templates"("tenant_id", "name", "language");

-- AddForeignKey
ALTER TABLE "wa_templates" ADD CONSTRAINT "wa_templates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
