-- M34 · bc_archivados (Bloque C · BC4 «Archivados», ola W0, sesión ARC-MIG; SOLA). ADR-050.
-- Diseño: wip-20/bc-design-arc.md §B + C-ARC1..12. ADITIVA (expand). Spec de Martin del 10-nov (plan §34.8): en la app
-- nada se elimina en forma definitiva; todo lo que hoy se borra pasa a «Archivados» con «Restaurar» y permisos por rol.
-- Verificado contra el esquema vivo (ARC-MIG, 14-nov, Docker con M33): ninguna de las 25 columnas ni de los 7 CHECK
-- existe; Booking.status es el enum BookingStatus (CANCELLED existe) y 'ARCHIVE' ya está en Booking_close_trail_check
-- (M33); Insurer.active / isParticular son NOT NULL; Membership.disabledAt y UserProfile.disabledAt existen (M6 / M7);
-- UserProfile.disabledReason no tiene CHECK; PatientUserAddress.archivedAt existe (M27); Patient.archivedReason y su CHECK
-- 'import_undo' (M30) no se tocan. Los bloques OPCIONALES de §H del diseño NO van acá.
-- Desvío del SQL literal de §B (ARC-MIG-H1, precedente M11/M12): UserProfile_archived_check va con COALESCE(…, false). Sin
-- eso una cuenta archivada SIN motivo pasaba (el `IN (…)` con NULL da NULL, y un CHECK que da NULL se acepta).
-- Por qué:
--   (A) Patient: quién archivó (rastro sin FK) y el desvínculo de la cuenta del portal CON rastro
--       (portalUnlinkedUserId/At, juntos o ninguno): «Eliminar mi cuenta» desvincula y Plataforma re-vincula al restaurar.
--   (B) Booking: archivedAt/archivedByUserId. CHECK Booking_archived_check: un turno archivado está CANCELLED. Así los
--       67 lectores de cupo y conflicto (que ya excluyen CANCELLED) no cambian y reactivar un archivado rebota (23514).
--       NOT VALID acá (solo catálogo sobre la tabla caliente); el VALIDATE va en M35 (SHARE UPDATE EXCLUSIVE, no frena
--       lecturas ni escrituras).
--   (C) PatientFile, Service, Condition (propia), ScheduleException, Membership, Insurer: archivedAt + archivedByUserId.
--       Invariante «archivado ⇒ apagado por la columna que los lectores ya miran» (C-ARC4):
--         Insurer_archived_check   archivedAt ⇒ NOT active AND NOT isParticular (los pickers usan onlyActive);
--         Membership_archived_check archivedAt ⇒ disabledAt (cupos, custodia, acceso y reserva ya miran disabledAt);
--         Condition_archived_check  archivedAt ⇒ tenantId (el catálogo global no lo archiva un consultorio).
--   (D) PlanTemplate, Exercise y TenantDiagnosis ya tenían archivedAt: suman archivedByUserId. TimeBlock suma
--       deletedByUserId (su baja ya era soft).
--   (E) Cuenta del paciente: UserProfile.archivedAt/archivedReason (portal_self | platform; archivada ⇒ deshabilitada),
--       PatientUserProfile.archivedAt y PatientUserAddress.archivedReason (user | account: restaurar la cuenta devuelve
--       solo lo que archivó la cuenta).
-- Sin backfill, sin enums, sin DROP, sin SET NOT NULL, sin triggers, sin tablas nuevas (no hay RLS ni GRANT nuevos: las
-- columnas heredan la policy de su tabla; UserProfile, PatientUserProfile y PatientUserAddress siguen SERVICE_ONLY / sin RLS).
-- Locks (todos hasta el COMMIT; lección de M27/M30): ACCESS EXCLUSIVE primero sobre Patient y después Booking (el orden de
-- la app al dar un turno); el resto son tablas frías. Todo es catálogo salvo los CHECK validados sobre columnas recién
-- creadas (todo NULL: recorren Patient, Insurer, Condition, Membership, UserProfile, PatientUserAddress, chicas). Un 40P01
-- o 55P03 → `migrate resolve --rolled-back` y reintentar sin uso.
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone; migrate dev prohibido, AGENTS §4.3): los CHECK
-- Patient_portal_unlinked_check, Booking_archived_check, Insurer_archived_check, Condition_archived_check,
-- Membership_archived_check, UserProfile_archived_check y PatientUserAddress_archivedReason_check.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ── (A) Patient ─────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "Patient"
  ADD COLUMN "archivedByUserId"     TEXT,
  ADD COLUMN "portalUnlinkedUserId" TEXT,
  ADD COLUMN "portalUnlinkedAt"     TIMESTAMP(3);
ALTER TABLE "Patient" ADD CONSTRAINT "Patient_portal_unlinked_check"
  CHECK (("portalUnlinkedUserId" IS NULL) = ("portalUnlinkedAt" IS NULL));

-- ── (B) Booking (tabla caliente: solo catálogo) ─────────────────────────────────────────────────────────────────────
ALTER TABLE "Booking"
  ADD COLUMN "archivedAt"       TIMESTAMP(3),
  ADD COLUMN "archivedByUserId" TEXT;
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_archived_check"
  CHECK ("archivedAt" IS NULL OR "status" = 'CANCELLED') NOT VALID;

-- ── (C) Archivos y configuración ────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "PatientFile"
  ADD COLUMN "archivedAt" TIMESTAMP(3), ADD COLUMN "archivedByUserId" TEXT;
ALTER TABLE "Service"
  ADD COLUMN "archivedAt" TIMESTAMP(3), ADD COLUMN "archivedByUserId" TEXT;
ALTER TABLE "Insurer"
  ADD COLUMN "archivedAt" TIMESTAMP(3), ADD COLUMN "archivedByUserId" TEXT;
ALTER TABLE "Insurer" ADD CONSTRAINT "Insurer_archived_check"
  CHECK ("archivedAt" IS NULL OR (NOT "active" AND NOT "isParticular"));
ALTER TABLE "Condition"
  ADD COLUMN "archivedAt" TIMESTAMP(3), ADD COLUMN "archivedByUserId" TEXT;
ALTER TABLE "Condition" ADD CONSTRAINT "Condition_archived_check"
  CHECK ("archivedAt" IS NULL OR "tenantId" IS NOT NULL);
ALTER TABLE "PlanTemplate"      ADD COLUMN "archivedByUserId" TEXT;
ALTER TABLE "Exercise"          ADD COLUMN "archivedByUserId" TEXT;
ALTER TABLE "TenantDiagnosis"   ADD COLUMN "archivedByUserId" TEXT;
ALTER TABLE "ScheduleException"
  ADD COLUMN "archivedAt" TIMESTAMP(3), ADD COLUMN "archivedByUserId" TEXT;
ALTER TABLE "TimeBlock"         ADD COLUMN "deletedByUserId" TEXT;

-- ── (C) Equipo ──────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "Membership"
  ADD COLUMN "archivedAt" TIMESTAMP(3), ADD COLUMN "archivedByUserId" TEXT;
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_archived_check"
  CHECK ("archivedAt" IS NULL OR "disabledAt" IS NOT NULL);

-- ── (E) Cuenta del paciente ─────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "UserProfile"
  ADD COLUMN "archivedAt" TIMESTAMP(3), ADD COLUMN "archivedReason" TEXT;
ALTER TABLE "UserProfile" ADD CONSTRAINT "UserProfile_archived_check" CHECK (COALESCE(
     ("archivedAt" IS NULL AND "archivedReason" IS NULL)
  OR ("archivedAt" IS NOT NULL AND "disabledAt" IS NOT NULL AND "archivedReason" IN ('portal_self', 'platform')), false));
ALTER TABLE "PatientUserProfile" ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "PatientUserAddress" ADD COLUMN "archivedReason" TEXT;
ALTER TABLE "PatientUserAddress" ADD CONSTRAINT "PatientUserAddress_archivedReason_check"
  CHECK ("archivedReason" IS NULL OR ("archivedAt" IS NOT NULL AND "archivedReason" IN ('user', 'account')));

COMMIT;
