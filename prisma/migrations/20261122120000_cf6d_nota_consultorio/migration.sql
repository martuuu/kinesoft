-- M40 · cf6d_nota_consultorio (CF6d · W0 · sesión QF-MIG; SOLA; va ÚLTIMA del push único de CF6:
--   … → M36 → M37 → M38 → M39 → M40). ADR-055; enmienda ADR-047 (C-IMP5).
-- Por qué (decisiones de Martin del 18-nov sobre «Importar pacientes» y la «Nota del consultorio»):
--   (1) `Patient.officeNote`: nota INTERNA y NO clínica de la ficha. La ve y la edita todo el que abre el perfil del
--       paciente (full, admin o basic; soporte solo la ve); nunca el paciente (portal, mails, nada que se le entregue), ni
--       la agenda, ni Recepción, ni Reportes. Columna nueva y NO `Patient.notes`: `notes` es HC congelada desde M32
--       (ADR-046, C-HCR8) y fuerza la conservación en la supresión (LEGACY_TEXT, C-SUP3); esta no.
--       `officeNoteUpdatedAt` / `officeNoteUpdatedByUserId` = la ÚLTIMA edición («Editada por <nombre> · dd/mm»); el id es
--       de UserProfile, SIN FK (rastro, molde `archivedByUserId`). Borrar la nota CONSERVA quién la borró. Las escriben
--       solo la action del perfil y el commit del import (= el que importa).
--   (2) `PatientImportRow.note`: la nota de cada fila mientras se revisa la importación. La purga la pone en NULL con
--       `source`/`data` y la supresión también (C-SUP4 paso 8).
--   (3) Índice PARCIAL `PatientImportRow_tenantId_resultPatientId_applied_idx`: «¿a este paciente ya lo importó un lote
--       confirmado?» (pestaña «Ya importados»); los índices de M30/M33b empiezan por `batchId`.
-- Ningún CHECK existente cambia: «Ya importado» es el aviso `PREV_IMPORTED` en `warnings` (TEXT[] sin CHECK) y el «No
--   importar» precargado es la decisión DISCARD que `PatientImportRow_decision_check` (M30) ya admite.
-- ADITIVA: 4 columnas NULL sin DEFAULT (solo catálogo: ni Patient ni PatientImportRow se reescriben), 3 CHECK y 1 índice.
--   Ningún DROP, sin backfill, sin trigger, sin FK. Compatible con el código de prod previo al push (el cliente de Prisma
--   viejo lista SUS columnas; las nuevas nacen NULL). ANTES del deploy, última del `db:prod:deploy`.
-- Locks (hasta el COMMIT): primero PatientImportRow (staging, fría): ACCESS EXCLUSIVE por el ALTER + validación del CHECK
--   y el CREATE INDEX (sin CONCURRENTLY: no corre dentro de una tx). Patient AL FINAL (ACCESS EXCLUSIVE por el ALTER + 2
--   CHECK sobre columnas recién creadas, todas NULL): la tabla caliente queda tomada lo mínimo (molde M36). Una subida o
--   un tramo del import en curso toman las dos en otro orden: candidato a 40P01 → correr sin importaciones abiertas
--   (`pre.M40.activity`). lock_timeout 5 s: 55P03 / 40P01 →
--   `migrate resolve --rolled-back 20261122120000_cf6d_nota_consultorio` y reintentar.
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone): los 3 CHECK y el índice PARCIAL (las columnas
--   sí están en schema.prisma).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "PatientImportRow"
  ADD COLUMN "note" TEXT,
  ADD CONSTRAINT "PatientImportRow_note_check"
    CHECK ("note" IS NULL OR (char_length("note") <= 2000 AND "note" ~ '\S'));
-- PARCIAL (NO borrar): solo filas aplicadas, con su paciente resultante.
CREATE INDEX "PatientImportRow_tenantId_resultPatientId_applied_idx"
  ON "PatientImportRow"("tenantId", "resultPatientId")
  WHERE "resultPatientId" IS NOT NULL AND "status" = 'APPLIED';

-- Patient al final: su ACCESS EXCLUSIVE dura lo mínimo.
ALTER TABLE "Patient"
  ADD COLUMN "officeNote" TEXT,
  ADD COLUMN "officeNoteUpdatedAt" TIMESTAMP(3),
  ADD COLUMN "officeNoteUpdatedByUserId" TEXT,
  ADD CONSTRAINT "Patient_officeNote_check"
    CHECK ("officeNote" IS NULL OR (char_length("officeNote") <= 2000 AND "officeNote" ~ '\S')),
  ADD CONSTRAINT "Patient_officeNote_stamp_check"
    CHECK (("officeNoteUpdatedAt" IS NULL) = ("officeNoteUpdatedByUserId" IS NULL)
       AND ("officeNote" IS NULL OR "officeNoteUpdatedAt" IS NOT NULL));

COMMIT;
