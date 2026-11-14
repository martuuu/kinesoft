-- M35 · bc_archivados_unicos (Bloque C · BC4, ola W0, sesión ARC-MIG; va inmediatamente después de M34). ADR-050.
-- Los únicos pasan a PARCIALES «WHERE archivedAt IS NULL» (spec §34.8; D-IMP-5 para el DNI crudo) y se convalida el
-- CHECK de Booking. **NO ADITIVA (excepción a «todo aditivo», como el DROP de M30)**: 4 DROP INDEX. Segura porque cada
-- reemplazo se crea ANTES de su DROP (en la misma tx) y es más permisivo (solo vivos): con los datos de hoy no puede
-- chocar (el total lo impedía; `pre.M35.collisions` = 0). De UNA vía: apenas haya un archivado con el mismo DNI/nombre/día
-- que un vivo, recrear el total da 23505.
-- Verificado contra el esquema vivo (ARC-MIG, 14-nov, Docker con M34): los 4 que se borran existen con EXACTAMENTE estas
-- definiciones (pg_get_indexdef), ninguno es constraint (son índices sueltos: DROP INDEX, no DROP CONSTRAINT) y ninguna FK
-- los usa como destino:
--   Patient_tenantId_documentId_key                ("tenantId", "documentId")                       (init, @@unique)
--   Insurer_tenantId_name_key                      ("tenantId", name)                               (init, @@unique)
--   ScheduleException_practitionerId_date_key      ("practitionerId", date) WHERE "practitionerId" IS NOT NULL (agenda_foundations)
--   ScheduleException_tenantId_date_tenantwide_key ("tenantId", date) WHERE "practitionerId" IS NULL         (agenda_foundations)
-- Va en un archivo aparte de M34 (§G-1): si cae por lock_timeout, M34 queda aplicada y se reintenta SOLO M35.
-- Locks: VALIDATE de Booking PRIMERO (SHARE UPDATE EXCLUSIVE: no frena lecturas ni escrituras del turnero; recorre la
-- tabla) y recién después las tablas con DROP (ACCESS EXCLUSIVE hasta el COMMIT): Patient → Insurer → ScheduleException.
-- Así el recorrido de Booking no corre con Patient tomado (dar un turno lee la ficha). CREATE UNIQUE INDEX toma SHARE
-- (frena escrituras de esa tabla durante el recorrido: Patient, Insurer y ScheduleException son chicas). lock_timeout
-- 5 s; 40P01/55P03 → `migrate resolve --rolled-back` y reintentar sin uso. Sin índice nuevo en Booking (D-ARC-21).
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone): los parciales Patient_tenantId_documentId_live_key,
-- Insurer_tenantId_name_live_key, ScheduleException_practitionerId_date_live_key y
-- ScheduleException_tenantId_date_tenantwide_live_key (Prisma no expresa WHERE; schema.prisma ya no los modela con @@unique).
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ── Booking: convalidar el CHECK de M34 (todo NULL: ninguna fila lo viola) ─────────────────────────────────────────
ALTER TABLE "Booking" VALIDATE CONSTRAINT "Booking_archived_check";

-- ── Patient: DNI crudo → parcial (D-IMP-5). Sin IF EXISTS a propósito: si no existe, prod no es lo que el runbook supone.
CREATE UNIQUE INDEX "Patient_tenantId_documentId_live_key" ON "Patient"("tenantId", "documentId")
  WHERE "archivedAt" IS NULL;
DROP INDEX "Patient_tenantId_documentId_key";

-- ── Insurer: nombre por consultorio entre las no archivadas ────────────────────────────────────────────────────────
CREATE UNIQUE INDEX "Insurer_tenantId_name_live_key" ON "Insurer"("tenantId", "name")
  WHERE "archivedAt" IS NULL;
DROP INDEX "Insurer_tenantId_name_key";

-- ── ScheduleException: una VIVA por (profesional, día) y una VIVA de consultorio por (tenant, día) ─────────────────
CREATE UNIQUE INDEX "ScheduleException_practitionerId_date_live_key" ON "ScheduleException"("practitionerId", "date")
  WHERE "practitionerId" IS NOT NULL AND "archivedAt" IS NULL;
CREATE UNIQUE INDEX "ScheduleException_tenantId_date_tenantwide_live_key" ON "ScheduleException"("tenantId", "date")
  WHERE "practitionerId" IS NULL AND "archivedAt" IS NULL;
DROP INDEX "ScheduleException_practitionerId_date_key";
DROP INDEX "ScheduleException_tenantId_date_tenantwide_key";

COMMIT;
