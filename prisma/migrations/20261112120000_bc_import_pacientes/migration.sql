-- M30 · bc_import_pacientes (Bloque C · BC1 «Importar pacientes», ola W0, sesión IMP-MIG, 12-nov-2026; SOLA, encabeza W0).
-- ADR-047. Diseño: wip-20/bc-design-imp.md §A (SQL literal) + contratos C-IMP1 / C-IMP6 / C-IMP7 / C-IMP8 / C-IMP9.
-- Por qué (plan §34.2, decisiones de Martin del 10-nov):
--   (A) Importar pacientes de drapp (CSV/XLSX) o de una planilla genérica sin duplicar a nadie. El lote y sus filas viven
--       en staging bajo RLS ("PatientImportBatch" / "PatientImportRow"): el consultorio revisa TODAS las coincidencias y
--       conflictos antes de confirmar, se confirma por tramos reanudables y se deshace en 7 días. "source"/"data"/"fileName"
--       son PHI en reposo y la purga los pone en NULL (conserva estados y conteos). Un lote ABIERTO por consultorio (único
--       PARCIAL sobre DRAFT/COMMITTING/UNDOING). Estados y clases en TEXT + CHECK, sin enums: ADD VALUE no corre en una tx y
--       deja el rollback de código inseguro (precedente M15/M28).
--   (B) C-IMP1: el DNI se compara NORMALIZADO (sin puntos, espacios ni guiones, en mayúsculas: «30.123.456» = «30123456»).
--       Índice de EXPRESIÓN patient_dni_norm("documentId"), no columna generada: no reescribe Patient y el modelo Prisma no
--       cambia. Mira solo los NO archivados (un archivado libera el DNI; restaurarlo con un vivo del mismo DNI choca). El
--       único crudo "Patient_tenantId_documentId_key" QUEDA (hacerlo parcial es de BC4 Archivados; D-IMP-5).
--       patient_dni_norm() es IMMUTABLE de verdad: primero borra todo lo que no es [0-9A-Za-z] ASCII y recién ahí pasa a
--       mayúsculas, así que el resultado no depende de la collation ni del locale (requisito de un índice de expresión).
--   (C) Ficha: "sex" (TEXT + CHECK), teléfonos y emails EXTRA ("otherPhones"/"otherEmails" TEXT[], ≤ 5 cada uno; sin vida
--       propia, no son tabla), el lote que la creó ("importBatchId", FK compuesta por consultorio, RESTRICT: el lote con
--       pacientes no se borra), el id externo ("externalSource" ∈ drapp|csv + "externalId", juntos o ninguno; único PARCIAL
--       que INCLUYE archivados a propósito: la reimportación REACTIVA el «Import deshecho» en vez de duplicarlo, C-IMP6), la
--       marca "autoAssignOnFirstBooking" y el motivo de archivo "archivedReason" (solo 'import_undo' por ahora; Archivados,
--       BC4, extiende el CHECK).
--   (D) C-IMP7: un importado que quedó en «Consultorio común» se asigna al profesional de su PRIMER turno. Lo hace el
--       trigger "Booking_import_autoassign" (AFTER INSERT OR UPDATE OF "patientId") para que NINGUNA sesión toque
--       lib/bookings.ts (serial, AGENTS §2): actualiza la ficha solo si tiene la marca, sigue común y no está archivada, y
--       deja `patient.import.autoAssign` en AuditEvent (actor NULL = sistema; payload con ids, sin PHI). Los comunes que el
--       consultorio dejó así a propósito (CF2) no tienen la marca y no se tocan. "Patient_import_guard" (BEFORE UPDATE OF
--       "assignedPractitionerId", "archivedAt") apaga la marca en cualquier reasignación (así una reasignación a mano gana
--       siempre al trigger) y limpia el motivo al restaurar (archivedAt → NULL), para que el CHECK no rompa la restauración.
--   (E) Decisión 3 de Martin (10-nov), C-IMP8: email y teléfono dejan de ser únicos por consultorio (familias: 752 emails y
--       797 teléfonos compartidos entre personas distintas en el archivo de drapp). DROP de los 2 únicos =
--       **EXCEPCIÓN APROBADA a «todo aditivo»** (AGENTS §4); quedan índices comunes para buscar. Es de UNA vía en cuanto
--       dos fichas comparten contacto (volver a crearlos fallaría con 23505). El email único global sigue siendo el de la
--       CUENTA (UserProfile.email) y el auto-vínculo del portal sigue exigiendo exactamente una ficha (PD-15).
-- Escritura a AuditEvent desde el trigger bajo RLS (nota del diseño): booking_import_autoassign() es SECURITY INVOKER con
-- search_path fijo, como el precedente online_charge_sync_booking() (M18/M26/M28), que escribe Booking desde un trigger de
-- OnlineCharge. Alcanza porque el turno que lo dispara ya pasó el WITH CHECK de "Booking_tenant_isolation": bajo
-- kinesoft_app el GUC es NEW."tenantId", y el UPDATE de Patient y el INSERT de AuditEvent filtran/escriben ESE "tenantId"
-- (las dos policies son FOR ALL por tenant); owner y kinesoft_service tienen BYPASSRLS. SECURITY DEFINER no hace falta y
-- abriría una puerta: correría como el dueño de la función salteando RLS. Ajustes al SQL literal del diseño (solo lo que
-- el repo exige): restricciones con nombre propio (PK "<T>_pkey", FK a Tenant con ON UPDATE CASCADE como las que genera
-- Prisma) y el "createdAt" del audit en UTC con clock_timestamp() (now() es timestamptz y se guardaría en la zona de la
-- SESIÓN; mismo molde que el "updatedAt" de la ficha y que booking_resync_online_deposit de M28).
-- Compatible con el código de prod previo: no lee ni escribe nada nuevo; las columnas nacen NULL / '{}' / false (DEFAULT
-- constante → PG ≥ 11 lo guarda en el catálogo, sin reescribir Patient); los triggers no hacen nada sin la marca; los dos
-- índices nuevos de DNI rechazan solo lo que ya era un duplicado (el `pre.M30.dniDuplicates` exige 0 grupos). Lo único que
-- cambia para el código viejo: dejar de recibir P2002 por email/teléfono (el turnero viejo deja de «dejar afuera» el
-- contacto repetido y lo guarda, que es el comportamiento nuevo pedido). Va ANTES del deploy. Sin backfill, sin enums, sin
-- SET NOT NULL sobre columnas existentes.
-- Locks (todos hasta el COMMIT; lección de M27/M28): primero ACCESS EXCLUSIVE sobre Patient (ADD COLUMN, solo catálogo),
-- después SHARE ROW EXCLUSIVE sobre Booking (CREATE TRIGGER), recién ahí las tablas nuevas (SHARE ROW EXCLUSIVE sobre Tenant
-- y Practitioner por sus FK). Patient → Booking es el orden de la app al dar un turno (lee la ficha, inserta el turno). No
-- existe un orden sin ciclos con todos los caminos (una tx que escribe Practitioner y después Patient cerraría uno): un
-- deadlock (40P01) se trata igual que un lock_timeout (55P03): la tx vuelve atrás entera, `migrate resolve --rolled-back`
-- y reintentar en un horario sin uso. Las validaciones de los CHECK/FK nuevos y los 6 índices de Patient recorren la tabla
-- con el lock tomado (Patient es chica: segundos como mucho). lock_timeout 5 s: correr sin uso y sin turnero activo.
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone; migrate dev prohibido, AGENTS §4.3):
--   * el índice de EXPRESIÓN + PARCIAL Patient_tenantId_documentIdNorm_key y los parciales Patient_tenantId_external_key,
--     Patient_tenantId_importBatchId_idx, Patient_tenantId_missingDni_idx y PatientImportBatch_open_key;
--   * las FKs COMPUESTAS Patient_importBatch_fkey, PatientImportBatch_assign_fkey y PatientImportRow_batch_fkey (Prisma las
--     modela con `map:`, sin la FK simple paralela);
--   * todos los CHECK de este archivo (Patient_{sex,other_contacts,external,autoassign,archivedReason}_check y los de las
--     2 tablas);
--   * las funciones patient_dni_norm(), patient_import_guard() y booking_import_autoassign() y los triggers
--     "Patient_import_guard" y "Booking_import_autoassign";
--   * RLS: ENABLE + FORCE de las 2 tablas y las policies PatientImportBatch_tenant_isolation y
--     PatientImportRow_tenant_isolation.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ── (B) DNI normalizado ─────────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION patient_dni_norm(raw text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT NULLIF(pg_catalog.upper(pg_catalog.regexp_replace(COALESCE(raw,''),'[^0-9A-Za-z]','','g')),'') $$;

-- ── (C) Patient: columnas primero (ACCESS EXCLUSIVE antes que nada; solo catálogo) ───────────────────────────────────
ALTER TABLE "Patient"
  ADD COLUMN "sex" TEXT, ADD COLUMN "otherPhones" TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN "otherEmails" TEXT[] NOT NULL DEFAULT '{}', ADD COLUMN "importBatchId" TEXT,
  ADD COLUMN "externalSource" TEXT, ADD COLUMN "externalId" TEXT,
  ADD COLUMN "autoAssignOnFirstBooking" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "archivedReason" TEXT;

-- ── (D) Triggers de la marca ────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION patient_import_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."assignedPractitionerId" IS DISTINCT FROM OLD."assignedPractitionerId" THEN NEW."autoAssignOnFirstBooking" := false; END IF;
  IF NEW."archivedAt" IS NULL THEN NEW."archivedReason" := NULL; END IF;   -- restaurar no rompe el CHECK
  RETURN NEW;
END $$;
CREATE TRIGGER "Patient_import_guard" BEFORE UPDATE OF "assignedPractitionerId","archivedAt" ON "Patient"
  FOR EACH ROW EXECUTE FUNCTION patient_import_guard();

-- INVOKER (ver cabecera): bajo kinesoft_app el GUC es el del turno, que es el tenant de la ficha y del audit.
CREATE FUNCTION booking_import_autoassign() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE public."Patient" SET "assignedPractitionerId" = NEW."practitionerId", "autoAssignOnFirstBooking" = false,
         "updatedAt" = date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC')
   WHERE "id" = NEW."patientId" AND "tenantId" = NEW."tenantId" AND "autoAssignOnFirstBooking"
     AND "assignedPractitionerId" IS NULL AND "archivedAt" IS NULL;
  IF FOUND THEN
    INSERT INTO public."AuditEvent"("id","tenantId","actorId","action","entity","entityId","payload","createdAt")
    VALUES (gen_random_uuid()::text, NEW."tenantId", NULL, 'patient.import.autoAssign', 'Patient', NEW."patientId",
            jsonb_build_object('bookingId', NEW."id", 'to', NEW."practitionerId"),
            date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC'));
  END IF;
  RETURN NULL;
END $$;
-- Booking (tabla caliente) después de Patient: SHARE ROW EXCLUSIVE, solo catálogo. Para un turno de una ficha SIN la marca
-- el costo es un UPDATE por PK que no encuentra fila (no toma el lock de la ficha: el WHERE la descarta antes).
CREATE TRIGGER "Booking_import_autoassign" AFTER INSERT OR UPDATE OF "patientId" ON "Booking"
  FOR EACH ROW WHEN (NEW."patientId" IS NOT NULL) EXECUTE FUNCTION booking_import_autoassign();

-- ── (A) Lote y filas (staging) ──────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE "PatientImportBatch" (
  "id" TEXT NOT NULL, "tenantId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT'
    CHECK ("status" IN ('DRAFT','COMMITTING','COMMITTED','UNDOING','UNDONE','DISCARDED')),
  "source" TEXT NOT NULL CHECK ("source" IN ('drapp','generic')),
  "fileKind" TEXT NOT NULL CHECK ("fileKind" IN ('csv','xlsx')),
  "fileName" TEXT, "fileSha256" TEXT NOT NULL, "rowCount" INTEGER NOT NULL CHECK ("rowCount" BETWEEN 1 AND 10000),
  "mapping" JSONB NOT NULL DEFAULT '{}', "insurerMap" JSONB NOT NULL DEFAULT '{}', "counts" JSONB NOT NULL DEFAULT '{}',
  "assignPractitionerId" TEXT,                                   -- NULL = «Consultorio común»
  "version" INTEGER NOT NULL DEFAULT 0, "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  "committedAt" TIMESTAMP(3), "committedById" TEXT, "undoUntil" TIMESTAMP(3), "undoneAt" TIMESTAMP(3),
  "undoneById" TEXT, "purgeAfter" TIMESTAMP(3) NOT NULL, "purgedAt" TIMESTAMP(3),
  CONSTRAINT "PatientImportBatch_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PatientImportBatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PatientImportBatch_assign_fkey" FOREIGN KEY ("assignPractitionerId","tenantId")
    REFERENCES "Practitioner"("id","tenantId") ON DELETE RESTRICT);
CREATE UNIQUE INDEX "PatientImportBatch_id_tenantId_key" ON "PatientImportBatch"("id","tenantId");
CREATE UNIQUE INDEX "PatientImportBatch_open_key" ON "PatientImportBatch"("tenantId")       -- PARCIAL
  WHERE "status" IN ('DRAFT','COMMITTING','UNDOING');

CREATE TABLE "PatientImportRow" (            -- staging: PHI en reposo bajo RLS; "source"/"data" → NULL al purgar
  "id" TEXT NOT NULL, "tenantId" TEXT NOT NULL, "batchId" TEXT NOT NULL, "rowNumber" INTEGER NOT NULL,
  "unitKey" TEXT NOT NULL, "externalId" TEXT, "source" JSONB, "data" JSONB,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('NEW','MERGED','FILL','SAME','REACTIVATE','CONFLICT','ERROR')),
  "conflict" TEXT, "matchPatientId" TEXT, "plannedPatientId" TEXT NOT NULL,
  "decision" TEXT CHECK ("decision" IN ('KEEP','NO_DNI','DISCARD','SAME_PERSON','REACTIVATE','CREATE','SPLIT')),
  "decidedById" TEXT, "decidedAt" TIMESTAMP(3),
  "fillFields" TEXT[] NOT NULL DEFAULT '{}', "warnings" TEXT[] NOT NULL DEFAULT '{}', "keptReasons" TEXT[] NOT NULL DEFAULT '{}',
  "status" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("status" IN ('PENDING','NEEDS_REVIEW','APPLIED','SKIPPED','UNDONE','KEPT')),
  "resultPatientId" TEXT, "appliedAt" TIMESTAMP(3),
  CONSTRAINT "PatientImportRow_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PatientImportRow_batch_fkey" FOREIGN KEY ("batchId","tenantId")
    REFERENCES "PatientImportBatch"("id","tenantId") ON DELETE CASCADE);
CREATE UNIQUE INDEX "PatientImportRow_batch_row_key" ON "PatientImportRow"("batchId","rowNumber");
CREATE INDEX "PatientImportRow_batch_status_idx" ON "PatientImportRow"("batchId","status","unitKey");

-- ── (C) Patient: CHECKs, FK al lote e índices ───────────────────────────────────────────────────────────────────────
ALTER TABLE "Patient"
  ADD CONSTRAINT "Patient_sex_check" CHECK ("sex" IN ('FEMALE','MALE','X','UNDISCLOSED')),
  ADD CONSTRAINT "Patient_other_contacts_check" CHECK (cardinality("otherPhones") <= 5 AND cardinality("otherEmails") <= 5),
  ADD CONSTRAINT "Patient_external_check" CHECK (("externalSource" IS NULL) = ("externalId" IS NULL)
    AND ("externalSource" IS NULL OR "externalSource" IN ('drapp','csv'))),
  ADD CONSTRAINT "Patient_autoassign_check" CHECK (NOT "autoAssignOnFirstBooking"
    OR ("importBatchId" IS NOT NULL AND "assignedPractitionerId" IS NULL)),
  ADD CONSTRAINT "Patient_archivedReason_check" CHECK ("archivedReason" IS NULL
    OR ("archivedAt" IS NOT NULL AND "archivedReason" IN ('import_undo'))),   -- Archivados la extiende
  ADD CONSTRAINT "Patient_importBatch_fkey" FOREIGN KEY ("importBatchId","tenantId")
    REFERENCES "PatientImportBatch"("id","tenantId") ON DELETE RESTRICT;
CREATE UNIQUE INDEX "Patient_tenantId_documentIdNorm_key" ON "Patient"("tenantId", patient_dni_norm("documentId"))
  WHERE "archivedAt" IS NULL;                                                    -- EXPRESIÓN + PARCIAL
CREATE UNIQUE INDEX "Patient_tenantId_external_key" ON "Patient"("tenantId","externalSource","externalId")
  WHERE "externalId" IS NOT NULL;            -- PARCIAL; incluye archivados a propósito: la reimportación REACTIVA
CREATE INDEX "Patient_tenantId_importBatchId_idx" ON "Patient"("tenantId","importBatchId") WHERE "importBatchId" IS NOT NULL;
CREATE INDEX "Patient_tenantId_missingDni_idx" ON "Patient"("tenantId") WHERE "documentId" IS NULL AND "archivedAt" IS NULL;
CREATE INDEX "Patient_tenantId_email_idx" ON "Patient"("tenantId","email");
CREATE INDEX "Patient_tenantId_phone_idx" ON "Patient"("tenantId","phone");

-- ── (E) Decisión 3 de Martin (excepción a «todo aditivo» aprobada): sin IF EXISTS a propósito ────────────────────────
-- Si no existen, prod no es lo que el runbook supone: mejor que el deploy falle (`pre.M30.contactKeys` lo frena antes).
DROP INDEX "Patient_tenantId_email_key";
DROP INDEX "Patient_tenantId_phone_key";

-- ── RLS de las 2 tablas (por tenant; las escriben las actions con runWithRls) ───────────────────────────────────────
-- Sin GRANT: las tablas nuevas los heredan por DEFAULT PRIVILEGES (kinesoft_app / kinesoft_service).
ALTER TABLE "PatientImportBatch" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PatientImportBatch" FORCE ROW LEVEL SECURITY;
CREATE POLICY "PatientImportBatch_tenant_isolation" ON "PatientImportBatch"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());
ALTER TABLE "PatientImportRow" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PatientImportRow" FORCE ROW LEVEL SECURITY;
CREATE POLICY "PatientImportRow_tenant_isolation" ON "PatientImportRow"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());
COMMIT;
