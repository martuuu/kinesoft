-- M42c · ga_wa2_whatsapp_v2 (GA · WA2; SOLA; ADR-062). ANTES del deploy.
-- ADITIVA salvo UNA excepción aprobada por Martin (24-nov, D-WA2-M1, precedente M6): DROP INDEX
--   "WhatsAppAccount_tenant_live_key" → la reemplazan dos parciales (consultorio / profesional).
--   El DROP + ADD de "SupportThread_topic_check" NO es una excepción: el CHECK nuevo es un SUPERSET del de M42 (suma
--   WITHDRAWAL y CANCELLATION; plan §13, LEGC), en la misma tx, sobre una tabla chica.
-- Enum: ADD VALUE fuera de la tx (como M15). El CHECK de la cola compara "kind"::text, no el literal del enum: un valor
--   recién agregado no se puede usar como enum en la misma tx que lo creó (55P04 «unsafe use of new value»).
-- DRIFT ACEPTADO (no borrar si migrate diff lo propone): parciales *_live_key, FK compuesta, CHECKs.
-- Correcciones de WA2-MIG al SQL del diseño (las fijan [GA-WA2-MIG8] y [GA-WA2-MIG10]):
--   · Tenant_waConsentDefault_check: `"waConsentDefaultVersion" IS NOT NULL` explícito. Sin él, prendido con la versión en
--     NULL pasaba: `NULL ~ '…'` es NULL, `false OR NULL` es NULL y un CHECK NULL PASA (misma trampa que M15 con BETWEEN).
--   · WhatsAppAccount_autoReply_check: «no en blanco» con `~ '\S'` (molde de M42) en vez de `btrim(…) <> ''`: btrim solo
--     saca espacios, así que un texto de puros saltos de línea o tabs entraba.
-- Código viejo: no lee las columnas nuevas y sigue escribiendo cuentas con "practitionerId" NULL (la del consultorio,
--   única por el parcial nuevo igual que antes); los valores nuevos de los enums los escribe solo el código de WA2.
ALTER TYPE "WhatsAppTemplateKey" ADD VALUE IF NOT EXISTS 'BOOKING_CANCELLED';
ALTER TYPE "WhatsAppTemplateKey" ADD VALUE IF NOT EXISTS 'BOOKINGS_CANCELLED';
ALTER TYPE "WhatsAppMessageKind" ADD VALUE IF NOT EXISTS 'BOOKING_CANCELLED';
ALTER TYPE "WhatsAppMessageKind" ADD VALUE IF NOT EXISTS 'BOOKINGS_CANCELLED';
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "WhatsAppAccount"
  ADD COLUMN "practitionerId"   TEXT,
  ADD COLUMN "coexistence"      BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "autoReplyMessage" TEXT;
ALTER TABLE "WhatsAppAccount"
  ADD CONSTRAINT "WhatsAppAccount_practitioner_tenant_fkey" FOREIGN KEY ("practitionerId","tenantId")
    REFERENCES "Practitioner"("id","tenantId") ON DELETE RESTRICT,
  ADD CONSTRAINT "WhatsAppAccount_autoReply_check" CHECK ("autoReplyMessage" IS NULL
    OR (char_length("autoReplyMessage") BETWEEN 1 AND 600 AND "autoReplyMessage" ~ '\S'));
CREATE INDEX "WhatsAppAccount_practitionerId_idx" ON "WhatsAppAccount"("practitionerId");
-- PARCIALES (D-WA2-1/2): una cuenta viva del consultorio y una por profesional; phone_live_key / waba_live_key (M15) siguen
-- GLOBALES: un número o WABA vivo en UNA sola cuenta de toda la plataforma (el webhook rutea por phone_number_id).
CREATE UNIQUE INDEX "WhatsAppAccount_tenant_clinic_live_key" ON "WhatsAppAccount"("tenantId")
  WHERE "practitionerId" IS NULL AND "status" <> 'DISCONNECTED';
CREATE UNIQUE INDEX "WhatsAppAccount_tenant_practitioner_live_key" ON "WhatsAppAccount"("tenantId","practitionerId")
  WHERE "practitionerId" IS NOT NULL AND "status" <> 'DISCONNECTED';
DROP INDEX "WhatsAppAccount_tenant_live_key";
ALTER TABLE "WhatsAppMessage" ADD CONSTRAINT "WhatsAppMessage_cancel_refs_check" CHECK (
      ("kind"::text NOT IN ('BOOKING_CANCELLED','BOOKINGS_CANCELLED') OR ("patientId" IS NOT NULL AND "bookingScheduledFor" IS NOT NULL))
  AND ("kind"::text <> 'BOOKINGS_CANCELLED' OR ("seriesCount" IS NOT NULL AND "seriesCount" BETWEEN 2 AND 500))) NOT VALID;
ALTER TABLE "WhatsAppMessage" VALIDATE CONSTRAINT "WhatsAppMessage_cancel_refs_check";
-- LEGC (decisión 7 de Martin): temas de ticket nuevos WITHDRAWAL («Arrepentimiento») y CANCELLATION («Baja»). SUPERSET del
-- CHECK de M42 (`"topic" IS NULL OR "topic" IN ('SITE_PRO','SITE_REQUEST')`): ninguna fila que hoy pasa deja de pasar.
ALTER TABLE "SupportThread"
  DROP CONSTRAINT "SupportThread_topic_check",
  ADD CONSTRAINT "SupportThread_topic_check" CHECK ("topic" IS NULL
    OR "topic" IN ('SITE_PRO','SITE_REQUEST','WITHDRAWAL','CANCELLATION'));
-- Tenant AL FINAL (tabla caliente: lock corto, solo catálogo; DEFAULT constante).
ALTER TABLE "Tenant" ADD COLUMN "waConsentDefault" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "waConsentDefaultAt" TIMESTAMP(3), ADD COLUMN "waConsentDefaultByUserId" TEXT,
  ADD COLUMN "waConsentDefaultVersion" TEXT;
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_waConsentDefault_check" CHECK (NOT "waConsentDefault"
  OR ("waConsentDefaultAt" IS NOT NULL AND "waConsentDefaultByUserId" IS NOT NULL
      AND "waConsentDefaultVersion" IS NOT NULL AND "waConsentDefaultVersion" ~ '^[a-z0-9.-]{1,32}$'));
COMMIT;
