-- M33b · bc_guardas_import_autor (cierre del Bloque C · tanda CZ, ola W0, sesión CZ-MIG, 15-nov-2026; SOLA, encabeza W0).
-- Decisión 1 de Martin del 15-nov (plan §35.1): «M33b: sí, las dos partes». SQL LITERAL de wip-20/bc-design-aus.md §H-1 y
-- §H-2 (los bloques opcionales que BC3 dejó listos). Timestamp posterior a M35 a propósito: M33 ya está escrita y verificada
-- (su sha256 está en el precheck) y NUNCA se edita; esta va al final de la cadena (… → M33 → M34 → M35 → M33b).
-- Por qué:
--   (H-1) ZA-2 de BC1 + REP-PERF-1 (wip-20/bc1-hallazgos.md). Un «Import deshecho» (Patient.archivedReason = 'import_undo')
--         no recibe turnos. La app ya lo rechaza (`validateBookingRefsInTx` y `lockAgendaKeysReadingImportUndone` leen la
--         ficha FOR KEY SHARE; el turnero la reactiva antes de reservar), pero cualquier camino que no pase por ahí (el motor
--         de Planes no la mira, un INSERT a mano, código futuro) dejaba un turno activo colgando de una ficha que Pacientes no
--         muestra y que el barrido del deshacer ya cerró. Ahora la base lo impide: trigger "Booking_reject_import_undone"
--         BEFORE INSERT OR UPDATE OF "patientId", WHEN (NEW."patientId" IS NOT NULL), que lee el motivo FOR KEY SHARE
--         (serializa con el deshacer, que toma la ficha FOR UPDATE: mismo orden que la app, sin ciclo nuevo) y tira P0001
--         con HINT 'kinesoft:import-undone'. La app lo mapea a `bookingRefsError({ kind: "import-undone" })`
--         (lib/bookings-core.ts `importUndoneDbRejection`). Un UPDATE que no cambia el paciente sale en la primera línea.
--         Costo: +1 lectura por PK en cada alta (y en cada cambio de paciente). El índice
--         "PatientImportRow_batchId_resultPatientId_idx" es REP-PERF-1: los EXISTS por (lote, paciente resultante) del
--         deshacer y del reporte dejan de recorrer las filas del lote.
--   (H-2) W0-REV-1 de BC2 (wip-20/bc2-hallazgos.md): el autor clínico de un archivo (PatientFile) o de un resumen
--         (PatientClinicalSummary) NO se reasigna; la custodia va por grant (C-HCR7). Hasta hoy lo cuidaba solo el test
--         estático [HCR-AUT2]; un UPDATE del autor con un grant FILE vivo dejaba el archivo fuera del alcance de quien lo
--         recibió (lo demostraba hcr-scope [HCR-S…]). Trigger "PatientFile_author_guard" / "PatientClinicalSummary_author_guard"
--         BEFORE UPDATE OF "authorPractitionerId" con WHEN (cambia el autor): deja pasar de NULL a un valor (los archivos de
--         antes de M32 sin autor reconocible) y nada más. `PatientClinicalSummary.authorPractitionerId` es NOT NULL (no hay
--         NULL → valor). `Session.clinicalAuthorPractitionerId` queda afuera, igual que en W0-REV-1.
-- ADITIVA: 1 índice, 2 funciones y 3 triggers; ningún DROP, ningún cambio de columna, sin backfill. Compatible con el código de
-- prod previo al push: ningún camino de ese código da turnos a un «Import deshecho» (BC1 no está en prod: no hay ninguno) ni
-- reescribe un autor (M32 tampoco está en prod; [HCR-AUT2] lo fija en el código nuevo). Va en el mismo `db:prod:deploy`,
-- ÚLTIMA, antes del push.
-- "Booking_reject_import_undone" es el TERCER trigger de Booking (con "Booking_import_autoassign" de M30, AFTER, y
-- "Booking_close_stamp" de M33, BEFORE UPDATE OF status + rastro). No comparten columnas con efectos: este solo LEE la ficha y
-- corre BEFORE (si rechaza, el AFTER de M30 no llega a correr). El precheck exige exactamente los tres y la cláusula WHEN.
-- Funciones SECURITY INVOKER con search_path fijo (molde M30/M32/M33): bajo kinesoft_app la lectura de Patient pasa por su
-- policy con el GUC = NEW."tenantId" (el turno ya pasó el WITH CHECK de Booking); owner y kinesoft_service tienen BYPASSRLS.
-- Locks (hasta el COMMIT): SHARE sobre PatientImportRow (CREATE INDEX; tabla de staging, chica), SHARE ROW EXCLUSIVE sobre
-- Booking (CREATE TRIGGER: frena escrituras de turnos un instante, no lecturas), PatientFile y PatientClinicalSummary.
-- lock_timeout 5 s: 55P03 / 40P01 → `migrate resolve --rolled-back 20261117120000_bc_guardas_import_autor` y reintentar sin uso.
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone; migrate dev prohibido, AGENTS §4.3): las funciones
-- booking_reject_import_undone() y clinical_author_immutable_guard() y los triggers "Booking_reject_import_undone",
-- "PatientFile_author_guard" y "PatientClinicalSummary_author_guard" (Prisma no expresa triggers). El índice sí está en
-- schema.prisma (@@index de PatientImportRow).
BEGIN;
SET LOCAL lock_timeout = '5s';

-- (H-1) ZA-2 de BC1 + REP-PERF-1. Tercer trigger en Booking (ZA lo revisa con los otros dos).
CREATE INDEX "PatientImportRow_batchId_resultPatientId_idx" ON "PatientImportRow"("batchId", "resultPatientId");
CREATE FUNCTION booking_reject_import_undone() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE r text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."patientId" IS NOT DISTINCT FROM OLD."patientId" THEN RETURN NEW; END IF;
  SELECT "archivedReason" INTO r FROM public."Patient"
   WHERE "id" = NEW."patientId" AND "tenantId" = NEW."tenantId" FOR KEY SHARE;
  IF r = 'import_undo' THEN RAISE EXCEPTION 'import-undone' USING ERRCODE = 'P0001', HINT = 'kinesoft:import-undone'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Booking_reject_import_undone" BEFORE INSERT OR UPDATE OF "patientId" ON "Booking"
  FOR EACH ROW WHEN (NEW."patientId" IS NOT NULL) EXECUTE FUNCTION booking_reject_import_undone();

-- (H-2) El autor de un archivo o de un resumen no se reasigna (la custodia va por grant, C-HCR7).
CREATE FUNCTION clinical_author_immutable_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD."authorPractitionerId" IS NOT NULL AND NEW."authorPractitionerId" IS DISTINCT FROM OLD."authorPractitionerId" THEN
    RAISE EXCEPTION '%: el autor clínico no se cambia (la custodia va por grant); UPDATE rechazado', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PatientFile_author_guard" BEFORE UPDATE OF "authorPractitionerId" ON "PatientFile"
  FOR EACH ROW WHEN (OLD."authorPractitionerId" IS DISTINCT FROM NEW."authorPractitionerId")
  EXECUTE FUNCTION clinical_author_immutable_guard();
CREATE TRIGGER "PatientClinicalSummary_author_guard" BEFORE UPDATE OF "authorPractitionerId" ON "PatientClinicalSummary"
  FOR EACH ROW WHEN (OLD."authorPractitionerId" IS DISTINCT FROM NEW."authorPractitionerId")
  EXECUTE FUNCTION clinical_author_immutable_guard();

COMMIT;
