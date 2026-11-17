-- M36 · cf6_guardas (tanda CF6a, ola W0a, sesión GD-MIG, 18-nov-2026; SOLA, encabeza su ola).
-- Las dos guardas que el Bloque C dejó para «la primera migración después del push» (BC4 y CZ en prod desde el 16-nov).
-- Por qué:
--   (1) D-ARC-20 / §H-2 de BC4 (wip-20/bc-design-arc.md): la app ya no borra archivos (ARC-G, tests/unit/arc-no-hard-delete),
--       pero la base lo dejaba: un DELETE a mano o código futuro perdía la fila de un adjunto de HC y dejaba el objeto
--       huérfano en el bucket. "PatientFile_no_hard_delete" reusa pp_no_hard_delete() de M27 SIN tocarla: rechaza el DELETE
--       directo (P0001) y deja pasar la cascada desde Patient (pg_trigger_depth() > 1). Convive con
--       "PatientFile_author_guard" (M33b, BEFORE UPDATE OF "authorPractitionerId"): eventos distintos.
--   (2) ZA-1 de CZ (wip-20/cz-hallazgos.md): "Booking_reject_import_undone" (M33b) mira INSERT y UPDATE OF "patientId" y su
--       función sale en la primera línea si el paciente no cambió: REABRIR un turno cerrado (CANCELLED o NO_SHOW → activo)
--       de un «Import deshecho» no lo miraba nadie. M33b NO se edita (su sha256 y el md5 de su función son contrato del
--       precheck): función y trigger NUEVOS, BEFORE UPDATE OF "status" con WHEN de reapertura. Mismo RAISE que M33b
--       ('import-undone', P0001, HINT 'kinesoft:import-undone'): la app lo mapea con `importUndoneDbRejection`.
--       Costo: +1 lectura por PK SOLO al reabrir (el WHEN corta todo lo demás).
-- ADITIVA: 1 función y 2 triggers; ningún DROP, ninguna columna, sin backfill, sin CREATE OR REPLACE. Compatible con el
-- código de prod previo al push: no borra PatientFile en duro, y reabrir un turno de un «Import deshecho» pasa a dar el
-- copy de siempre (updateBooking y createBooking ya mapean el P0001).
-- Es el CUARTO trigger de Booking (M30 AFTER … OF "patientId"; M33 BEFORE UPDATE OF status + rastro; M33b BEFORE INSERT OR
-- UPDATE OF "patientId"). Solo LEE la ficha, no escribe NEW. Los BEFORE corren por nombre (close_stamp → reject_import_undone
-- → reject_import_undone_reopen) y ninguno cambia "status" ni "patientId": el WHEN ve lo mismo en cualquier orden.
-- Locks de fila: turno → ficha FOR KEY SHARE (mismo sentido que la FK del INSERT y que M33b); el deshacer toma la ficha
-- FOR UPDATE y nunca filas de Booking: sin ciclo nuevo. SECURITY INVOKER con search_path fijo (molde M30/M32/M33/M33b).
-- Locks de la migración (hasta el COMMIT): SHARE ROW EXCLUSIVE sobre PatientFile y Booking (frena escrituras un instante,
-- no lecturas). lock_timeout 5 s: 55P03 / 40P01 → `migrate resolve --rolled-back 20261118120000_cf6_guardas` y reintentar.
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone; migrate dev prohibido, AGENTS §4): la función
-- booking_reject_import_undone_reopen() y los triggers "Booking_reject_import_undone_reopen" y "PatientFile_no_hard_delete".
BEGIN;
SET LOCAL lock_timeout = '5s';

-- (1) D-ARC-20: sin borrado duro de adjuntos (deja pasar la cascada desde Patient, pg_trigger_depth() > 1).
CREATE TRIGGER "PatientFile_no_hard_delete" BEFORE DELETE ON "PatientFile"
  FOR EACH ROW EXECUTE FUNCTION pp_no_hard_delete();

-- (2) ZA-1: reabrir un turno cerrado de un «Import deshecho». Booking al final: su lock dura lo mínimo.
CREATE FUNCTION booking_reject_import_undone_reopen() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE r text;
BEGIN
  SELECT "archivedReason" INTO r FROM public."Patient"
   WHERE "id" = NEW."patientId" AND "tenantId" = NEW."tenantId" FOR KEY SHARE;
  IF r = 'import_undo' THEN RAISE EXCEPTION 'import-undone' USING ERRCODE = 'P0001', HINT = 'kinesoft:import-undone'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Booking_reject_import_undone_reopen" BEFORE UPDATE OF "status" ON "Booking"
  FOR EACH ROW
  WHEN (OLD."status" IN ('CANCELLED', 'NO_SHOW') AND NEW."status" <> 'CANCELLED'
        AND NEW."status" IS DISTINCT FROM OLD."status" AND NEW."patientId" IS NOT NULL)
  EXECUTE FUNCTION booking_reject_import_undone_reopen();

COMMIT;
