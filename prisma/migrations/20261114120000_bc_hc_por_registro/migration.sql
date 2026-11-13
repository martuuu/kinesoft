-- M32 · bc_hc_por_registro (Bloque C · BC2 «HC por registro», ola W0, sesión HCR-MIG; SOLA, encabeza W0). ADR-046.
-- Diseño: wip-20/bc-design-hcr.md §B + contratos C-HCR1..C-HCR10. ADITIVA (expand). Decisiones 1 y 7-10 de Martin (10-nov).
-- Por qué:
--   (A) PatientFile."authorPractitionerId": el archivo es de un AUTOR clínico (C-HCR2). Backfill: quien subió, si atiende o ya
--       se fue; si no, el profesional a cargo (si atiende o se fue); si no, NULL (lo ve solo el export completo). Único
--       (id, tenantId, patientId) = destino de la FK compuesta del grant FILE (id ya es PK: no puede chocar).
--   (B) PatientClinicalSummary: notas y diagnóstico activo POR AUTOR. Backfill desde Patient.notes/diagnosis* al a cargo.
--       Esas columnas quedan CONGELADAS (las lee solo el export completo; se borran en una tanda contract futura).
--   (C) ClinicalAccessGrant: UNA tabla para todos los permisos (AUTHOR atajo, NOTE/FILE «Compartida con…», PLAN seguir el
--       plan, CUSTODY transferencia). TEXT + CHECK de forma (sin enums: ADD VALUE no corre en una tx). FKs COMPUESTAS al
--       paciente, autor, destinatario y registro (prod es BYPASSRLS: las FK son la barrera). Únicos PARCIALES de vivos.
--       Trigger: rechaza DELETE/TRUNCATE (también al owner), solo deja revocar y una vez, NOTE solo sobre raíz viva del
--       mismo autor, FILE solo del mismo autor, y el destinatario tiene que atender en el consultorio (C-HCR10).
--   (D) Session: autor clínico y confirmación del suplente (C-HCR6). Session no tiene tenantId: FK simple a Practitioner +
--       trigger session_clinical_guard (profesional del consultorio DEL PLAN), creado DESPUÉS del backfill.
--   (E) Booking_hcr_mine_idx: «tiene un turno no cancelado conmigo» (C-HCR1). Sin CONCURRENTLY (Prisma corre la migración
--       en una tx): SHARE sobre Booking mientras se construye → fuera del horario del turnero.
--   (F) EJ-MIG-H1 (F1, decisión de Martin 13-nov): la base exige «revocado ⇒ sin link». Validado en el acto (no NOT VALID +
--       VALIDATE: dentro de BEGIN/COMMIT el ACCESS EXCLUSIVE del ADD CONSTRAINT se mantiene hasta el COMMIT igual, así que
--       separar no baja ningún lock; la tabla es chica; y una fila mala no se podría corregir después porque el guard de M27
--       congela lo revocado). Precheck pre.M32.revokedWithCode = 0.
--   (G) Backfills (PatientFile, resúmenes, PatientShare → AUTHOR, Session) con los MISMOS filtros que el trigger: una fila
--       que el trigger rechace abortaría toda la migración en prod.
-- Compatible con el código previo: nadie lee ni escribe lo nuevo; columnas nuevas NULL; PatientShare y Patient.* intactas.
-- Sin GRANT: las tablas nuevas heredan DEFAULT PRIVILEGES (kinesoft_app / kinesoft_service). Sin DROP, sin SET NOT NULL.
-- Locks (hasta el COMMIT): ACCESS EXCLUSIVE PatientFile → SHARE ROW EXCLUSIVE Tenant/Patient/Practitioner/ClinicalNote/
--   TreatmentProgram (FKs) → ACCESS EXCLUSIVE Session → SHARE Booking (índice) → ACCESS EXCLUSIVE PatientExerciseShare.
--   Un 55P03 (lock_timeout) o 40P01 (deadlock): la tx vuelve atrás entera → `migrate resolve --rolled-back
--   20261114120000_bc_hc_por_registro` y reintentar fuera del horario del turnero.
-- DRIFT ACEPTADO (NO borrar si `migrate diff`/`migrate dev` lo propone; migrate dev prohibido, AGENTS §4.3): los 5 únicos
--   parciales y el índice parcial de ClinicalAccessGrant, Session_hcr_pending_idx, Booking_hcr_mine_idx; las FKs compuestas
--   ClinicalAccessGrant_program_patient_fkey; todos los CHECK; funciones/triggers clinical_access_grant_guard y
--   session_clinical_guard; RLS ENABLE + FORCE y policies <Tabla>_tenant_isolation de las 2 tablas nuevas.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- (A) PatientFile
ALTER TABLE "PatientFile" ADD COLUMN "authorPractitionerId" TEXT;
CREATE UNIQUE INDEX "PatientFile_id_tenantId_patientId_key" ON "PatientFile"("id", "tenantId", "patientId");
CREATE INDEX "PatientFile_authorPractitionerId_idx" ON "PatientFile"("authorPractitionerId");
ALTER TABLE "PatientFile" ADD CONSTRAINT "PatientFile_author_tenant_fkey"
  FOREIGN KEY ("authorPractitionerId", "tenantId") REFERENCES "Practitioner"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- (B) PatientClinicalSummary
CREATE TABLE "PatientClinicalSummary" (
  "id"                   TEXT NOT NULL,
  "tenantId"             TEXT NOT NULL,
  "patientId"            TEXT NOT NULL,
  "authorPractitionerId" TEXT NOT NULL,
  "notes"                TEXT,
  "diagnosisTitle"       TEXT,
  "diagnosisNote"        TEXT,
  "source"               TEXT NOT NULL DEFAULT 'APP',
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"            TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PatientClinicalSummary_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PatientClinicalSummary_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "PatientClinicalSummary_patient_tenant_fkey" FOREIGN KEY ("patientId", "tenantId") REFERENCES "Patient"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "PatientClinicalSummary_author_tenant_fkey" FOREIGN KEY ("authorPractitionerId", "tenantId") REFERENCES "Practitioner"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "PatientClinicalSummary_source_check" CHECK ("source" IN ('APP', 'M32_BACKFILL')),
  -- Mismos topes que el zod de lib/validation.ts:111-116 (precheck pre.M32.summaryLengths = 0).
  CONSTRAINT "PatientClinicalSummary_text_check" CHECK (
        ("notes" IS NULL OR (char_length("notes") <= 4000 AND btrim("notes") <> ''))
    AND ("diagnosisTitle" IS NULL OR (char_length("diagnosisTitle") <= 80 AND btrim("diagnosisTitle") <> ''))
    AND ("diagnosisNote" IS NULL OR (char_length("diagnosisNote") <= 2000 AND btrim("diagnosisNote") <> '')))
);
CREATE UNIQUE INDEX "PatientClinicalSummary_patient_author_key" ON "PatientClinicalSummary"("tenantId", "patientId", "authorPractitionerId");
CREATE INDEX "PatientClinicalSummary_authorPractitionerId_idx" ON "PatientClinicalSummary"("authorPractitionerId");
ALTER TABLE "PatientClinicalSummary" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PatientClinicalSummary" FORCE ROW LEVEL SECURITY;
CREATE POLICY "PatientClinicalSummary_tenant_isolation" ON "PatientClinicalSummary"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());

-- (C) ClinicalAccessGrant
CREATE TABLE "ClinicalAccessGrant" (
  "id"                    TEXT NOT NULL,
  "tenantId"              TEXT NOT NULL,
  "patientId"             TEXT NOT NULL,
  "scope"                 TEXT NOT NULL,   -- AUTHOR | NOTE | FILE | PLAN | CUSTODY
  "authorPractitionerId"  TEXT NOT NULL,   -- de quién es lo compartido (PLAN: el responsable; CUSTODY: el que se fue)
  "granteePractitionerId" TEXT NOT NULL,
  "noteId"                TEXT,
  "fileId"                TEXT,
  "programId"             TEXT,
  "source"                TEXT NOT NULL,   -- MANUAL | PATIENT_SHARE | PLAN_HANDOFF | CUSTODY_TRANSFER
  "createdByUserId"       TEXT,            -- sin FK (rastro); NULL solo en el backfill de PatientShare
  "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt"             TIMESTAMP(3),
  "revokedByUserId"       TEXT,            -- sin FK (rastro)
  "revokeReason"          TEXT,
  CONSTRAINT "ClinicalAccessGrant_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClinicalAccessGrant_scope_check" CHECK (CASE "scope"
      WHEN 'AUTHOR'  THEN "noteId" IS NULL AND "fileId" IS NULL AND "programId" IS NULL
      WHEN 'CUSTODY' THEN "noteId" IS NULL AND "fileId" IS NULL AND "programId" IS NULL
      WHEN 'NOTE'    THEN "noteId" IS NOT NULL AND "fileId" IS NULL AND "programId" IS NULL
      WHEN 'FILE'    THEN "fileId" IS NOT NULL AND "noteId" IS NULL AND "programId" IS NULL
      WHEN 'PLAN'    THEN "programId" IS NOT NULL AND "noteId" IS NULL AND "fileId" IS NULL
      ELSE false END),
  CONSTRAINT "ClinicalAccessGrant_source_check" CHECK (CASE "source"
      WHEN 'MANUAL'           THEN "scope" IN ('AUTHOR', 'NOTE', 'FILE', 'PLAN') AND "createdByUserId" IS NOT NULL
      WHEN 'PATIENT_SHARE'    THEN "scope" = 'AUTHOR'
      WHEN 'PLAN_HANDOFF'     THEN "scope" = 'PLAN' AND "createdByUserId" IS NOT NULL
      WHEN 'CUSTODY_TRANSFER' THEN "scope" = 'CUSTODY' AND "createdByUserId" IS NOT NULL
      ELSE false END),
  CONSTRAINT "ClinicalAccessGrant_parties_check" CHECK ("authorPractitionerId" <> "granteePractitionerId"),
  CONSTRAINT "ClinicalAccessGrant_revoke_check" CHECK (COALESCE(
      ("revokedAt" IS NULL AND "revokedByUserId" IS NULL AND "revokeReason" IS NULL)
   OR ("revokedAt" IS NOT NULL AND "revokedByUserId" IS NOT NULL AND "revokedAt" >= "createdAt"
       AND "revokeReason" IN ('MANUAL', 'REVOKE_ALL', 'SUPERSEDED', 'CUSTODY_ENDED')), false)),
  CONSTRAINT "ClinicalAccessGrant_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "ClinicalAccessGrant_patient_tenant_fkey" FOREIGN KEY ("patientId", "tenantId") REFERENCES "Patient"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "ClinicalAccessGrant_author_tenant_fkey" FOREIGN KEY ("authorPractitionerId", "tenantId") REFERENCES "Practitioner"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "ClinicalAccessGrant_grantee_tenant_fkey" FOREIGN KEY ("granteePractitionerId", "tenantId") REFERENCES "Practitioner"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "ClinicalAccessGrant_note_fkey" FOREIGN KEY ("noteId", "tenantId", "patientId") REFERENCES "ClinicalNote"("id", "tenantId", "patientId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "ClinicalAccessGrant_file_fkey" FOREIGN KEY ("fileId", "tenantId", "patientId") REFERENCES "PatientFile"("id", "tenantId", "patientId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "ClinicalAccessGrant_program_tenant_fkey" FOREIGN KEY ("programId", "tenantId") REFERENCES "TreatmentProgram"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "ClinicalAccessGrant_program_patient_fkey" FOREIGN KEY ("programId", "patientId") REFERENCES "TreatmentProgram"("id", "patientId") ON DELETE RESTRICT ON UPDATE NO ACTION
);
-- PARCIALES (Prisma no los expresa; NO se borran si migrate dev lo propone): a lo sumo UN grant vivo por registro/atajo y destinatario.
CREATE UNIQUE INDEX "ClinicalAccessGrant_author_live_key" ON "ClinicalAccessGrant"("tenantId", "patientId", "authorPractitionerId", "granteePractitionerId") WHERE "scope" = 'AUTHOR' AND "revokedAt" IS NULL;
CREATE UNIQUE INDEX "ClinicalAccessGrant_note_live_key" ON "ClinicalAccessGrant"("noteId", "granteePractitionerId") WHERE "scope" = 'NOTE' AND "revokedAt" IS NULL;
CREATE UNIQUE INDEX "ClinicalAccessGrant_file_live_key" ON "ClinicalAccessGrant"("fileId", "granteePractitionerId") WHERE "scope" = 'FILE' AND "revokedAt" IS NULL;
CREATE UNIQUE INDEX "ClinicalAccessGrant_plan_live_key" ON "ClinicalAccessGrant"("programId", "granteePractitionerId") WHERE "scope" = 'PLAN' AND "revokedAt" IS NULL;
-- Un custodio vivo por (paciente, autor que se fue).
CREATE UNIQUE INDEX "ClinicalAccessGrant_custody_live_key" ON "ClinicalAccessGrant"("tenantId", "patientId", "authorPractitionerId") WHERE "scope" = 'CUSTODY' AND "revokedAt" IS NULL;
-- PARCIAL: el resolver (C-HCR3) lee «grants vivos HACIA mí sobre estos pacientes» en la misma sentencia.
CREATE INDEX "ClinicalAccessGrant_grantee_live_idx" ON "ClinicalAccessGrant"("tenantId", "granteePractitionerId", "patientId") WHERE "revokedAt" IS NULL;
CREATE INDEX "ClinicalAccessGrant_tenantId_patientId_idx" ON "ClinicalAccessGrant"("tenantId", "patientId");
CREATE INDEX "ClinicalAccessGrant_authorPractitionerId_idx" ON "ClinicalAccessGrant"("authorPractitionerId");
CREATE INDEX "ClinicalAccessGrant_noteId_idx" ON "ClinicalAccessGrant"("noteId");
CREATE INDEX "ClinicalAccessGrant_fileId_idx" ON "ClinicalAccessGrant"("fileId");
CREATE INDEX "ClinicalAccessGrant_programId_idx" ON "ClinicalAccessGrant"("programId");

-- Errores P0001 con mensaje claro y sin PHI (el texto es contrato: K-GRANT lo mapea a copy).
CREATE FUNCTION clinical_access_grant_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'ClinicalAccessGrant no se borra nunca (se revoca): % rechazado', TG_OP;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."revokedAt" IS NOT NULL OR NEW."revokedByUserId" IS NOT NULL OR NEW."revokeReason" IS NOT NULL THEN
      RAISE EXCEPTION 'ClinicalAccessGrant %: nace vivo; INSERT rechazado', NEW."id";
    END IF;
    -- C-HCR10: el destinatario ATIENDE en este consultorio (espejo SQL de clinicalMembershipWhere, lib/practitioner-scope.ts).
    -- Que esté activo (sin disabledAt) lo exige la app (C-HCR5); acá no, para que el backfill de un suspendido no aborte.
    PERFORM 1 FROM public."Practitioner" p
      JOIN public."Membership" m ON m."userId" = p."userId" AND m."tenantId" = p."tenantId"
     WHERE p."id" = NEW."granteePractitionerId" AND p."tenantId" = NEW."tenantId"
       AND m."acceptedAt" IS NOT NULL
       AND (m."role" = 'PRACTITIONER' OR (m."role" = 'OWNER' AND m."clinical"));
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ClinicalAccessGrant %: el destinatario % no atiende en este consultorio; INSERT rechazado', NEW."id", NEW."granteePractitionerId";
    END IF;
    IF NEW."scope" = 'NOTE' THEN
      -- Solo una RAÍZ VIVA del MISMO autor (las enmiendas, revisiones y documentos heredan de la raíz). FOR SHARE: una
      -- anulación concurrente espera (mismo orden nota → grant que patient_document_guard).
      PERFORM 1 FROM public."ClinicalNote" n
       WHERE n."id" = NEW."noteId" AND n."tenantId" = NEW."tenantId" AND n."patientId" = NEW."patientId"
         AND n."amendsNoteId" IS NULL AND n."voidedAt" IS NULL
         AND n."authorPractitionerId" = NEW."authorPractitionerId"
       FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'ClinicalAccessGrant %: la ficha % no es una raíz vigente de ese autor; INSERT rechazado', NEW."id", NEW."noteId";
      END IF;
    ELSIF NEW."scope" = 'FILE' THEN
      PERFORM 1 FROM public."PatientFile" f
       WHERE f."id" = NEW."fileId" AND f."tenantId" = NEW."tenantId" AND f."patientId" = NEW."patientId"
         AND f."authorPractitionerId" = NEW."authorPractitionerId";
      IF NOT FOUND THEN
        RAISE EXCEPTION 'ClinicalAccessGrant %: el archivo % no es de ese autor; INSERT rechazado', NEW."id", NEW."fileId";
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE': solo revocar, una vez; la identidad es inmutable.
  IF OLD."revokedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'ClinicalAccessGrant %: revocado = congelado; UPDATE rechazado', OLD."id";
  END IF;
  IF NEW."revokedAt" IS NULL THEN
    RAISE EXCEPTION 'ClinicalAccessGrant %: solo se puede revocar; UPDATE rechazado', OLD."id";
  END IF;
  IF (NEW."id", NEW."tenantId", NEW."patientId", NEW."scope", NEW."authorPractitionerId", NEW."granteePractitionerId",
      NEW."noteId", NEW."fileId", NEW."programId", NEW."source", NEW."createdByUserId", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."tenantId", OLD."patientId", OLD."scope", OLD."authorPractitionerId", OLD."granteePractitionerId",
      OLD."noteId", OLD."fileId", OLD."programId", OLD."source", OLD."createdByUserId", OLD."createdAt") THEN
    RAISE EXCEPTION 'ClinicalAccessGrant %: identidad inmutable; UPDATE rechazado', OLD."id";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "ClinicalAccessGrant_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "ClinicalAccessGrant"
  FOR EACH ROW EXECUTE FUNCTION clinical_access_grant_guard();
CREATE TRIGGER "ClinicalAccessGrant_no_truncate"
  BEFORE TRUNCATE ON "ClinicalAccessGrant"
  FOR EACH STATEMENT EXECUTE FUNCTION clinical_access_grant_guard();
ALTER TABLE "ClinicalAccessGrant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClinicalAccessGrant" FORCE ROW LEVEL SECURITY;
CREATE POLICY "ClinicalAccessGrant_tenant_isolation" ON "ClinicalAccessGrant"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());

-- (D) Session: autor clínico y confirmación del suplente.
ALTER TABLE "Session"
  ADD COLUMN "clinicalAuthorPractitionerId"      TEXT,
  ADD COLUMN "clinicalAuthorUserId"              TEXT,          -- sin FK (rastro)
  ADD COLUMN "clinicalAuthoredAt"                TIMESTAMP(3),
  ADD COLUMN "clinicalConfirmedAt"               TIMESTAMP(3),
  ADD COLUMN "clinicalConfirmedByUserId"         TEXT,          -- sin FK (rastro); NULL con fecha = confirmada por el backfill
  ADD COLUMN "clinicalConfirmedByPractitionerId" TEXT,
  ADD CONSTRAINT "Session_clinical_author_check" CHECK (
        ("clinicalAuthorPractitionerId" IS NULL) = ("clinicalAuthorUserId" IS NULL)
    AND ("clinicalAuthorPractitionerId" IS NULL) = ("clinicalAuthoredAt" IS NULL)),
  ADD CONSTRAINT "Session_clinical_confirm_check" CHECK (
        ("clinicalConfirmedByUserId" IS NULL) = ("clinicalConfirmedByPractitionerId" IS NULL)
    AND ("clinicalConfirmedByUserId" IS NULL OR "clinicalConfirmedAt" IS NOT NULL)
    AND ("clinicalConfirmedAt" IS NULL OR "clinicalAuthorPractitionerId" IS NOT NULL)
    AND ("clinicalConfirmedByPractitionerId" IS NULL OR "clinicalConfirmedByPractitionerId" <> "clinicalAuthorPractitionerId")),
  ADD CONSTRAINT "Session_clinicalAuthor_fkey" FOREIGN KEY ("clinicalAuthorPractitionerId") REFERENCES "Practitioner"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "Session_clinicalConfirmedBy_fkey" FOREIGN KEY ("clinicalConfirmedByPractitionerId") REFERENCES "Practitioner"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE INDEX "Session_clinicalAuthorPractitionerId_idx" ON "Session"("clinicalAuthorPractitionerId");
-- PARCIAL (NO borrar): candidatas a «Pendiente de confirmar» por plan (el código filtra autor ∉ equipo).
CREATE INDEX "Session_hcr_pending_idx" ON "Session"("programId") WHERE "clinicalAuthorPractitionerId" IS NOT NULL AND "clinicalConfirmedAt" IS NULL;

-- (E) Booking: «tiene un turno no cancelado conmigo» (NO_SHOW cuenta; la reserva pública vencida la descarta el resolver
-- con notLapsedPublicHoldSql, que depende del reloj). PARCIAL (NO borrar si migrate dev lo propone).
CREATE INDEX "Booking_hcr_mine_idx" ON "Booking"("tenantId", "practitionerId", "patientId")
  WHERE "patientId" IS NOT NULL AND "status" <> 'CANCELLED';

-- (F) EJ-MIG-H1 (F1): revocado ⇒ sin link público.
ALTER TABLE "PatientExerciseShare"
  ADD CONSTRAINT "PatientExerciseShare_revoked_no_code_check" CHECK ("revokedAt" IS NULL OR "publicCode" IS NULL);

-- (G) Backfills. «Atiende o se fue» del autor: membresía ausente, sin aceptar o suspendida, o PRACTITIONER, u OWNER clinical
-- (= no es un miembro ACTIVO que no atiende: Secretaria, Facturación, Titular sin agenda).
-- (G1) Archivos.
WITH up AS (
  SELECT f."id",
         pu."id" AS uploader_pid,
         (mu."id" IS NULL OR mu."acceptedAt" IS NULL OR mu."disabledAt" IS NOT NULL
           OR mu."role" = 'PRACTITIONER' OR (mu."role" = 'OWNER' AND mu."clinical")) AS uploader_ok,
         pa."id" AS assigned_pid,
         (ma."id" IS NULL OR ma."acceptedAt" IS NULL OR ma."disabledAt" IS NOT NULL
           OR ma."role" = 'PRACTITIONER' OR (ma."role" = 'OWNER' AND ma."clinical")) AS assigned_ok
    FROM "PatientFile" f
    JOIN "Patient" pt ON pt."id" = f."patientId" AND pt."tenantId" = f."tenantId"
    LEFT JOIN "Practitioner" pu ON pu."tenantId" = f."tenantId" AND pu."userId" = f."uploaderId"
    LEFT JOIN "Membership" mu ON mu."tenantId" = f."tenantId" AND mu."userId" = f."uploaderId"
    LEFT JOIN "Practitioner" pa ON pa."id" = pt."assignedPractitionerId" AND pa."tenantId" = pt."tenantId"
    LEFT JOIN "Membership" ma ON ma."tenantId" = pa."tenantId" AND ma."userId" = pa."userId"
)
UPDATE "PatientFile" f
   SET "authorPractitionerId" = CASE
         WHEN up.uploader_pid IS NOT NULL AND up.uploader_ok THEN up.uploader_pid
         WHEN up.assigned_pid IS NOT NULL AND up.assigned_ok THEN up.assigned_pid
         ELSE NULL END
  FROM up
 WHERE up."id" = f."id";

-- (G2) Resúmenes por autor = el a cargo (archivados incluidos). Texto vacío → NULL; el resto tal cual.
INSERT INTO "PatientClinicalSummary"
  ("id", "tenantId", "patientId", "authorPractitionerId", "notes", "diagnosisTitle", "diagnosisNote", "source", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, p."tenantId", p."id", pa."id",
       CASE WHEN btrim(coalesce(p."notes", '')) = '' THEN NULL ELSE p."notes" END,
       CASE WHEN btrim(coalesce(p."diagnosisTitle", '')) = '' THEN NULL ELSE p."diagnosisTitle" END,
       CASE WHEN btrim(coalesce(p."diagnosisNote", '')) = '' THEN NULL ELSE p."diagnosisNote" END,
       'M32_BACKFILL', p."updatedAt", p."updatedAt"
  FROM "Patient" p
  JOIN "Practitioner" pa ON pa."id" = p."assignedPractitionerId" AND pa."tenantId" = p."tenantId"
  LEFT JOIN "Membership" ma ON ma."tenantId" = pa."tenantId" AND ma."userId" = pa."userId"
 WHERE (btrim(coalesce(p."notes", '')) <> '' OR btrim(coalesce(p."diagnosisTitle", '')) <> ''
        OR btrim(coalesce(p."diagnosisNote", '')) <> '')
   AND (ma."id" IS NULL OR ma."acceptedAt" IS NULL OR ma."disabledAt" IS NOT NULL
        OR ma."role" = 'PRACTITIONER' OR (ma."role" = 'OWNER' AND ma."clinical"));

-- (G3) PatientShare → grant AUTHOR (decisión 9: «HC del profesional a cargo compartida con X»). MISMO filtro que el trigger
-- para el destinatario; PatientShare queda congelada.
INSERT INTO "ClinicalAccessGrant"
  ("id", "tenantId", "patientId", "scope", "authorPractitionerId", "granteePractitionerId", "source", "createdByUserId", "createdAt")
SELECT gen_random_uuid()::text, ps."tenantId", ps."patientId", 'AUTHOR', pa."id", pg."id", 'PATIENT_SHARE', ps."sharedById", ps."sharedAt"
  FROM "PatientShare" ps
  JOIN "Patient" p       ON p."id" = ps."patientId" AND p."tenantId" = ps."tenantId"
  JOIN "Practitioner" pa ON pa."id" = p."assignedPractitionerId" AND pa."tenantId" = p."tenantId"
  JOIN "Practitioner" pg ON pg."id" = ps."practitionerId" AND pg."tenantId" = ps."tenantId"
  JOIN "Membership" mg   ON mg."tenantId" = pg."tenantId" AND mg."userId" = pg."userId"
  LEFT JOIN "Membership" ma ON ma."tenantId" = pa."tenantId" AND ma."userId" = pa."userId"
 WHERE pa."id" <> pg."id"
   AND mg."acceptedAt" IS NOT NULL AND (mg."role" = 'PRACTITIONER' OR (mg."role" = 'OWNER' AND mg."clinical"))
   AND (ma."id" IS NULL OR ma."acceptedAt" IS NULL OR ma."disabledAt" IS NOT NULL
        OR ma."role" = 'PRACTITIONER' OR (ma."role" = 'OWNER' AND ma."clinical"));

-- (G4) Sesiones con contenido clínico (D-HCR-4: SessionExercise.notes es clínico): autor = el profesional de la sesión.
-- La de un suplente viejo (≠ responsable de un plan no legacy) queda CONFIRMADA por el backfill (sin quién, PA-2).
UPDATE "Session" s
   SET "clinicalAuthorPractitionerId" = s."practitionerId",
       "clinicalAuthorUserId"         = pr."userId",
       "clinicalAuthoredAt"           = COALESCE(s."completedAt", s."updatedAt"),
       "clinicalConfirmedAt"          = CASE WHEN tp."practitionerId" IS NOT NULL AND tp."practitionerId" <> s."practitionerId"
                                             THEN now() END
  FROM "TreatmentProgram" tp, "Practitioner" pr
 WHERE tp."id" = s."programId" AND pr."id" = s."practitionerId" AND pr."tenantId" = tp."tenantId"
   AND (s."notes" IS NOT NULL OR s."rpe" IS NOT NULL OR s."paInPre" IS NOT NULL OR s."paInPost" IS NOT NULL
        OR EXISTS (SELECT 1 FROM "SessionExercise" x WHERE x."sessionId" = s."id" AND x."notes" IS NOT NULL));

-- (H) Guard de Session (DESPUÉS del backfill): Session no tiene tenantId y la FK simple no ata el consultorio.
CREATE FUNCTION session_clinical_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW."clinicalAuthorPractitionerId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public."TreatmentProgram" tp JOIN public."Practitioner" p ON p."tenantId" = tp."tenantId"
        WHERE tp."id" = NEW."programId" AND p."id" = NEW."clinicalAuthorPractitionerId") THEN
    RAISE EXCEPTION 'Session %: el autor clínico no es profesional del consultorio del plan; rechazado', NEW."id";
  END IF;
  IF NEW."clinicalConfirmedByPractitionerId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public."TreatmentProgram" tp JOIN public."Practitioner" p ON p."tenantId" = tp."tenantId"
        WHERE tp."id" = NEW."programId" AND p."id" = NEW."clinicalConfirmedByPractitionerId") THEN
    RAISE EXCEPTION 'Session %: quien confirma no es profesional del consultorio del plan; rechazado', NEW."id";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "Session_clinical_guard"
  BEFORE INSERT OR UPDATE OF "clinicalAuthorPractitionerId", "clinicalConfirmedByPractitionerId", "programId" ON "Session"
  FOR EACH ROW EXECUTE FUNCTION session_clinical_guard();
COMMIT;
